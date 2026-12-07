import { createHash, randomUUID } from 'node:crypto';
import { posix, win32 } from 'node:path';
import type { FileId } from '../../shared/files';
import type { ApiErrorCode } from '../../shared/result';
import type { IndexEvent, IndexJob, SkipReason } from '../../shared/search-scope';
import { chunkText } from './chunk';
import { EMBEDDING_BATCH, type Embedder } from './embedder';
import { documentKind, extractText, maxFileBytes } from './extract';
import { nodeFileSystem, skipReasonOf, type FileSystem } from './file-system';
import type { IndexStore, LiveFile } from './index-store';
import { isInTrash, isSkippedName, walk, yieldToEventLoop, type FoundDocument } from './scan';

/**
 * A job that newly includes items outside the search scope waits for the
 * user's confirmation when it finds more documents than this to process (AIF-32).
 */
export const CONFIRMATION_THRESHOLD = 2000;
/** Finished jobs kept for `jobs()`. */
const KEPT_JOBS = 50;

export class EngineError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    message: string,
  ) {
    super(message);
  }
}

interface EngineOptions {
  store: IndexStore;
  embedder: Embedder;
  emit: (event: IndexEvent) => void;
  fs?: FileSystem;
  separator?: '/' | '\\';
  confirmationThreshold?: number;
  /** Called when the queue becomes empty, so the embedding model can be unloaded later. */
  onIdle?: () => void;
}

interface Job {
  view: IndexJob;
  /** Items this job put in the search scope. They stay out of other jobs until the job passes the confirmation step. */
  newlyIncluded: string[];
  pending: boolean;
  abort: AbortController;
  confirm?: ((go: boolean) => void) | undefined;
}

interface Move {
  fileId: FileId;
  fromPath: string;
  toPath: string;
}

interface Plan {
  process: FoundDocument[];
  moves: Move[];
  skipped: IndexJob['skipped'];
  removed: number;
  other: number;
  /** Whether the scan staged any change, so the job has something to publish. */
  changed: boolean;
}

/**
 * Runs search scope jobs one at a time in request order: scan the range,
 * compare it with the published index, extract and embed changed documents
 * into staging, and publish everything in one version at the end. Cancelling
 * or failing drops the staged rows, so the previous version stays in use.
 */
export class IndexingEngine {
  private readonly store: IndexStore;
  private readonly embedder: Embedder;
  private readonly emit: (event: IndexEvent) => void;
  private readonly fs: FileSystem;
  private readonly path: typeof posix;
  private readonly separator: '/' | '\\';
  private readonly threshold: number;
  private readonly onIdle: (() => void) | undefined;
  /** Newest first. */
  private list: Job[] = [];
  private active: Job | undefined;

  constructor(options: EngineOptions) {
    this.store = options.store;
    this.embedder = options.embedder;
    this.emit = options.emit;
    this.fs = options.fs ?? nodeFileSystem;
    this.separator = options.separator ?? (process.platform === 'win32' ? '\\' : '/');
    this.path = this.separator === '\\' ? win32 : posix;
    this.threshold = options.confirmationThreshold ?? CONFIRMATION_THRESHOLD;
    this.onIdle = options.onIdle;

    // Jobs do not survive a restart. Items still waiting for confirmation were
    // never confirmed, so the scope goes back to what it was before they were
    // included.
    this.store.discardAllStaged();
    for (const path of this.store.pendingIncludes()) this.store.undoPendingInclude(path);
  }

