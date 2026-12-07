import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';

/**
 * Local index of document text and embeddings (AIF-9 verification).
 *
 * A job writes into staging tables, committed one document at a time, so the
 * expensive embeddings survive a crash. Searches read only the live tables.
 * `publish` moves a job's staged rows into the live tables in one transaction
 * and bumps the index version, and `discard` drops them, so a cancelled job
 * leaves the previous version untouched.
 *
 * Files are keyed by the OS file number (`fileKey`), not the path. A move
 * changes `files.path` only, and chunks, keyword rows, and vectors stay as they
 * are.
 */

export const EMBEDDING_DIMENSIONS = 1024;

interface StagedChunk {
  text: string;
  embedding: Float32Array;
}

export interface StagedDocument {
  fileKey: string;
  path: string;
  size: number;
  /** File modification time, compared with the disk on the next scan to skip unchanged files. */
  modifiedMs?: number;
  contentHash: string;
  chunks: StagedChunk[];
}

/** A file in the published index, without its chunks. */
export interface LiveFile {
  fileKey: string;
  path: string;
  size: number;
  modifiedMs: number;
  contentHash: string;
}

/**
 * A document whose text could not be indexed for a lasting reason, such as a
 * PDF without a text layer. Kept so the next scan reports it without opening
 * the file again while its size and modification time stay the same.
 */
export interface SkipRecord {
  fileKey: string;
  path: string;
  size: number;
  modifiedMs: number;
  reason: string;
}

/** A path, file number, or file metadata change recorded for a job. */
export interface StagedMove {
  fileKey: string;
  newPath: string;
  /** Set when a move to another drive gave the file a new OS file number. */
  newFileKey?: string;
  size?: number;
  modifiedMs?: number;
}

export interface FileHit {
  fileKey: string;
  path: string;
  /** Rank fused from keyword and vector search. Higher is better. */
  score: number;
  /** The chunk that matched best, used as the excerpt. */
  excerpt: string;
}

interface Options {
  /** Path separator of the platform, used to match paths under a folder. */
  separator?: '/' | '\\';
  dimensions?: number;
}

/** Keyword matching with the trigram tokenizer needs three characters; shorter terms use LIKE. */
const TRIGRAM = 3;
/** Reciprocal rank fusion constant. */
const RRF_K = 60;

const LIVE_COLUMNS =
  'file_key AS fileKey, path, size, modified_ms AS modifiedMs, content_hash AS contentHash';
const SKIP_COLUMNS = 'file_key AS fileKey, path, size, modified_ms AS modifiedMs, reason';

export class IndexStore {
  private readonly db: Database.Database;
  private readonly separator: '/' | '\\';
  private readonly dimensions: number;

  constructor(
    filename: string,
    { separator = '/', dimensions = EMBEDDING_DIMENSIONS }: Options = {},
  ) {
    this.db = new Database(filename);
    this.separator = separator;
    this.dimensions = dimensions;
    sqliteVec.load(this.db);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.createSchema();
  }

  close(): void {
    this.db.close();
  }

  private createSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
      INSERT OR IGNORE INTO meta VALUES ('index_version', 0);

