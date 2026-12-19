import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import type { FileId } from '../../shared/files';
import type { ApiErrorCode } from '../../shared/result';
import type {
  IncludedItem,
  IndexEvent,
  IndexJob,
  ItemSearchState,
  SkipReason,
} from '../../shared/search-scope';
import { isInTrash } from '../../shared/trash';
import { chunkText } from './chunk';
import { EMBEDDING_BATCH, type Embedder } from './embedder';
import { documentKind, extractText, maxFileBytes, type Extraction } from './extract';
import { nodeFileSystem, skipReasonOf, type FileSystem } from './file-system';
import type { IndexStore, LiveFile } from './index-store';
import type { FileChange, MarkedItem } from './protocol';
import { isHiddenName, walk, yieldToEventLoop, type FoundDocument } from './scan';

/**
 * A job that newly includes items outside the search scope waits for the
 * user's confirmation when it finds more documents than this to process (AIF-32).
 */
export const CONFIRMATION_THRESHOLD = 2000;
/** Finished jobs kept for `jobs()`. */
const KEPT_JOBS = 50;
const LIVE = new Set<IndexJob['status']>([
  'waiting',
  'scanning',
  'awaiting-confirmation',
  'running',
]);
/** Statuses of the job that holds the queue, as the prototype's `activeJob`. */
const ACTIVE = new Set<IndexJob['status']>(['scanning', 'awaiting-confirmation', 'running']);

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
  /** The OS whose paths the engine handles: separators, drive roots, and the trash. */
  platform?: NodeJS.Platform;
  /** The home folder, where the macOS trash is. */
  home?: string;
  confirmationThreshold?: number;
  /** Called when the queue becomes empty, so the embedding model can be unloaded later. */
  onIdle?: () => void;
  /**
   * Where the reason a document could not be read goes. Defaults to
   * `console.error`, which the utility process passes to main's standard error.
   */
  log?: (message: string) => void;
}

interface Job {
  view: IndexJob;
  /** Items this job put in the search scope. They stay out of other jobs until the job passes the confirmation step. */
  newlyIncluded: string[];
  pending: boolean;
  /**
   * Items the app moved to the trash. Included items there are dropped from the
   * scope when the job publishes, without checking the folder above them.
   */
  gone: string[];
  abort: AbortController;
  confirm?: ((go: boolean) => void) | undefined;
  /** Paths of the documents to process, in processing order. Known after scanning. */
  queue: string[];
}

interface Move {
  fileId: FileId;
  fromPath: string;
  toPath: string;
}

/**
 * A document to process. `replaces` is the published id of the file that was
 * at the same path before a save gave it a new OS file number; its entry takes
 * the new id when the job publishes.
 */
type ToProcess = FoundDocument & { replaces?: string };

interface Plan {
  process: ToProcess[];
  moves: Move[];
  skipped: IndexJob['skipped'];
  removed: number;
  other: number;
  /** Whether the scan staged any change, so the job has something to publish. */
  changed: boolean;
  /** Included items that were deleted. They leave the scope when the job publishes. */
  deletedRoots: string[];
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
  private readonly platform: NodeJS.Platform;
  private readonly home: string;
  private readonly threshold: number;
  private readonly onIdle: (() => void) | undefined;
  private readonly log: (message: string) => void;
  /** Newest first. */
  private list: Job[] = [];
  private active: Job | undefined;
  /**
   * Why documents could not be indexed, by path: the prototype's `problems`.
   * A job's skips show from the moment it finds them. When a job publishes,
   * it replaces what earlier jobs said about the documents in its range, and
   * taking items out of the search scope drops theirs. Skips that last (such
   * as a PDF without text) are also in the published skip records, which
   * outlive the worker; skips of documents that cannot be read now are known
   * only here.
   */
  private readonly problems = new Map<string, SkipReason>();