  /**
   * Puts an item in the search scope and queues a job for it. Only the item's
   * own exclusion is dropped; items the user excluded under it stay out. An
   * item a scan of the search scope already reaches is refreshed instead, and
   * that job never asks for confirmation.
   */
  async include(path: string): Promise<IndexJob> {
    const target = this.trim(path);
    if (isInTrash(target))
      throw new EngineError('invalid-input', 'Items in the trash cannot join the search scope.');
    let stat;
    try {
      stat = await this.fs.lstat(target);
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (code === 'ENOENT') throw new EngineError('not-found', `${target} does not exist.`);
      const reason = skipReasonOf(error);
      throw new EngineError(
        reason === 'access-denied' ? 'access-denied' : 'temporarily-unavailable',
        `${target} cannot be checked now.`,
      );
    }
    if (stat.isFile ? !documentKind(this.path.basename(target)) : !stat.isDirectory)
      throw new EngineError('invalid-input', 'Only TXT, Markdown, and PDF files can be included.');

    const includes = this.includeEntries();
    const reached = this.reaches(target, includes, includes, (p) => this.store.inScope(p));
    if (this.store.inScope(target) && (includes.has(target) || reached))
      return this.enqueue(target, []);
    // A hidden item under an included folder is in scope but skipped by its
    // scan, so it gets its own include entry and stays in after a refresh.
    this.store.includePending(target, { direct: !reached });
    return this.enqueue(target, [target]);
  }

  /** Queues a job that rechecks the whole search scope. */
  refresh(): IndexJob {
    return this.enqueue(null, []);
  }

  /**
   * Cancels a job. A job cancelled before it passed the confirmation step also
   * takes the items it newly included out of the search scope.
   */
  cancel(jobId: string): void {
    const job = this.find(jobId);
    switch (job.view.status) {
      case 'waiting':
        this.undoIncludes(job);
        this.finish(job, 'cancelled');
        this.emit({ type: 'cancelled', jobId });
        return;
      case 'scanning':
      case 'running':
        job.abort.abort();
        return;
      case 'awaiting-confirmation':
        job.abort.abort();
        job.confirm?.(false);
        return;
      default:
        return;
    }
  }

  /** Starts processing a job that waits for the large folder confirmation. */
  confirm(jobId: string): IndexJob {
    const job = this.find(jobId);
    if (job.view.status !== 'awaiting-confirmation' || !job.confirm)
      throw new EngineError('cancelled', `Job ${jobId} is not awaiting confirmation.`);
    job.view.status = 'running';
    job.confirm(true);
    return snapshot(job);
  }

  /** Recent jobs, newest first. */
  jobs(): IndexJob[] {
    return this.list.map(snapshot);
  }

  private enqueue(rootPath: string | null, newlyIncluded: string[]): IndexJob {
    // A refresh merges into a waiting refresh whose range overlaps it.
    if (newlyIncluded.length === 0) {
      const waiting = this.list.filter(
        (job) => job.view.status === 'waiting' && job.newlyIncluded.length === 0,
      );
      const covering = waiting.find((job) => this.covers(job.view.rootPath, rootPath));
      if (covering) return snapshot(covering);
      const covered = waiting.find((job) => this.covers(rootPath, job.view.rootPath));
      if (covered) {
        covered.view.rootPath = rootPath;
        this.emit({ type: 'job-queued', job: snapshot(covered) });
        return snapshot(covered);
      }
    }

    const job: Job = {
      view: {
        id: randomUUID(),
        rootPath,
        status: 'waiting',
        total: 0,
        done: 0,
        currentPath: null,
        removed: 0,
        other: 0,
        skipped: [],
      },
      newlyIncluded,
      pending: newlyIncluded.length > 0,
      abort: new AbortController(),
    };
    this.list.unshift(job);
    this.emit({ type: 'job-queued', job: snapshot(job) });
    this.pump();
    return snapshot(job);
  }

  private pump(): void {
    if (this.active) return;
    const next = this.list.findLast((job) => job.view.status === 'waiting');
    if (!next) {
      this.list = this.list.slice(0, KEPT_JOBS);
      this.onIdle?.();
      return;
    }
    this.active = next;
    void this.run(next).finally(() => {
      this.active = undefined;
      this.pump();
    });
  }