      CREATE TABLE IF NOT EXISTS files (
        id INTEGER PRIMARY KEY,
        file_key TEXT NOT NULL UNIQUE,
        path TEXT NOT NULL UNIQUE,
        size INTEGER NOT NULL,
        modified_ms REAL NOT NULL DEFAULT 0,
        content_hash TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS chunks (
        id INTEGER PRIMARY KEY,
        file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        text TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS chunks_file ON chunks(file_id);
      CREATE VIRTUAL TABLE IF NOT EXISTS chunk_text USING fts5(
        text, content='chunks', content_rowid='id', tokenize='trigram'
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS chunk_vectors USING vec0(
        embedding float[${String(this.dimensions)}] distance_metric=cosine
      );

      CREATE TABLE IF NOT EXISTS staged_documents (
        job_id TEXT NOT NULL,
        file_key TEXT NOT NULL,
        path TEXT NOT NULL,
        size INTEGER NOT NULL,
        modified_ms REAL NOT NULL,
        content_hash TEXT NOT NULL,
        PRIMARY KEY (job_id, file_key)
      );
      CREATE TABLE IF NOT EXISTS staged_chunks (
        job_id TEXT NOT NULL,
        file_key TEXT NOT NULL,
        seq INTEGER NOT NULL,
        text TEXT NOT NULL,
        embedding BLOB NOT NULL,
        PRIMARY KEY (job_id, file_key, seq)
      );
      CREATE TABLE IF NOT EXISTS staged_changes (
        job_id TEXT NOT NULL,
        file_key TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('move', 'remove', 'skip')),
        new_path TEXT,
        new_file_key TEXT,
        size INTEGER,
        modified_ms REAL,
        reason TEXT,
        PRIMARY KEY (job_id, file_key, kind)
      );

      CREATE TABLE IF NOT EXISTS skipped_files (
        file_key TEXT PRIMARY KEY,
        path TEXT NOT NULL,
        size INTEGER NOT NULL,
        modified_ms REAL NOT NULL,
        reason TEXT NOT NULL
      );

      -- Items newly included by a job still waiting for the large folder
      -- confirmation. They are taken out of the scope again if the app stops first.
      CREATE TABLE IF NOT EXISTS pending_includes (path TEXT PRIMARY KEY);
      -- Exclusions a pending include dropped, put back if it is taken out again.
      CREATE TABLE IF NOT EXISTS pending_include_exclusions (
        include_path TEXT NOT NULL,
        path TEXT NOT NULL,
        PRIMARY KEY (include_path, path)
      );

      -- What the user put in or took out of the search scope. The entry with the
      -- longest matching path decides whether a file is in scope.
      CREATE TABLE IF NOT EXISTS scope_entries (
        path TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('include', 'exclude'))
      );
    `);
  }

  indexVersion(): number {
    const row = this.db.prepare(`SELECT value FROM meta WHERE key = 'index_version'`).get() as {
      value: number;
    };
    return row.value;
  }

  /** The content hash of a live file, used to skip documents whose text has not changed. */
  liveContentHash(fileKey: string): string | undefined {
    const row = this.db
      .prepare('SELECT content_hash FROM files WHERE file_key = ?')
      .get(fileKey) as { content_hash: string } | undefined;
    return row?.content_hash;
  }

  liveFile(fileKey: string): LiveFile | undefined {
    return this.db.prepare(`SELECT ${LIVE_COLUMNS} FROM files WHERE file_key = ?`).get(fileKey) as
      LiveFile | undefined;
  }

  /** Published files under a folder or at a file path, or every published file when `path` is null. */
  liveFilesUnder(path: string | null): LiveFile[] {
    if (path === null)
      return this.db.prepare(`SELECT ${LIVE_COLUMNS} FROM files`).all() as LiveFile[];
    const target = this.trimSeparator(path);
    const prefix = target + this.separator;
    return this.db
      .prepare(`SELECT ${LIVE_COLUMNS} FROM files WHERE path = ? OR substr(path, 1, length(?)) = ?`)
      .all(target, prefix, prefix) as LiveFile[];
  }

  skipRecord(fileKey: string): SkipRecord | undefined {
    return this.db
      .prepare(`SELECT ${SKIP_COLUMNS} FROM skipped_files WHERE file_key = ?`)
      .get(fileKey) as SkipRecord | undefined;
  }

  /** Skip records under a folder or at a file path, or all of them when `path` is null. */
  skipRecordsUnder(path: string | null): SkipRecord[] {
    if (path === null)
      return this.db.prepare(`SELECT ${SKIP_COLUMNS} FROM skipped_files`).all() as SkipRecord[];
    const target = this.trimSeparator(path);
    const prefix = target + this.separator;
    return this.db
      .prepare(
        `SELECT ${SKIP_COLUMNS} FROM skipped_files WHERE path = ? OR substr(path, 1, length(?)) = ?`,
      )
      .all(target, prefix, prefix) as SkipRecord[];
  }

  /** Saves one processed document for a job. Each call commits on its own. */
  stageDocument(jobId: string, doc: StagedDocument): void {
    for (const chunk of doc.chunks) this.checkDimensions(chunk.embedding);
    this.db.transaction(() => {
      this.db
        .prepare('DELETE FROM staged_chunks WHERE job_id = ? AND file_key = ?')
        .run(jobId, doc.fileKey);
      this.db
        .prepare('INSERT OR REPLACE INTO staged_documents VALUES (?, ?, ?, ?, ?, ?)')
        .run(jobId, doc.fileKey, doc.path, doc.size, doc.modifiedMs ?? 0, doc.contentHash);
      const insert = this.db.prepare('INSERT INTO staged_chunks VALUES (?, ?, ?, ?, ?)');
      doc.chunks.forEach((chunk, seq) => {
        insert.run(jobId, doc.fileKey, seq, chunk.text, vectorBlob(chunk.embedding));
      });
    })();
  }

  /**
   * Records that a file moved. On publish only its path (and, after a move to
   * another drive, its file number) changes. Chunks and vectors stay as they are.
   */
  stageMove(jobId: string, fileKey: string, newPath: string): void {
    this.stageUpdate(jobId, { fileKey, newPath });
  }

  /** Records a new path, file number, or size and modification time for a published file. */
  stageUpdate(jobId: string, move: StagedMove): void {
    this.db
      .prepare(`INSERT OR REPLACE INTO staged_changes VALUES (?, ?, 'move', ?, ?, ?, ?, NULL)`)
      .run(
        jobId,
        move.fileKey,
        move.newPath,
        move.newFileKey ?? null,
        move.size ?? null,
        move.modifiedMs ?? null,
      );
  }

  stageRemoval(jobId: string, fileKey: string): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO staged_changes VALUES (?, ?, 'remove', NULL, NULL, NULL, NULL, NULL)`,
      )
      .run(jobId, fileKey);
  }

  /** Records a lasting reason a document was not indexed, published with the job. */
  stageSkip(jobId: string, record: SkipRecord): void {
    this.db
      .prepare(`INSERT OR REPLACE INTO staged_changes VALUES (?, ?, 'skip', ?, NULL, ?, ?, ?)`)
      .run(jobId, record.fileKey, record.path, record.size, record.modifiedMs, record.reason);
  }

  /** Makes a job's staged rows searchable in one transaction and returns the new index version. */
  publish(jobId: string): number {
    return this.db.transaction(() => {
      const changes = this.db
        .prepare(
          `SELECT file_key, kind, new_path, new_file_key, size, modified_ms, reason
           FROM staged_changes WHERE job_id = ? ORDER BY kind DESC`,
        )
        .all(jobId) as {
        file_key: string;
        kind: 'move' | 'remove' | 'skip';
        new_path: string | null;
        new_file_key: string | null;
        size: number | null;
        modified_ms: number | null;
        reason: string | null;
      }[];
      // Removals first, so a moved or new file can take a removed file's path.
      for (const change of changes)
        if (change.kind === 'remove') {
          this.deleteFile(change.file_key);
          this.db.prepare('DELETE FROM skipped_files WHERE file_key = ?').run(change.file_key);
        }
      // Park moved files on a unique placeholder path first, so two files can swap paths.
      const moves = changes.filter((c) => c.kind === 'move' && c.new_path !== null);
      for (const move of moves)
        this.db
          .prepare('UPDATE files SET path = ? WHERE file_key = ?')
          .run(`\u0000moving\u0000${move.file_key}`, move.file_key);
      for (const move of moves) {
        const newKey = move.new_file_key ?? move.file_key;
        this.db
          .prepare(
            `UPDATE files SET path = ?, file_key = ?, size = coalesce(?, size),
               modified_ms = coalesce(?, modified_ms) WHERE file_key = ?`,
          )
          .run(move.new_path, newKey, move.size, move.modified_ms, move.file_key);
        this.db.prepare('DELETE FROM skipped_files WHERE file_key = ?').run(newKey);
      }
      for (const skip of changes.filter((c) => c.kind === 'skip'))
        this.db
          .prepare('INSERT OR REPLACE INTO skipped_files VALUES (?, ?, ?, ?, ?)')
          .run(skip.file_key, skip.new_path, skip.size, skip.modified_ms, skip.reason);

      const docs = this.db
        .prepare(
          'SELECT file_key, path, size, modified_ms, content_hash FROM staged_documents WHERE job_id = ?',
        )
        .all(jobId) as {
        file_key: string;
        path: string;
        size: number;
        modified_ms: number;
        content_hash: string;
      }[];
      for (const doc of docs) {
        this.deleteChunks(doc.file_key);
        // Another file that used to be at this path (for example a file replaced
        // by an editor's save) is gone now.
        const previous = this.db
          .prepare('SELECT file_key FROM files WHERE path = ? AND file_key != ?')
          .get(doc.path, doc.file_key) as { file_key: string } | undefined;
        if (previous) this.deleteFile(previous.file_key);
        this.db
          .prepare(
            `INSERT INTO files (file_key, path, size, modified_ms, content_hash) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(file_key) DO UPDATE SET path = excluded.path, size = excluded.size,
               modified_ms = excluded.modified_ms, content_hash = excluded.content_hash`,
          )
          .run(doc.file_key, doc.path, doc.size, doc.modified_ms, doc.content_hash);
        this.db.prepare('DELETE FROM skipped_files WHERE file_key = ?').run(doc.file_key);
        const { id: fileId } = this.db
          .prepare('SELECT id FROM files WHERE file_key = ?')
          .get(doc.file_key) as { id: number };
        const chunks = this.db
          .prepare(
            'SELECT seq, text, embedding FROM staged_chunks WHERE job_id = ? AND file_key = ? ORDER BY seq',
          )
          .all(jobId, doc.file_key) as { seq: number; text: string; embedding: Buffer }[];
        for (const chunk of chunks) {
          const { lastInsertRowid } = this.db
            .prepare('INSERT INTO chunks (file_id, seq, text) VALUES (?, ?, ?)')
            .run(fileId, chunk.seq, chunk.text);
          this.db
            .prepare('INSERT INTO chunk_text (rowid, text) VALUES (?, ?)')
            .run(lastInsertRowid, chunk.text);
          this.db
            .prepare('INSERT INTO chunk_vectors (rowid, embedding) VALUES (?, ?)')
            .run(BigInt(lastInsertRowid), chunk.embedding);
        }
      }

      this.discardRows(jobId);
      this.db.prepare(`UPDATE meta SET value = value + 1 WHERE key = 'index_version'`).run();
      return this.indexVersion();
    })();
  }

  /** Drops a cancelled or failed job's staged rows. The live index is not touched. */
  discard(jobId: string): void {
    this.db.transaction(() => {
      this.discardRows(jobId);
    })();
  }

  /** Drops staged rows of every job, used when the worker starts and no job is running. */
  discardAllStaged(): void {
    this.db.transaction(() => {
      for (const table of ['staged_documents', 'staged_chunks', 'staged_changes'])
        this.db.prepare(`DELETE FROM ${table}`).run();
    })();
  }

  /**
   * Puts an item in the search scope for a job that has not passed the large
   * folder confirmation yet. The exclusions inside it that `includeScope`
   * drops are saved, so `undoPendingInclude` can put them back, also after an
   * app restart.
   */
  includePending(path: string): void {
    const target = this.trimSeparator(path);
    this.db.transaction(() => {
      const save = this.db.prepare(
        'INSERT OR IGNORE INTO pending_include_exclusions VALUES (?, ?)',
      );
      for (const entry of this.scopeEntries())
        if (entry.kind === 'exclude' && this.isSameOrUnder(entry.path, target))
          save.run(target, entry.path);
      this.includeScope(target);
      this.db.prepare('INSERT OR IGNORE INTO pending_includes VALUES (?)').run(target);
    })();
  }

  /** The job passed the confirmation step: the item stays and its dropped exclusions are gone for good. */
  settlePendingInclude(path: string): void {
    const target = this.trimSeparator(path);
    this.db.transaction(() => {
      this.forgetPendingInclude(target);
    })();
  }

  /**
   * Takes a pending include back out of the search scope and restores the
   * exclusions it dropped, so the scope is what it was before. Returns how many
   * files were deleted from the index.
   */
  undoPendingInclude(path: string): number {
    const target = this.trimSeparator(path);
    return this.db.transaction(() => {
      const dropped = (
        this.db
          .prepare(
            'SELECT path FROM pending_include_exclusions WHERE include_path = ? ORDER BY path',
          )
          .all(target) as { path: string }[]
      ).map((row) => row.path);
      this.forgetPendingInclude(target);
      return this.removeFromScope(target, dropped);
    })();
  }

  pendingIncludes(): string[] {
    return (
      this.db.prepare('SELECT path FROM pending_includes ORDER BY path').all() as {
        path: string;
      }[]
    ).map((row) => row.path);
  }

  scopeEntries(): { path: string; kind: 'include' | 'exclude' }[] {
    return this.db.prepare('SELECT path, kind FROM scope_entries ORDER BY path').all() as {
      path: string;
      kind: 'include' | 'exclude';
    }[];
  }

  /**
   * Puts a file or folder in the search scope. Earlier exclusions inside it are
   * dropped, because the user asked for everything under it.
   */
  includeScope(path: string): void {
    this.db.transaction(() => {
      this.deleteEntriesUnder(path, 'exclude');
      this.db
        .prepare(`INSERT OR REPLACE INTO scope_entries VALUES (?, 'include')`)
        .run(this.trimSeparator(path));
    })();
  }

  /**
   * Takes a file or folder out of the search scope and deletes the index of
   * files that no other included entry still covers. Returns how many files
   * were deleted.
   */
  excludeScope(path: string): number {
    const target = this.trimSeparator(path);
    return this.db.transaction(() => this.removeFromScope(target, []))();
  }

  /** Whether a path is in the search scope: the entry with the longest matching path decides. */
  inScope(path: string): boolean {
    let best: { length: number; include: boolean } | undefined;
    for (const entry of this.scopeEntries()) {
      if (!this.isSameOrUnder(path, entry.path)) continue;
      if (!best || entry.path.length > best.length)
        best = { length: entry.path.length, include: entry.kind === 'include' };
    }
    return best?.include ?? false;
  }

  /** Files whose text contains every term, best chunk first. */
  keywordSearch(
    terms: string[],
    limit = 20,
  ): { fileKey: string; path: string; chunkText: string }[] {
    const usable = terms.map((t) => t.trim()).filter((t) => t.length > 0);
    if (usable.length === 0) return [];
    const long = usable.filter((t) => codePoints(t) >= TRIGRAM);
    const short = usable.filter((t) => codePoints(t) < TRIGRAM);

    // Trigram MATCH uses the index; terms shorter than three characters fall back to LIKE.
    const where: string[] = [];
    const params: string[] = [];
    if (long.length > 0) {
      where.push('c.id IN (SELECT rowid FROM chunk_text WHERE chunk_text MATCH ?)');
      params.push(long.map((t) => `"${t.replaceAll('"', '""')}"`).join(' AND '));
    }
    for (const term of short) {
      where.push(`c.text LIKE ? ESCAPE '\\'`);
      params.push(`%${term.replace(/[\\%_]/g, (c) => '\\' + c)}%`);
    }
    const rows = this.db
      .prepare(
        `SELECT f.file_key AS fileKey, f.path, c.text AS chunkText
         FROM chunks c JOIN files f ON f.id = c.file_id
         WHERE ${where.join(' AND ')}
         ORDER BY c.id LIMIT ?`,
      )
      .all(...params, limit * 4) as { fileKey: string; path: string; chunkText: string }[];
    return firstPerFile(rows).slice(0, limit);
  }

  /** Nearest chunks to the query embedding, one result per file. */
  vectorSearch(
    embedding: Float32Array,
    limit = 20,
  ): { fileKey: string; path: string; chunkText: string; distance: number }[] {
    this.checkDimensions(embedding);
    const rows = this.db
      .prepare(
        `SELECT f.file_key AS fileKey, f.path, c.text AS chunkText, v.distance
         FROM (SELECT rowid, distance FROM chunk_vectors
               WHERE embedding MATCH ? AND k = ? ORDER BY distance) v
         JOIN chunks c ON c.id = v.rowid JOIN files f ON f.id = c.file_id
         ORDER BY v.distance`,
      )
      .all(vectorBlob(embedding), limit * 4) as {
      fileKey: string;
      path: string;
      chunkText: string;
      distance: number;
    }[];
    return firstPerFile(rows).slice(0, limit);
  }

  /** Keyword and vector results fused by reciprocal rank, at file level. */
  hybridSearch(terms: string[], embedding: Float32Array, limit = 10): FileHit[] {
    const fused = new Map<string, FileHit>();
    const add = (list: { fileKey: string; path: string; chunkText: string }[]) => {
      list.forEach((hit, rank) => {
        const current = fused.get(hit.fileKey);
        const score = 1 / (RRF_K + rank + 1);
        if (current) current.score += score;
        else
          fused.set(hit.fileKey, {
            fileKey: hit.fileKey,
            path: hit.path,
            score,
            excerpt: hit.chunkText,
          });
      });
    };
    add(this.keywordSearch(terms, limit * 2));
    add(this.vectorSearch(embedding, limit * 2));
    return [...fused.values()].sort((a, b) => b.score - a.score).slice(0, limit);
  }

  /** Row counts, used by tests to confirm a move does not rewrite chunks or vectors. */
  counts(): { files: number; chunks: number; vectors: number; staged: number } {
    const count = (table: string) =>
      (this.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
    return {
      files: count('files'),
      chunks: count('chunks'),
      vectors: count('chunk_vectors'),
      staged: count('staged_chunks'),
    };
  }

  /** The highest chunk id, used by tests to confirm no chunk was rewritten. */
  maxChunkId(): number {
    const row = this.db.prepare('SELECT coalesce(max(id), 0) AS id FROM chunks').get() as {
      id: number;
    };
    return row.id;
  }

  private deleteChunks(fileKey: string): void {
    const ids = this.db
      .prepare(
        'SELECT c.id, c.text FROM chunks c JOIN files f ON f.id = c.file_id WHERE f.file_key = ?',
      )
      .all(fileKey) as { id: number; text: string }[];
    for (const { id, text } of ids) {
      // External-content FTS tables need the old text to remove a row.
      this.db
        .prepare(`INSERT INTO chunk_text (chunk_text, rowid, text) VALUES ('delete', ?, ?)`)
        .run(id, text);
      this.db.prepare('DELETE FROM chunk_vectors WHERE rowid = ?').run(BigInt(id));
      this.db.prepare('DELETE FROM chunks WHERE id = ?').run(id);
    }
  }

  /**
   * Removes the scope entry at `target` and deletes the index of files no other
   * included entry still covers. `restore` lists exclusions to put back first.
   */
  private removeFromScope(target: string, restore: string[]): number {
    this.db.prepare('DELETE FROM scope_entries WHERE path = ?').run(target);
    // Exclusions inside the removed range no longer mean anything.
    this.deleteEntriesUnder(target, 'exclude');
    // Still covered by a parent folder: record an exclusion so the parent skips it.
    if (this.inScope(target))
      this.db.prepare(`INSERT INTO scope_entries VALUES (?, 'exclude')`).run(target);
    const restoreExclusion = this.db.prepare(
      `INSERT OR IGNORE INTO scope_entries VALUES (?, 'exclude')`,
    );
    for (const path of restore) restoreExclusion.run(path);

    const files = this.filesUnder(target).filter((file) => !this.inScope(file.path));
    for (const file of files) this.deleteFile(file.file_key);
    for (const record of this.skipRecordsUnder(target))
      if (!this.inScope(record.path))
        this.db.prepare('DELETE FROM skipped_files WHERE file_key = ?').run(record.fileKey);
    return files.length;
  }

  private forgetPendingInclude(target: string): void {
    this.db.prepare('DELETE FROM pending_includes WHERE path = ?').run(target);
    this.db.prepare('DELETE FROM pending_include_exclusions WHERE include_path = ?').run(target);
  }

  private filesUnder(path: string): { file_key: string; path: string }[] {
    const prefix = path + this.separator;
    return this.db
      .prepare('SELECT file_key, path FROM files WHERE path = ? OR substr(path, 1, length(?)) = ?')
      .all(path, prefix, prefix) as { file_key: string; path: string }[];
  }

  private deleteEntriesUnder(path: string, kind: 'include' | 'exclude'): void {
    for (const entry of this.scopeEntries())
      if (entry.kind === kind && this.isSameOrUnder(entry.path, path))
        this.db.prepare('DELETE FROM scope_entries WHERE path = ?').run(entry.path);
  }

  private isSameOrUnder(path: string, folder: string): boolean {
    return path === folder || path.startsWith(folder + this.separator);
  }

  private trimSeparator(path: string): string {
    return path.length > 1 && path.endsWith(this.separator) ? path.slice(0, -1) : path;
  }

  private deleteFile(fileKey: string): void {
    this.deleteChunks(fileKey);
    this.db.prepare('DELETE FROM files WHERE file_key = ?').run(fileKey);
  }

  private discardRows(jobId: string): void {
    for (const table of ['staged_documents', 'staged_chunks', 'staged_changes'])
      this.db.prepare(`DELETE FROM ${table} WHERE job_id = ?`).run(jobId);
  }

  private checkDimensions(embedding: Float32Array): void {
    if (embedding.length !== this.dimensions)
      throw new Error(
        `Expected a ${String(this.dimensions)}-dimension embedding, got ${String(embedding.length)}`,
      );
  }
}

function vectorBlob(embedding: Float32Array): Buffer {
  return Buffer.from(embedding.buffer, embedding.byteOffset, embedding.byteLength);
}

/** SQLite's trigram tokenizer counts Unicode code points, not UTF-16 units. */
function codePoints(text: string): number {
  return Array.from(text).length;
}

function firstPerFile<T extends { fileKey: string }>(rows: T[]): T[] {
  const seen = new Set<string>();
  return rows.filter((row) => !seen.has(row.fileKey) && seen.add(row.fileKey));
}
