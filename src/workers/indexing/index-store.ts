import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { ConversationStore } from './conversation-store';
import type { IncludedItem } from '../../shared/search-scope';
import {
  MAX_SUGGESTED_QUESTIONS,
  compareSuggested,
  contentQuestion,
  findsByName,
} from '../../shared/suggested-questions';
import type { FolderQuestion } from './protocol';
import { unpackedPath } from './unpacked-path';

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

/** A chunk found by a search limited to some folders, with the query terms it contains. */
interface ScopedHit {
  fileKey: string;
  path: string;
  chunkText: string;
  matchedTerms: string[];
}

/** A file found by `scopedSearch`. */
export interface ScopedFileHit {
  fileKey: string;
  path: string;
  /** Rank fused from keyword and vector search. Higher is better. */
  score: number;
  /** The chunk that matched best. */
  excerpt: string;
  /** Query terms found in the excerpt by keyword search. Empty for a vector-only match. */
  matchedTerms: string[];
}

export interface IncludeOptions {
  /**
   * Records an include entry even when an included folder above covers the
   * item, for items a scan from that folder skips, such as hidden items the
   * user included directly.
   */
  direct?: boolean;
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
/** Chunks read per term by the scoped keyword search, so a very common term cannot read the whole index. */
const KEYWORD_ROWS_PER_TERM = 500;

const LIVE_COLUMNS =
  'file_key AS fileKey, path, size, modified_ms AS modifiedMs, content_hash AS contentHash';
const SKIP_COLUMNS = 'file_key AS fileKey, path, size, modified_ms AS modifiedMs, reason';

export class IndexStore {
  private readonly db: Database.Database;
  private readonly separator: '/' | '\\';
  private readonly dimensions: number;
  /** Saved conversations, in the same database file as the index (AIF-39). */
  readonly conversations: ConversationStore;

  constructor(
    filename: string,
    { separator = '/', dimensions = EMBEDDING_DIMENSIONS }: Options = {},
  ) {
    this.db = new Database(filename);
    this.separator = separator;
    this.dimensions = dimensions;
    this.db.loadExtension(unpackedPath(sqliteVec.getLoadablePath()));
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.createSchema();
    this.buildFolderQuestionsOnce();
    this.conversations = new ConversationStore(this.db);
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

      -- Items newly included by a job that has not passed the large folder
      -- confirmation yet, with what including them changed, so the scope can go
      -- back to what it was if the job is cancelled, fails, or the app stops first.
      CREATE TABLE IF NOT EXISTS unconfirmed_includes (
        path TEXT PRIMARY KEY,
        dropped_exclusion INTEGER NOT NULL,
        added_include INTEGER NOT NULL
      );

      -- FileIds that changed while the file stayed the same: a save that
      -- renamed a temporary file over the original, in the app or outside it
      -- (AIF-57). Each old id points at the newest id, so one lookup is enough.
      -- Written when the change is seen, not when a job publishes, so a saved
      -- file is found by its old id before the index catches up.
      CREATE TABLE IF NOT EXISTS file_id_changes (
        old_key TEXT PRIMARY KEY,
        new_key TEXT NOT NULL
      );

      -- What the user put in or took out of the search scope. The entry with the
      -- longest matching path (the nearest one, the item itself included)
      -- decides whether a file is in scope.
      CREATE TABLE IF NOT EXISTS scope_entries (
        path TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('include', 'exclude'))
      );