  private async run(job: Job): Promise<void> {
    const { view, abort } = job;
    try {
      view.status = 'scanning';
      this.emit({ type: 'scan-started', jobId: view.id });
      const plan = await this.scan(job);
      view.total = plan.process.length;
      view.removed = plan.removed;
      view.other = plan.other;
      view.skipped = plan.skipped;
      this.emit({
        type: 'scan-finished',
        jobId: view.id,
        total: view.total,
        removed: view.removed,
        other: view.other,
        skipped: [...view.skipped],
      });

      if (job.pending) {
        if (view.total > this.threshold) {
          view.status = 'awaiting-confirmation';
          this.emit({ type: 'confirmation-required', jobId: view.id, total: view.total });
          const go = await new Promise<boolean>((resolve) => {
            job.confirm = resolve;
          });
          job.confirm = undefined;
          if (!go) abort.signal.throwIfAborted();
        }
        this.settleIncludes(job);
      }

      view.status = 'running';
      for (const doc of plan.process) {
        abort.signal.throwIfAborted();
        await this.processDocument(job, doc);
        await yieldToEventLoop();
      }
      abort.signal.throwIfAborted();

      for (const move of plan.moves) this.emit({ type: 'document-moved', ...move });
      const changed = plan.changed || view.done > 0;
      const indexVersion = changed ? this.store.publish(view.id) : this.store.indexVersion();
      this.finish(job, 'done');
      this.emit({ type: 'published', jobId: view.id, indexVersion });
    } catch (error) {
      this.store.discard(view.id);
      this.undoIncludes(job);
      if (abort.signal.aborted) {
        this.finish(job, 'cancelled');
        this.emit({ type: 'cancelled', jobId: view.id });
      } else {
        this.finish(job, 'failed');
        this.emit({ type: 'failed', jobId: view.id, message: errorMessage(error) });
      }
    }
  }

  /**
   * Finds what changed in the job's range since the last published version.
   * Moves, removals, and lasting skips are staged here; documents whose text
   * changed are returned for processing.
   */
  private async scan(job: Job): Promise<Plan> {
    const root = job.view.rootPath;
    const blocked = this.list
      .filter((other) => other !== job && other.pending)
      .flatMap((other) => other.newlyIncluded);
    const inScope = (path: string) =>
      this.store.inScope(path) && !blocked.some((b) => this.isSameOrUnder(path, b));

    const includes = this.includeEntries();
    const walked = await walk(this.walkRoots(root, includes, inScope), {
      fs: this.fs,
      join: (folder, name) => this.path.join(folder, name),
      inScope,
      included: (path) => includes.has(path),
      signal: job.abort.signal,
    });

    // Index entries under folders the scan could not read stay as they are.
    const kept = [...walked.unreachable.map((u) => u.path), ...blocked];
    const isKept = (path: string) => kept.some((k) => this.isSameOrUnder(path, k));
    const jobId = job.view.id;
    const plan: Plan = {
      process: [],
      moves: [],
      skipped: [],
      removed: 0,
      other: walked.other,
      changed: false,
    };
    const skip = (fileKey: string, path: string, reason: SkipReason) => {
      plan.skipped.push({ fileId: fileKey as FileId, path, reason });
    };
    const seen = new Set(walked.documents.map((doc) => doc.key));
    const missing = new Map(
      this.store
        .liveFilesUnder(root)
        .filter((file) => !seen.has(file.fileKey) && !isKept(file.path))
        .map((file) => [file.fileKey, file]),
    );
    const fresh: FoundDocument[] = [];

    for (const doc of walked.documents) {
      job.abort.signal.throwIfAborted();
      const live = this.store.liveFile(doc.key);
      if (doc.size > maxFileBytes(doc.kind)) {
        skip(doc.key, doc.path, 'too-large');
        this.stageLastingSkip(jobId, doc, 'too-large', live);
        plan.changed = true;
        continue;
      }
      if (live) {
        const move =
          live.path === doc.path
            ? undefined
            : { fileId: doc.key as FileId, fromPath: live.path, toPath: doc.path };
        if (live.size === doc.size && live.modifiedMs === doc.modifiedMs) {
          if (move) {
            this.store.stageMove(jobId, doc.key, doc.path);
            plan.moves.push(move);
            plan.changed = true;
          }
          continue;
        }
        const hash = await this.hashFile(doc.path);
        if (typeof hash !== 'string') {
          // Unreadable for now: keep the published entry as it is and report it.
          skip(doc.key, doc.path, hash.reason);
          continue;
        }
        if (move) plan.moves.push(move);
        plan.changed = true;
        if (hash === live.contentHash) {
          // Touched or saved without changes: update the path and metadata only.
          this.store.stageUpdate(jobId, {
            fileKey: doc.key,
            newPath: doc.path,
            size: doc.size,
            modifiedMs: doc.modifiedMs,
          });
          continue;
        }
        // The text changed too: fix the path, then process the new text.
        if (move) this.store.stageMove(jobId, doc.key, doc.path);
        plan.process.push(doc);
        continue;
      }
      const record = this.store.skipRecord(doc.key);
      if (record && record.size === doc.size && record.modifiedMs === doc.modifiedMs) {
        skip(doc.key, doc.path, record.reason as SkipReason);
        if (record.path !== doc.path) {
          this.store.stageSkip(jobId, { ...record, path: doc.path });
          plan.changed = true;
        }
        continue;
      }
      fresh.push(doc);
    }

    // A file moved to another drive gets a new file number. It is the same
    // file when a vanished file has the same size and content hash.
    for (const doc of fresh) {
      const sameSize = [...missing.values()].filter((file) => file.size === doc.size);
      if (sameSize.length > 0) {
        const hash = await this.hashFile(doc.path);
        const match =
          typeof hash === 'string' ? sameSize.find((file) => file.contentHash === hash) : undefined;
        if (match) {
          missing.delete(match.fileKey);
          this.store.stageUpdate(jobId, {
            fileKey: match.fileKey,
            newFileKey: doc.key,
            newPath: doc.path,
            size: doc.size,
            modifiedMs: doc.modifiedMs,
          });
          plan.moves.push({ fileId: doc.key as FileId, fromPath: match.path, toPath: doc.path });
          plan.changed = true;
          continue;
        }
      }
      plan.process.push(doc);
    }

    for (const file of missing.values()) {
      this.store.stageRemoval(jobId, file.fileKey);
      plan.removed += 1;
      plan.changed = true;
    }
    for (const record of this.store.skipRecordsUnder(root))
      if (!seen.has(record.fileKey) && !isKept(record.path)) {
        this.store.stageRemoval(jobId, record.fileKey);
        plan.changed = true;
      }

    for (const unreachable of walked.unreachable) {
      const files = this.store.liveFilesUnder(unreachable.path);
      for (const file of files) skip(file.fileKey, file.path, unreachable.reason);
      if (files.length === 0 && unreachable.key)
        skip(unreachable.key, unreachable.path, unreachable.reason);
    }

    plan.process.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return plan;
  }