  constructor(options: EngineOptions) {
    this.store = options.store;
    this.embedder = options.embedder;
    this.emit = options.emit;
    this.fs = options.fs ?? nodeFileSystem;
    this.platform = options.platform ?? process.platform;
    this.home = options.home ?? homedir();
    this.separator = this.platform === 'win32' ? '\\' : '/';
    this.path = this.separator === '\\' ? win32 : posix;
    this.threshold = options.confirmationThreshold ?? CONFIRMATION_THRESHOLD;
    this.onIdle = options.onIdle;
    this.log =
      options.log ??
      ((message) => {
        console.error(message);
      });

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
    if (this.inTrash(target))
      throw new EngineError('invalid-input', 'Items in the trash cannot join the search scope.');
    let stat;
    try {
      stat = await this.fs.lstat(target);
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      // Including a missing included item again refreshes it, and that job
      // tells a deleted item from a disconnected drive.
      if (code === 'ENOENT' && this.includeEntries().has(target)) return this.enqueue(target, []);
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
   * Takes an item out of the search scope, as the prototype's `unregister`
   * does: jobs for the item or inside it are cancelled, its include entry goes,
   * it is excluded if an included folder above still covers it, and the index
   * of files no other included item covers is deleted. Entries under it stay.
   * Files on disk are not touched, and a path that no longer exists can be
   * taken out too.
   */
  exclude(path: string): void {
    const target = this.trim(path);
    this.cancelJobsUnder(target);
    this.store.excludeScope(target);
    for (const path of [...this.problems.keys()])
      if (!this.store.inScope(path)) this.problems.delete(path);
  }

  /** The included items, each with the exclusions recorded under it. */
  includedItems(): IncludedItem[] {
    return this.store.includedItems();
  }

  /**
   * Follows a change the app made to files with a job over the smallest folder
   * that holds every path involved, so the scan sees a move as a move and only
   * fixes paths. Returns null without a job when the change does not touch the
   * search scope.
   *
   * - `moved`: scope entries at or under each old path move with the item
   *   first, so an included folder renamed in the app stays included. A file
   *   moved out of the scope leaves the index when the job publishes.
   * - `trashed`: jobs for the items or inside them are cancelled, and included
   *   items among them leave the scope when the job publishes, without the
   *   deleted-root check a refresh makes.
   * - `created`, `changed`: new or saved items are processed. The FileId
   *   changes of a save are recorded at once, inside the search scope or not,
   *   and a published file whose id changed is checked at its indexed path too,
   *   which is where a symbolic link that was saved points.
   */
  fileChanged(change: FileChange): IndexJob | null {
    if (change.type === 'moved') {
      const touched = change.moves.some(
        (m) => this.store.inScope(m.fromPath) || this.store.hasEntriesUnder(m.fromPath),
      );
      for (const move of change.moves)
        this.store.moveScopeEntries(this.trim(move.fromPath), this.trim(move.toPath));
      if (!touched && !change.moves.some((m) => this.store.inScope(m.toPath))) return null;
      const folders = change.moves.flatMap((m) => [
        this.path.dirname(this.trim(m.fromPath)),
        this.path.dirname(this.trim(m.toPath)),
      ]);
      return this.enqueue(this.commonFolder(folders), []);
    }

    const paths = change.paths.map((p) => this.trim(p));
    if (change.type === 'trashed') {
      const touched = paths.filter((p) => this.store.inScope(p) || this.store.hasEntriesUnder(p));
      if (touched.length === 0) return null;
      for (const path of touched) this.cancelJobsUnder(path);
      return this.enqueue(this.commonFolder(touched.map((p) => this.path.dirname(p))), [], touched);
    }

    const replaced: string[] = [];
    if (change.type === 'changed')
      for (const { previousId, fileId } of change.idChanges ?? []) {
        this.store.recordFileIdChange(previousId, fileId);
        const live = this.store.liveFile(previousId);
        if (live) replaced.push(live.path);
      }
    const inScope = [...new Set([...paths, ...replaced])].filter((p) => this.store.inScope(p));
    if (inScope.length === 0) return null;
    return this.enqueue(this.commonFolder(inScope), []);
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

  /**
   * The mark next to each item's name, in the order of the prototype's
   * `itemState`: the progress of the job that holds the queue, then why a file
   * could not be indexed, then the published index. Staged results of a job
   * that has not published never make an item `indexed`. A folder is `indexed`
   * when a published file is anywhere below it.
   */
  itemStates(items: MarkedItem[]): Record<string, ItemSearchState> {
    const progress = this.progress();
    const states: Record<string, ItemSearchState> = {};
    for (const { path, folder } of items) {
      const target = this.trim(path);
      states[path] = progress(target, folder) ?? this.publishedState(target, folder);
    }
    return states;
  }

  /** How the active job marks an item, or undefined when it leaves the item to the later checks. */
  private progress(): (path: string, folder: boolean) => ItemSearchState | undefined {
    const job = this.active;
    if (!job || !ACTIVE.has(job.view.status)) return () => undefined;
    const { view, queue } = job;
    if (view.status !== 'running') {
      // Scanning or awaiting confirmation: the job's range is busy. A refresh
      // of the whole search scope covers every included item.
      const busy =
        view.rootPath === null ? this.includeEntries() : new Set<string>([view.rootPath]);
      return (path, folder) => (folder && busy.has(path) ? { state: 'busy' } : undefined);
    }
    // Documents skipped while processing are left to the skip check, as the
    // prototype never queues the documents it skips.
    const skipped = new Set(view.skipped.map((item) => item.path));
    const order = new Map(queue.map((path, index) => [path, index]));
    // The job's root and every folder holding a document still to process,
    // at any depth: the prototype's `within(parent, folder)`.
    const pending = new Set<string>();
    for (const doc of queue.slice(view.done))
      for (let folder = this.path.dirname(doc); !pending.has(folder);) {
        pending.add(folder);
        const parent = this.path.dirname(folder);
        if (parent === folder) break;
        folder = parent;
      }
    if (view.rootPath !== null) pending.add(view.rootPath);
    return (path, folder) => {
      if (folder) return pending.has(path) ? { state: 'busy' } : undefined;
      const index = order.get(path);
      if (index === undefined || skipped.has(path)) return undefined;
      if (index < view.done) return { state: 'processed' };
      return { state: index === view.done ? 'busy' : 'queued' };
    };
  }

  /** A file's skip reason, then the published index. */
  private publishedState(path: string, folder: boolean): ItemSearchState {
    if (folder) return this.store.hasLiveFileUnder(path) ? { state: 'indexed' } : null;
    const reason =
      this.problems.get(path) ?? (this.store.skipReasonAt(path) as SkipReason | undefined);
    if (reason && this.store.inScope(path) && !this.inTrash(path))
      return { state: 'failed', reason };
    return this.store.hasLiveFileAt(path) ? { state: 'indexed' } : null;
  }

  private enqueue(rootPath: string | null, newlyIncluded: string[], gone: string[] = []): IndexJob {
    // A refresh merges into a waiting refresh whose range overlaps it.
    if (newlyIncluded.length === 0) {
      const waiting = this.list.filter(
        (job) => job.view.status === 'waiting' && job.newlyIncluded.length === 0,
      );
      const covering = waiting.find((job) => this.covers(job.view.rootPath, rootPath));
      if (covering) {
        covering.gone.push(...gone);
        return snapshot(covering);
      }
      const covered = waiting.find((job) => this.covers(rootPath, job.view.rootPath));
      if (covered) {
        covered.view.rootPath = rootPath;
        covered.gone.push(...gone);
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
      gone,
      abort: new AbortController(),
      queue: [],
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
      job.queue = plan.process.map((doc) => doc.path);
      for (const item of plan.skipped) this.problems.set(item.path, item.reason);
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
      let indexVersion = this.store.indexVersion();
      if (changed) {
        this.store.unstageOutOfScope(view.id);
        indexVersion = this.store.publish(view.id, plan.deletedRoots);
      }
      this.settleProblems(job);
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
      inTrash: (path) => this.inTrash(path),
      signal: job.abort.signal,
    });

    // An included item that no longer exists was deleted, unless its drive is
    // disconnected. Its index entries go with it.
    const deletedRoots: string[] = [];
    for (const u of walked.unreachable)
      if (
        u.missing &&
        includes.has(u.path) &&
        (job.gone.some((g) => this.isSameOrUnder(u.path, g)) || (await this.wasDeleted(u.path)))
      )
        deletedRoots.push(u.path);
    const isDeleted = (path: string) => deletedRoots.some((d) => this.isSameOrUnder(path, d));
    const unreachable = walked.unreachable.filter((u) => !isDeleted(u.path));

    // Index entries under folders the scan could not read stay as they are.
    const kept = [...unreachable.map((u) => u.path), ...blocked];
    const isKept = (path: string) => kept.some((k) => this.isSameOrUnder(path, k));
    const jobId = job.view.id;
    const plan: Plan = {
      process: [],
      moves: [],
      skipped: [],
      removed: 0,
      other: walked.other,
      changed: deletedRoots.length > 0,
      deletedRoots,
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
    const missingAt = (path: string) => [...missing.values()].find((file) => file.path === path);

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

    for (const doc of fresh) {
      // A save that renames a temporary file over the original (the editor, or
      // another app saving the same way) gives the path a new file number. A
      // published file that vanished from the same path is the same file: its
      // entry takes the new id instead of a removal and an addition (AIF-57).
      const previous = missingAt(doc.path);
      if (previous) {
        missing.delete(previous.fileKey);
        this.store.recordFileIdChange(previous.fileKey, doc.key);
        plan.changed = true;
        const hash = await this.hashFile(doc.path);
        if (hash === previous.contentHash) {
          this.store.stageUpdate(jobId, {
            fileKey: previous.fileKey,
            newFileKey: doc.key,
            newPath: doc.path,
            size: doc.size,
            modifiedMs: doc.modifiedMs,
          });
          continue;
        }
        // The size and time stay old until the new text is staged, so a
        // document that cannot be read now is processed again next time.
        this.store.stageUpdate(jobId, {
          fileKey: previous.fileKey,
          newFileKey: doc.key,
          newPath: doc.path,
        });
        if (typeof hash === 'string') plan.process.push({ ...doc, replaces: previous.fileKey });
        else skip(doc.key, doc.path, hash.reason);
        continue;
      }

      // A file moved to another drive gets a new file number. It is the same
      // file when a vanished file has the same size and content hash.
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

    for (const item of unreachable) {
      const files = this.store.liveFilesUnder(item.path);
      for (const file of files) skip(file.fileKey, file.path, item.reason);
      if (files.length === 0 && item.key) skip(item.key, item.path, item.reason);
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
   * Whether a missing included item was deleted rather than cut off with its
   * drive (MVP spec, "인덱스 관리와 완료 조건"): the folder right above it
   * still exists and can be read, and the item is not the top of a drive or
   * volume. Renamed or moved outside the app counts as deleted too.
   */
  private async wasDeleted(path: string): Promise<boolean> {
    if (this.isVolumeRoot(path)) return false;
    const parent = this.path.dirname(path);
    if (parent === path) return false;
    try {
      await this.fs.readdir(parent);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * The top of a drive or volume: `/` and `/Volumes/<name>` on macOS, and
   * `D:\` or `\\server\share` on Windows. An unplugged USB drive's mount point
   * disappears while `/Volumes` stays, so such an item is never taken as deleted.
   */
  private isVolumeRoot(path: string): boolean {
    if (this.separator === '\\') {
      const { root } = this.path.parse(path);
      return path === root || path + '\\' === root;
    }
    return path === '/' || this.path.dirname(path) === '/Volumes';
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
      if (!includes.has(current) && isHiddenName(this.path.basename(current))) return false;
      if (this.inTrash(current)) return false;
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

  private async processDocument(job: Job, doc: ToProcess): Promise<void> {
    const { view } = job;
    const fileId = doc.key as FileId;
    view.currentPath = doc.path;
    this.emit({ type: 'document-started', jobId: view.id, fileId, path: doc.path });

    const skipped = (reason: SkipReason) => {
      view.skipped.push({ fileId, path: doc.path, reason });
      this.problems.set(doc.path, reason);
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
    // A document whose text cannot be read is skipped on its own (MVP specification,
    // "지원하지 않는 파일과 건너뜀 사유"); an error the extractor did not expect is no
    // reason to fail the job and leave every other document unpublished. The error
    // is logged with the path only, never the document's text.
    const extraction = await extractText(doc.kind, bytes).catch((error: unknown): Extraction => {
      this.log(`Could not read the text of ${doc.path}: ${errorMessage(error)}`);
      return { skip: 'unreadable' };
    });
    if ('skip' in extraction) {
      const live =
        this.store.liveFile(doc.key) ??
        (doc.replaces === undefined ? undefined : this.store.liveFile(doc.replaces));
      this.stageLastingSkip(view.id, doc, extraction.skip, live);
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

  /**
   * A job that published replaces what earlier jobs said about the documents
   * in its range: only the skips it found itself stay.
   */
  private settleProblems(job: Job): void {
    const root = job.view.rootPath;
    const found = new Set(job.view.skipped.map((item) => item.path));
    for (const path of [...this.problems.keys()])
      if ((root === null || this.isSameOrUnder(path, root)) && !found.has(path))
        this.problems.delete(path);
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

  /** Cancels live jobs for `path` or for an item inside it. */
  private cancelJobsUnder(path: string): void {
    for (const job of this.list)
      if (
        LIVE.has(job.view.status) &&
        job.view.rootPath !== null &&
        this.isSameOrUnder(job.view.rootPath, path)
      )
        this.cancel(job.view.id);
  }

  /** The deepest folder holding every path, or null (the whole scope) when only a drive root or nothing does. */
  private commonFolder(paths: string[]): string | null {
    const [first, ...rest] = paths;
    if (first === undefined) return null;
    let common = first;
    for (const path of rest)
      while (!this.isSameOrUnder(path, common)) {
        const parent = this.path.dirname(common);
        if (parent === common) return null;
        common = parent;
      }
    return this.path.dirname(common) === common ? null : common;
  }

  private inTrash(path: string): boolean {
    return isInTrash(path, this.platform, this.home);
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