      -- Document content questions of each folder that has published files at
      -- or below it, made from the live files and changed in the same
      -- transaction as them (MVP spec "추천 질문 규칙", AIF-44). A folder with
      -- no question has no row. index_version is the version the row was
      -- made for.
      CREATE TABLE IF NOT EXISTS folder_questions (
        folder TEXT NOT NULL,
        rank INTEGER NOT NULL,
        path TEXT NOT NULL,
        question TEXT NOT NULL,
        index_version INTEGER NOT NULL,
        PRIMARY KEY (folder, rank)
      );
    `);
  }

  /**
   * Makes the questions of every folder once, for an index published before
   * the questions were stored. Later changes update only the folders they touch.
   */
  private buildFolderQuestionsOnce(): void {
    this.db.transaction(() => {
      const built = this.db
        .prepare(`SELECT 1 FROM meta WHERE key = 'folder_questions_built'`)
        .get();
      if (built) return;
      this.updateFolderQuestions(null);
      this.db.prepare(`INSERT INTO meta VALUES ('folder_questions_built', 1)`).run();
    })();
  }

  /**
   * The document content questions of a folder in the published index, at
   * most three: its documents and those of its subfolders, the latest
   * modification time first and then by path, each name a question finds
   * (MVP spec "추천 질문 규칙"). Empty when it has none.
   */
  folderQuestions(folder: string): FolderQuestion[] {
    return this.db
      .prepare('SELECT path, question FROM folder_questions WHERE folder = ? ORDER BY rank')
      .all(this.trimSeparator(folder)) as FolderQuestion[];
  }

  /**
   * Makes the questions again for the folders that hold `changedPaths` and
   * every folder above them, or for every folder when it is null. Called in
   * the transaction that changed the live files, so the questions change with
   * them: a cancelled job, which changes no live file, leaves them as they were.
   */
  private updateFolderQuestions(changedPaths: readonly string[] | null): void {
    let folders: Set<string> | undefined;
    if (changedPaths === null) {
      this.db.prepare('DELETE FROM folder_questions').run();
    } else {
      folders = new Set(changedPaths.flatMap((path) => this.foldersAbove(path)));
      if (folders.size === 0) return;
      const remove = this.db.prepare('DELETE FROM folder_questions WHERE folder = ?');
      for (const folder of folders) remove.run(folder);
    }

    const files = (
      this.db.prepare('SELECT path, modified_ms AS modifiedMs FROM files').all() as {
        path: string;
        modifiedMs: number;
      }[]
    ).sort(compareSuggested);
    const lists = new Map<string, FolderQuestion[]>();
    let full = 0;
    for (const file of files) {
      const name = file.path.slice(file.path.lastIndexOf(this.separator) + 1);
      const question = contentQuestion(name);
      if (!findsByName(question, name)) continue;
      for (const folder of this.foldersAbove(file.path)) {
        if (folders !== undefined && !folders.has(folder)) continue;
        let list = lists.get(folder);
        if (!list) {
          list = [];
          lists.set(folder, list);
        }
        // Two files with the same name in different subfolders make the same question.
        if (list.length >= MAX_SUGGESTED_QUESTIONS || list.some((q) => q.question === question))
          continue;
        list.push({ path: file.path, question });
        if (list.length === MAX_SUGGESTED_QUESTIONS) full += 1;
      }
      // Files come latest first, so a folder that has three questions keeps them.
      if (folders !== undefined && full === folders.size) break;
    }

    const version = this.indexVersion();
    const insert = this.db.prepare('INSERT INTO folder_questions VALUES (?, ?, ?, ?, ?)');
    for (const [folder, list] of lists)
      list.forEach((item, rank) => {
        insert.run(folder, rank, item.path, item.question, version);
      });
  }

  /**
   * The folders that hold `path`, nearest first, up to the drive root:
   * `/a/b/c.md` gives `/a/b`, `/a`, `/`, and `D:\a\c.md` gives `D:\a`, `D:\`.
   */
  private foldersAbove(path: string): string[] {
    const folders: string[] = [];
    let current = this.trimSeparator(path);
    for (;;) {
      const cut = current.lastIndexOf(this.separator);
      if (cut < 0) break;
      const parent = this.trimSeparator(current.slice(0, cut + 1));
      if (parent === current) break;
      folders.push(parent);
      current = parent;
    }
    return folders;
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
    const prefix = this.folderPrefix(target);
    return this.db
      .prepare(`SELECT ${LIVE_COLUMNS} FROM files WHERE path = ? OR substr(path, 1, length(?)) = ?`)
      .all(target, prefix, prefix) as LiveFile[];
  }

  /** Whether a published file is at `path`. */
  hasLiveFileAt(path: string): boolean {
    return (
      this.db.prepare('SELECT 1 FROM files WHERE path = ?').get(this.trimSeparator(path)) !==
      undefined
    );
  }

  /**
   * Whether a published file is anywhere below the folder. Paths below it are
   * the ones from `folder/` up to, not including, `folder` followed by the
   * character after the separator (`0` after `/`, `]` after `\`), so the
   * unique index on `files.path` answers it without reading every file.
   */
  hasLiveFileUnder(folder: string): boolean {
    const prefix = this.folderPrefix(this.trimSeparator(folder));
    const end = prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1);
    return (
      this.db
        .prepare('SELECT 1 FROM files WHERE path >= ? AND path < ? LIMIT 1')
        .get(prefix, end) !== undefined
    );
  }

  /** Why the published version could not index the document at `path`, if it has a skip record. */
  skipReasonAt(path: string): string | undefined {
    const row = this.db
      .prepare('SELECT reason FROM skipped_files WHERE path = ?')
      .get(this.trimSeparator(path)) as { reason: string } | undefined;
    return row?.reason;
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
    const prefix = this.folderPrefix(target);
    return this.db
      .prepare(
        `SELECT ${SKIP_COLUMNS} FROM skipped_files WHERE path = ? OR substr(path, 1, length(?)) = ?`,
      )
      .all(target, prefix, prefix) as SkipRecord[];
  }

  /**
   * Records that the file with id `oldKey` now has id `newKey`. Ids that
   * pointed at `oldKey` are moved to `newKey` (a → b, then b → c leaves a → c
   * and b → c). `newKey` is a file that exists now, so a record from it, left
   * by an OS that reused the number, is dropped.
   */
  recordFileIdChange(oldKey: string, newKey: string): void {
    if (oldKey === newKey) return;
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM file_id_changes WHERE old_key = ?').run(newKey);
      this.db
        .prepare('UPDATE file_id_changes SET new_key = ? WHERE new_key = ?')
        .run(newKey, oldKey);
      this.db
        .prepare('INSERT OR REPLACE INTO file_id_changes (old_key, new_key) VALUES (?, ?)')
        .run(oldKey, newKey);
    })();
  }

  /** The id a file has now, following the id change records once. An id without a record is returned as is. */
  currentFileId(fileKey: string): string {
    const row = this.db
      .prepare('SELECT new_key AS newKey FROM file_id_changes WHERE old_key = ?')
      .get(fileKey) as { newKey: string } | undefined;
    return row?.newKey ?? fileKey;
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

  /**
   * Makes a job's staged rows searchable in one transaction and returns the new
   * index version. `deletedRoots` are included items the job found deleted:
   * their include entries, and those under them, go in the same transaction.
   */
  publish(jobId: string, deletedRoots: string[] = []): number {
    return this.db.transaction(() => {
      for (const root of deletedRoots) this.dropIncludesUnder(this.trimSeparator(root));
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
      const changedPaths = this.stagedPaths(jobId, changes);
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
      this.updateFolderQuestions(changedPaths);
      return this.indexVersion();
    })();
  }

  /**
   * The live paths a job's staged rows change, before and after: a removed
   * file's path, a moved file's old and new paths, and a processed document's
   * path with the path its file had before.
   */
  private stagedPaths(
    jobId: string,
    changes: readonly { file_key: string; kind: string; new_path: string | null }[],
  ): string[] {
    const livePath = this.db.prepare('SELECT path FROM files WHERE file_key = ?');
    const paths: string[] = [];
    const addLive = (fileKey: string) => {
      const row = livePath.get(fileKey) as { path: string } | undefined;
      if (row) paths.push(row.path);
    };
    for (const change of changes) {
      if (change.kind === 'skip') continue;
      addLive(change.file_key);
      if (change.kind === 'move' && change.new_path !== null) paths.push(change.new_path);
    }
    const docs = this.db
      .prepare('SELECT file_key AS fileKey, path FROM staged_documents WHERE job_id = ?')
      .all(jobId) as { fileKey: string; path: string }[];
    for (const doc of docs) {
      addLive(doc.fileKey);
      paths.push(doc.path);
    }
    return paths;
  }

  /**
   * Drops a job's staged rows for paths outside the search scope, right before
   * it publishes. The user may have taken part of the job's range out while it
   * ran (`excludeScope`), and publishing those rows would bring it back. A
   * published file whose new text or new path is out of scope is removed.
   */
  unstageOutOfScope(jobId: string): void {
    this.db.transaction(() => {
      const docs = this.db
        .prepare('SELECT file_key AS fileKey, path FROM staged_documents WHERE job_id = ?')
        .all(jobId) as { fileKey: string; path: string }[];
      for (const doc of docs.filter((d) => !this.inScope(d.path))) {
        this.db
          .prepare('DELETE FROM staged_documents WHERE job_id = ? AND file_key = ?')
          .run(jobId, doc.fileKey);
        this.db
          .prepare('DELETE FROM staged_chunks WHERE job_id = ? AND file_key = ?')
          .run(jobId, doc.fileKey);
        if (this.liveFile(doc.fileKey)) this.stageRemoval(jobId, doc.fileKey);
      }
      const changes = this.db
        .prepare(
          `SELECT file_key AS fileKey, kind, new_path AS path FROM staged_changes
           WHERE job_id = ? AND kind IN ('move', 'skip') AND new_path IS NOT NULL`,
        )
        .all(jobId) as { fileKey: string; kind: 'move' | 'skip'; path: string }[];
      for (const change of changes.filter((c) => !this.inScope(c.path))) {
        this.db
          .prepare('DELETE FROM staged_changes WHERE job_id = ? AND file_key = ? AND kind = ?')
          .run(jobId, change.fileKey, change.kind);
        if (change.kind === 'move') this.stageRemoval(jobId, change.fileKey);
      }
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
   * folder confirmation yet, like `includeScope`, and remembers what that
   * changed in the database so `undoPendingInclude` can take it back, also
   * after an app restart.
   */
  includePending(path: string, options: IncludeOptions = {}): void {
    const target = this.trimSeparator(path);
    this.db.transaction(() => {
      const change = this.applyInclude(target, options);
      this.db
        .prepare('INSERT OR IGNORE INTO unconfirmed_includes VALUES (?, ?, ?)')
        .run(target, Number(change.droppedExclusion), Number(change.addedInclude));
    })();
  }

  /** The job passed the confirmation step: the item stays in the search scope. */
  settlePendingInclude(path: string): void {
    this.db
      .prepare('DELETE FROM unconfirmed_includes WHERE path = ?')
      .run(this.trimSeparator(path));
  }

  /**
   * Takes a pending include back: its include entry goes, and its own exclusion
   * comes back if including it dropped one, so the scope is what it was before.
   * Returns how many files were deleted from the index.
   */
  undoPendingInclude(path: string): number {
    const target = this.trimSeparator(path);
    return this.db.transaction(() => {
      const row = this.db
        .prepare(
          `SELECT dropped_exclusion AS droppedExclusion, added_include AS addedInclude
           FROM unconfirmed_includes WHERE path = ?`,
        )
        .get(target) as { droppedExclusion: number; addedInclude: number } | undefined;
      if (!row) return 0;
      this.db.prepare('DELETE FROM unconfirmed_includes WHERE path = ?').run(target);
      if (row.addedInclude)
        this.db
          .prepare(`DELETE FROM scope_entries WHERE path = ? AND kind = 'include'`)
          .run(target);
      if (row.droppedExclusion)
        this.db.prepare(`INSERT OR IGNORE INTO scope_entries VALUES (?, 'exclude')`).run(target);
      return this.deleteOutOfScope(target);
    })();
  }

  pendingIncludes(): string[] {
    return (
      this.db.prepare('SELECT path FROM unconfirmed_includes ORDER BY path').all() as {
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
   * The included items with the exclusions recorded under each of them, at any
   * depth, for the "포함한 항목" list. An exclusion stays listed under a folder
   * included after it, so the user can see what that folder leaves out.
   */
  includedItems(): IncludedItem[] {
    const entries = this.scopeEntries();
    return entries
      .filter((entry) => entry.kind === 'include')
      .map((item) => ({
        path: item.path,
        excludedPaths: entries
          .filter(
            (entry) =>
              entry.kind === 'exclude' &&
              entry.path !== item.path &&
              this.isSameOrUnder(entry.path, item.path),
          )
          .map((entry) => entry.path),
      }));
  }

  /** Whether an include or exclude entry is recorded at `path` or under it. */
  hasEntriesUnder(path: string): boolean {
    const target = this.trimSeparator(path);
    return this.scopeEntries().some((entry) => this.isSameOrUnder(entry.path, target));
  }

  /**
   * An item the app moved or renamed takes its scope entries with it: entries
   * at `fromPath` and under it move to `toPath`, as do pending includes. An
   * included folder renamed in the app stays included under its new name, and
   * what the user excluded inside it stays out.
   */
  moveScopeEntries(fromPath: string, toPath: string): void {
    const from = this.trimSeparator(fromPath);
    const to = this.trimSeparator(toPath);
    if (from === to) return;
    const moved = (path: string) => to + path.slice(from.length);
    this.db.transaction(() => {
      for (const entry of this.scopeEntries().filter((e) => this.isSameOrUnder(e.path, from))) {
        this.db.prepare('DELETE FROM scope_entries WHERE path = ?').run(entry.path);
        this.db
          .prepare('INSERT OR REPLACE INTO scope_entries VALUES (?, ?)')
          .run(moved(entry.path), entry.kind);
      }
      for (const path of this.pendingIncludes().filter((p) => this.isSameOrUnder(p, from)))
        this.db
          .prepare('UPDATE OR REPLACE unconfirmed_includes SET path = ? WHERE path = ?')
          .run(moved(path), path);
    })();
  }

  /**
   * Puts a file or folder in the search scope, as the prototype's
   * `requestIndex` does: the item's own exclusion is dropped, and an include
   * entry is added unless an included folder above already covers it.
   * Exclusions recorded under the item stay, so what the user took out of the
   * search scope stays out (MVP spec, "포함과 제외가 겹칠 때").
   */
  includeScope(path: string, options: IncludeOptions = {}): void {
    const target = this.trimSeparator(path);
    this.db.transaction(() => {
      this.applyInclude(target, options);
    })();
  }

  /**
   * Takes a file or folder out of the search scope, as the prototype's
   * `unregister` does: its include entry is dropped, and an exclusion is
   * recorded if an included folder above still covers it. Entries under it
   * stay, so an item included directly under it stays in scope and an item
   * excluded under it stays out. Deletes the index of files that are out of
   * scope now and returns how many files were deleted.
   */
  excludeScope(path: string): number {
    const target = this.trimSeparator(path);
    return this.db.transaction(() => {
      this.db.prepare(`DELETE FROM scope_entries WHERE path = ? AND kind = 'include'`).run(target);
      if (this.inScope(target))
        this.db.prepare(`INSERT OR IGNORE INTO scope_entries VALUES (?, 'exclude')`).run(target);
      return this.deleteOutOfScope(target);
    })();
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

  /**
   * Keyword search limited to files at or under the `within` paths. Unlike
   * `keywordSearch`, a chunk does not need every term: chunks are ranked by how
   * many of the terms they contain, so a question with words the documents do
   * not use still finds the ones that match. One result per file, best first.
   */
  scopedKeywordSearch(terms: string[], within: string[], limit = 20): ScopedHit[] {
    const usable = [...new Set(terms.map((t) => t.trim()).filter((t) => t.length > 0))];
    if (usable.length === 0 || within.length === 0) return [];
    const scope = this.scopeCondition(within);
    const matched = new Map<
      number,
      { fileKey: string; path: string; text: string; terms: string[] }
    >();
    for (const term of usable) {
      const condition =
        codePoints(term) >= TRIGRAM
          ? 'c.id IN (SELECT rowid FROM chunk_text WHERE chunk_text MATCH ?)'
          : `c.text LIKE ? ESCAPE '\\'`;
      const param =
        codePoints(term) >= TRIGRAM
          ? `"${term.replaceAll('"', '""')}"`
          : `%${term.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
      const rows = this.db
        .prepare(
          `SELECT c.id, f.file_key AS fileKey, f.path, c.text
           FROM chunks c JOIN files f ON f.id = c.file_id
           WHERE ${condition} AND (${scope.sql})
           ORDER BY c.id LIMIT ?`,
        )
        .all(param, ...scope.params, KEYWORD_ROWS_PER_TERM) as {
        id: number;
        fileKey: string;
        path: string;
        text: string;
      }[];
      for (const row of rows) {
        const current = matched.get(row.id);
        if (current) current.terms.push(term);
        else
          matched.set(row.id, {
            fileKey: row.fileKey,
            path: row.path,
            text: row.text,
            terms: [term],
          });
      }
    }
    const ranked = [...matched.entries()]
      .sort(([idA, a], [idB, b]) => b.terms.length - a.terms.length || idA - idB)
      .map(([, row]) => ({
        fileKey: row.fileKey,
        path: row.path,
        chunkText: row.text,
        matchedTerms: row.terms,
      }));
    return firstPerFile(ranked).slice(0, limit);
  }

  /**
   * The chunks nearest to the query embedding among files at or under the
   * `within` paths, one result per file. The range goes into the `vec0` search
   * as a `rowid IN` condition, so it is applied before the nearest chunks are
   * picked and none of them is lost to files outside it. Chunks farther than
   * `maxDistance` (cosine distance) are left out.
   */
  scopedVectorSearch(
    embedding: Float32Array,
    within: string[],
    { limit = 20, maxDistance = 2 }: { limit?: number; maxDistance?: number } = {},
  ): (ScopedHit & { distance: number })[] {
    this.checkDimensions(embedding);
    if (within.length === 0) return [];
    const scope = this.scopeCondition(within);
    const rows = this.db
      .prepare(
        `SELECT f.file_key AS fileKey, f.path, c.text AS chunkText, v.distance
         FROM (SELECT rowid, distance FROM chunk_vectors
               WHERE embedding MATCH ? AND k = ?
                 AND rowid IN (SELECT c.id FROM chunks c JOIN files f ON f.id = c.file_id
                               WHERE ${scope.sql})
               ORDER BY distance) v
         JOIN chunks c ON c.id = v.rowid JOIN files f ON f.id = c.file_id
         WHERE v.distance <= ?
         ORDER BY v.distance`,
      )
      .all(vectorBlob(embedding), limit * 4, ...scope.params, maxDistance) as {
      fileKey: string;
      path: string;
      chunkText: string;
      distance: number;
    }[];
    return firstPerFile(rows.map((row) => ({ ...row, matchedTerms: [] }))).slice(0, limit);
  }

  /**
   * Keyword and vector results within the `within` paths, fused by reciprocal
   * rank at file level. The excerpt is the keyword chunk when there is one,
   * since it holds the question's words, and the nearest chunk otherwise.
   */
  scopedSearch(
    terms: string[],
    embedding: Float32Array,
    within: string[],
    { limit = 10, maxDistance }: { limit?: number; maxDistance?: number } = {},
  ): ScopedFileHit[] {
    const fused = new Map<string, ScopedFileHit>();
    const add = (list: ScopedHit[], from: 'keyword' | 'vector') => {
      list.forEach((hit, rank) => {
        const score = 1 / (RRF_K + rank + 1);
        const current = fused.get(hit.fileKey);
        if (current) {
          current.score += score;
          return;
        }
        fused.set(hit.fileKey, {
          fileKey: hit.fileKey,
          path: hit.path,
          score,
          excerpt: hit.chunkText,
          matchedTerms: from === 'keyword' ? hit.matchedTerms : [],
        });
      });
    };
    add(this.scopedKeywordSearch(terms, within, limit * 2), 'keyword');
    add(
      this.scopedVectorSearch(embedding, within, {
        limit: limit * 2,
        ...(maxDistance === undefined ? {} : { maxDistance }),
      }),
      'vector',
    );
    return [...fused.values()].sort((a, b) => b.score - a.score).slice(0, limit);
  }

  /** The first chunk of each published file at exactly one of `paths`, for attached files. */
  leadChunks(paths: string[]): { fileKey: string; path: string; text: string }[] {
    const select = this.db.prepare(
      `SELECT f.file_key AS fileKey, f.path, c.text FROM files f JOIN chunks c ON c.file_id = f.id
       WHERE f.path = ? ORDER BY c.seq LIMIT 1`,
    );
    return paths.flatMap((path) => {
      const row = select.get(this.trimSeparator(path)) as
        { fileKey: string; path: string; text: string } | undefined;
      return row ? [row] : [];
    });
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

  private applyInclude(
    target: string,
    { direct = false }: IncludeOptions,
  ): { droppedExclusion: boolean; addedInclude: boolean } {
    const droppedExclusion =
      this.db.prepare(`DELETE FROM scope_entries WHERE path = ? AND kind = 'exclude'`).run(target)
        .changes > 0;
    const hasInclude = this.db
      .prepare(`SELECT 1 FROM scope_entries WHERE path = ? AND kind = 'include'`)
      .get(target);
    const addedInclude = !hasInclude && (direct || !this.inScope(target));
    if (addedInclude)
      this.db.prepare(`INSERT INTO scope_entries VALUES (?, 'include')`).run(target);
    return { droppedExclusion, addedInclude };
  }

  /**
   * Drops the include entries at `target` and under it, and their pending
   * state, for an item that no longer exists. Exclusions stay: if the item
   * comes back, what the user took out stays out.
   */
  private dropIncludesUnder(target: string): void {
    for (const entry of this.scopeEntries())
      if (entry.kind === 'include' && this.isSameOrUnder(entry.path, target))
        this.db
          .prepare(`DELETE FROM scope_entries WHERE path = ? AND kind = 'include'`)
          .run(entry.path);
    for (const path of this.pendingIncludes())
      if (this.isSameOrUnder(path, target))
        this.db.prepare('DELETE FROM unconfirmed_includes WHERE path = ?').run(path);
  }

  /** Deletes the index and skip records of files under `target` that are out of scope. */
  private deleteOutOfScope(target: string): number {
    const files = this.filesUnder(target).filter((file) => !this.inScope(file.path));
    for (const file of files) this.deleteFile(file.file_key);
    // Taking files out of the search scope deletes them from the live index at
    // once, without a new version, so their questions go with them.
    this.updateFolderQuestions(files.map((file) => file.path));
    for (const record of this.skipRecordsUnder(target))
      if (!this.inScope(record.path))
        this.db.prepare('DELETE FROM skipped_files WHERE file_key = ?').run(record.fileKey);
    return files.length;
  }

  private filesUnder(path: string): { file_key: string; path: string }[] {
    const prefix = this.folderPrefix(path);
    return this.db
      .prepare('SELECT file_key, path FROM files WHERE path = ? OR substr(path, 1, length(?)) = ?')
      .all(path, prefix, prefix) as { file_key: string; path: string }[];
  }

  /** A SQL condition on `f.path` that holds for files at or under any of the paths. */
  private scopeCondition(within: string[]): { sql: string; params: string[] } {
    const parts: string[] = [];
    const params: string[] = [];
    for (const path of within) {
      const target = this.trimSeparator(path);
      const prefix = this.folderPrefix(target);
      parts.push('f.path = ? OR substr(f.path, 1, length(?)) = ?');
      params.push(target, prefix, prefix);
    }
    return { sql: parts.join(' OR '), params };
  }

  private isSameOrUnder(path: string, folder: string): boolean {
    return path === folder || path.startsWith(this.folderPrefix(folder));
  }

  /** What paths under `folder` start with. A drive root (`/`, `D:\`) already ends with a separator. */
  private folderPrefix(folder: string): string {
    return folder.endsWith(this.separator) ? folder : folder + this.separator;
  }

  /** Drops a trailing separator, except from a drive root such as `/`, `D:\`, or `\\server\share\`. */
  private trimSeparator(path: string): string {
    if (path.length <= 1 || !path.endsWith(this.separator)) return path;
    if (this.separator === '\\' && /^(?:[a-z]:|\\\\[^\\]+\\[^\\]+)\\$/i.test(path)) return path;
    return path.slice(0, -1);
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