  /**
   * The folders and files to walk: the job's root and the included items under
   * it, without items a walk from another root already reaches.
   */
  private walkRoots(
    root: string | null,
    includes: Set<string>,
    inScope: (path: string) => boolean,
  ): string[] {
    const under = [...includes].filter((path) => root === null || this.isSameOrUnder(path, root));
    // Shorter paths first, so a folder is a root before the items under it.
    const candidates = [...new Set(root !== null ? [root, ...under] : under)].sort(
      (a, b) => a.length - b.length,
    );
    const roots = new Set<string>();
    for (const path of candidates)
      if (inScope(path) && (path === root || !this.reaches(path, roots, includes, inScope)))
        roots.add(path);
    return [...roots];
  }

  /**
   * Whether a walk from one of `roots` reaches `path`: every folder between
   * them is in scope, and every name below the root is neither hidden nor a
   * trash folder unless the user included that item directly. The item's own
   * scope entry is not checked.
   */
  private reaches(
    path: string,
    roots: Set<string>,
    includes: Set<string>,
    inScope: (path: string) => boolean,
  ): boolean {
    for (let current = path; ;) {
      const parent = this.path.dirname(current);
      if (parent === current) return false;
      if (!includes.has(current) && isSkippedName(this.path.basename(current))) return false;
      if (!inScope(parent)) return false;
      if (roots.has(parent)) return true;
      current = parent;
    }
  }

  private includeEntries(): Set<string> {
    return new Set(
      this.store
        .scopeEntries()
        .filter((entry) => entry.kind === 'include')
        .map((entry) => entry.path),
    );
  }

  private async processDocument(job: Job, doc: FoundDocument): Promise<void> {
    const { view } = job;
    const fileId = doc.key as FileId;
    view.currentPath = doc.path;
    this.emit({ type: 'document-started', jobId: view.id, fileId, path: doc.path });

    const skipped = (reason: SkipReason) => {
      view.skipped.push({ fileId, path: doc.path, reason });
      view.done += 1;
      this.emit({ type: 'document-skipped', jobId: view.id, fileId, path: doc.path, reason });
    };

    let bytes: Uint8Array;
    try {
      bytes = await this.fs.readFile(doc.path);
    } catch (error) {
      // Not readable right now: the published entry, if any, stays.
      skipped(skipReasonOf(error));
      return;
    }
    const contentHash = sha256(bytes);
    const extraction = await extractText(doc.kind, bytes);
    if ('skip' in extraction) {
      this.stageLastingSkip(view.id, doc, extraction.skip, this.store.liveFile(doc.key));
      skipped(extraction.skip);
      return;
    }

    const texts = chunkText(extraction.text);
    const embeddings: Float32Array[] = [];
    for (let i = 0; i < texts.length; i += EMBEDDING_BATCH) {
      job.abort.signal.throwIfAborted();
      embeddings.push(...(await this.embedder.embed(texts.slice(i, i + EMBEDDING_BATCH))));
    }
    this.store.stageDocument(view.id, {
      fileKey: doc.key,
      path: doc.path,
      size: doc.size,
      modifiedMs: doc.modifiedMs,
      contentHash,
      chunks: texts.map((text, i) => {
        const embedding = embeddings[i];
        if (!embedding) throw new Error('The embedder returned fewer vectors than texts.');
        return { text, embedding };
      }),
    });
    view.done += 1;
    this.emit({ type: 'document-finished', jobId: view.id, fileId, path: doc.path });
  }

  /** A lasting skip replaces the document's published text, which no longer matches the file. */
  private stageLastingSkip(
    jobId: string,
    doc: FoundDocument,
    reason: SkipReason,
    live: LiveFile | undefined,
  ): void {
    if (live) this.store.stageRemoval(jobId, live.fileKey);
    this.store.stageSkip(jobId, {
      fileKey: doc.key,
      path: doc.path,
      size: doc.size,
      modifiedMs: doc.modifiedMs,
      reason,
    });
  }

  private async hashFile(path: string): Promise<string | { reason: SkipReason }> {
    try {
      return sha256(await this.fs.readFile(path));
    } catch (error) {
      return { reason: skipReasonOf(error) };
    }
  }

  /** The job passed the confirmation step: its items are now ordinary parts of the scope. */
  private settleIncludes(job: Job): void {
    for (const path of job.newlyIncluded) this.store.settlePendingInclude(path);
    job.pending = false;
  }

  /**
   * Takes items a job newly included back out of the scope, if it has not
   * passed confirmation, and restores their own exclusions. Exclusions under
   * them were never dropped.
   */
  private undoIncludes(job: Job): void {
    if (!job.pending) return;
    for (const path of job.newlyIncluded) this.store.undoPendingInclude(path);
    job.pending = false;
  }

  private finish(job: Job, status: 'done' | 'cancelled' | 'failed'): void {
    job.view.status = status;
    job.view.currentPath = null;
  }

  private find(jobId: string): Job {
    const job = this.list.find((candidate) => candidate.view.id === jobId);
    if (!job) throw new EngineError('not-found', `No job ${jobId}.`);
    return job;
  }

  /** Whether range `outer` (null for the whole scope) contains range `inner`. */
  private covers(outer: string | null, inner: string | null): boolean {
    if (outer === null) return true;
    return inner !== null && this.isSameOrUnder(inner, outer);
  }

  private isSameOrUnder(path: string, folder: string): boolean {
    return (
      path === folder ||
      path.startsWith(folder.endsWith(this.separator) ? folder : folder + this.separator)
    );
  }

  private trim(path: string): string {
    const root = this.path.parse(path).root;
    return path.length > root.length && path.endsWith(this.separator) ? path.slice(0, -1) : path;
  }
}

function snapshot(job: Job): IndexJob {
  return { ...job.view, skipped: [...job.view.skipped] };
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
