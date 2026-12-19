import type { Result } from '../../shared/result';
import type {
  IncludedItem,
  IndexEvent,
  IndexJob,
  ItemSearchState,
  JobStatus,
  SkipReason,
} from '../../shared/search-scope';
import { fail, ok } from './result';
import { fileIdOf, isSupportedDocument, type MockNode, type MockTree, nodeIdOf } from './tree';

export interface SearchScopeTiming {
  /** Time to scan the scope before documents are processed. The prototype uses 400 ms. */
  scanMs: number;
  /** Time to process one document. The prototype uses 600 ms. */
  documentMs: number;
  /** A job that newly includes items waits for confirmation above this many documents. */
  confirmationThreshold: number;
}

interface JobRecord {
  id: string;
  /** The included item, or null for a refresh of the whole search scope. */
  root: number | null;
  status: JobStatus;
  /** Documents to process, in path order. */
  queue: number[];
  /** Documents processed so far. */
  at: number;
  skipped: IndexJob['skipped'];
  removed: number[];
  other: number;
  /**
   * Documents the scan counted but the sample does not create (`MockNode.bulk`).
   * They count toward the confirmation and the reported total until the job is
   * confirmed. Only the documents in the tree are processed.
   */
  uncreated: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** How to undo the inclusion when the job is cancelled while awaiting confirmation. */
  undo: (() => void) | null;
}

const LIVE: readonly JobStatus[] = ['waiting', 'scanning', 'awaiting-confirmation', 'running'];

/**
 * Simulates the search scope, the published index, and the indexing jobs of
 * main and the worker, with the prototype's timers (scan, then one document
 * at a time). Events follow the IndexEvent contract: one event per document,
 * and the index changes only when a job publishes.
 */
export class MockSearchScope {
  private readonly registered = new Set<number>();
  private readonly excluded = new Set<number>();
  private readonly problems = new Map<number, SkipReason>();
  /** The published index: document id → the text that was processed. */
  private published = new Map<number, string>();
  private indexVersion = 1;
  private readonly jobs: JobRecord[] = [];
  private jobCount = 0;
  private readonly listeners = new Set<(event: IndexEvent) => void>();

  constructor(
    private readonly tree: MockTree,
    private readonly trashId: number,
    included: number[],
    private readonly timing: SearchScopeTiming,
    private readonly unavailable: ReadonlySet<string>,
  ) {
    for (const id of included) this.registered.add(id);
    // The prototype starts with ai-finder already processed and published.
    for (const node of tree.all()) {
      if (this.covered(node) && isSupportedDocument(node) && node.body) {
        this.published.set(node.id, node.body);
      }
    }
  }

  /** The text of a document in the published index, which search uses. */
  publishedText(id: number): string | undefined {
    return this.published.get(id);
  }

  /** Whether the item is in the search scope: the nearest included or excluded ancestor decides. */
  covered(node: MockNode): boolean {
    if (this.tree.within(node.id, this.trashId)) return false;
    for (const item of this.tree.ancestors(node.id).reverse()) {
      if (this.excluded.has(item.id)) return false;
      if (this.registered.has(item.id)) return true;
    }
    return false;
  }

  /** Called by `files.writeText`: the saved document is processed again and published right away. */
  reprocess(node: MockNode): void {
    if (!this.covered(node) || !isSupportedDocument(node)) return;
    if (node.body) this.published.set(node.id, node.body);
    else this.published.delete(node.id);
    this.problems.delete(node.id);
    this.indexVersion++;
  }

  onEvent(listener: (event: IndexEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  include(path: string): Result<IndexJob> {
    const node = this.tree.find(path);
    if (!node) return fail('not-found', `No item at ${path}.`, path);
    if (this.tree.within(node.id, this.trashId)) {
      return fail('invalid-input', 'Items in the trash cannot be included.', path);
    }
    const wasCovered = this.covered(node);
    const wasExcluded = this.excluded.delete(node.id);
    const added = !this.covered(node);
    if (added) this.registered.add(node.id);
    const undo = wasCovered
      ? null
      : () => {
          if (added) this.registered.delete(node.id);
          if (wasExcluded) this.excluded.add(node.id);
        };
    return ok(this.queueJob(node.id, undo));
  }

  refresh(): Result<IndexJob> {
    return ok(this.queueJob(null, null));
  }

  exclude(path: string): Result<null> {
    const node = this.tree.find(path);
    if (!node) return fail('not-found', `No item at ${path}.`, path);
    this.registered.delete(node.id);
    // An item included through its parent folder is excluded separately.
    if (this.covered(node)) this.excluded.add(node.id);
    for (const job of this.jobs) {
      if (this.isLive(job) && job.root !== null && this.tree.within(job.root, node.id)) {
        this.stop(job);
      }
    }
    for (const id of [...this.published.keys()]) {
      const doc = this.tree.get(id);
      if (!doc || !this.covered(doc)) this.published.delete(id);
    }
    for (const id of [...this.problems.keys()]) {
      const doc = this.tree.get(id);
      if (!doc || !this.covered(doc)) this.problems.delete(id);
    }
    this.indexVersion++;
    this.pump();
    return ok(null);
  }

  cancelJob(jobId: string): Result<null> {
    const job = this.jobs.find((candidate) => candidate.id === jobId);
    if (!job) return fail('not-found', `No job ${jobId}.`);
    if (this.isLive(job)) {
      if (job.status === 'awaiting-confirmation') job.undo?.();
      this.stop(job);
      this.pump();
    }
    return ok(null);
  }

  confirmJob(jobId: string): Result<IndexJob> {
    const job = this.jobs.find((candidate) => candidate.id === jobId);
    if (!job) return fail('not-found', `No job ${jobId}.`);
    if (job.status !== 'awaiting-confirmation') {
      return fail('cancelled', `Job ${jobId} is ${job.status}, not awaiting confirmation.`);
    }
    job.status = 'running';
    job.uncreated = 0;
    this.step(job);
    return ok(this.snapshot(job));
  }

  listJobs(): IndexJob[] {
    return this.jobs.map((job) => this.snapshot(job));
  }

  includedItems(): IncludedItem[] {
    return [...this.registered].flatMap((id) => {
      if (!this.tree.get(id)) return [];
      const excludedPaths = [...this.excluded]
        .filter((other) => other !== id && this.tree.within(other, id))
        .map((other) => this.tree.pathOf(other));
      return [{ path: this.tree.pathOf(id), excludedPaths }];
    });
  }

  /** The prototype's `itemState`: progress of the active job first, then failures, then the published index. */
  itemState(node: MockNode): ItemSearchState {
    const job = this.activeJob();
    if (job) {
      if (node.folder) {
        const busy =
          job.status === 'running'
            ? node.id === job.root ||
              job.queue.slice(job.at).some((id) => this.tree.within(this.parentOf(id), node.id))
            : job.root === null
              ? this.registered.has(node.id)
              : node.id === job.root;
        if (busy) return { state: 'busy' };
      } else if (job.status === 'running') {
        const index = job.queue.indexOf(node.id);
        if (index >= 0) {
          if (index < job.at) return { state: 'processed' };
          return { state: index === job.at ? 'busy' : 'queued' };
        }
      }
    }
    const reason = this.problems.get(node.id);
    if (!node.folder && reason && this.covered(node)) return { state: 'failed', reason };
    if (node.folder) {
      const searchable = this.tree.descendants(node.id).some((d) => this.published.has(d.id));
      return searchable ? { state: 'indexed' } : null;
    }
    return this.published.has(node.id) ? { state: 'indexed' } : null;
  }

  private parentOf(id: number): number {
    return this.tree.get(id)?.parent ?? id;
  }

  private isLive(job: JobRecord): boolean {
    return LIVE.includes(job.status);
  }

  /** The job that blocks the queue. A job awaiting confirmation keeps later jobs waiting. */
  private activeJob(): JobRecord | undefined {
    return this.jobs.find(
      (job) =>
        job.status === 'scanning' ||
        job.status === 'running' ||
        job.status === 'awaiting-confirmation',
    );
  }

  private queueJob(root: number | null, undo: (() => void) | null): IndexJob {
    const job: JobRecord = {
      id: `job-${String(++this.jobCount)}`,
      root,
      status: 'waiting',
      queue: [],
      at: 0,
      skipped: [],
      removed: [],
      other: 0,
      uncreated: 0,
      timer: undefined,
      undo,
    };
    this.jobs.unshift(job);
    this.emit({ type: 'job-queued', job: this.snapshot(job) });
    this.pump();
    return this.snapshot(job);
  }

  private pump(): void {
    if (this.activeJob()) return;
    const next = this.jobs.filter((job) => job.status === 'waiting').pop();
    if (next) this.scan(next);
  }

  /** Step 1: find the supported documents in scope and queue the ones whose text changed. */
  private scan(job: JobRecord): void {
    job.status = 'scanning';
    this.emit({ type: 'scan-started', jobId: job.id });
    job.timer = setTimeout(() => {
      const scope = this.scope(job);
      const docs = scope
        .filter(isSupportedDocument)
        .sort((a, b) => this.tree.pathOf(a.id).localeCompare(this.tree.pathOf(b.id), 'ko'));
      job.other = scope.length - docs.length;
      // Documents without text and documents that cannot be read now are skipped.
      // A document that cannot be read now keeps its published text.
      const skipped = docs.filter((doc) => !doc.body || this.isUnavailable(doc));
      job.skipped = skipped.map((doc) => ({
        fileId: fileIdOf(doc.id),
        path: this.tree.pathOf(doc.id),
        reason: this.skipReason(doc),
      }));
      for (const doc of skipped) this.problems.set(doc.id, this.skipReason(doc));
      job.queue = docs
        .filter(
          (doc) => doc.body && !this.isUnavailable(doc) && this.published.get(doc.id) !== doc.body,
        )
        .map((doc) => doc.id);
      // Only a job that newly includes items asks for confirmation, so only it counts them.
      job.uncreated = job.undo ? this.uncreatedIn(job) : 0;
      job.removed = [...this.published.keys()].filter((id) => {
        const doc = this.tree.get(id);
        return !doc || !this.covered(doc) || !doc.body;
      });
      this.emit({
        type: 'scan-finished',
        jobId: job.id,
        total: job.queue.length + job.uncreated,
        removed: job.removed.length,
        other: job.other,
        skipped: structuredClone(job.skipped),
      });
      const total = job.queue.length + job.uncreated;
      if (job.undo && total > this.timing.confirmationThreshold) {
        job.status = 'awaiting-confirmation';
        job.timer = undefined;
        this.emit({ type: 'confirmation-required', jobId: job.id, total });
        return;
      }
      job.status = 'running';
      this.step(job);
    }, this.timing.scanMs);
  }

  /** Step 2: process one document at a time. */
  private step(job: JobRecord): void {
    const id = job.queue[job.at];
    if (id === undefined) {
      this.finish(job);
      return;
    }
    const fileId = fileIdOf(id);
    const path = this.tree.pathOf(id);
    this.emit({ type: 'document-started', jobId: job.id, fileId, path });
    job.timer = setTimeout(() => {
      this.emit({ type: 'document-finished', jobId: job.id, fileId, path });
      job.at++;
      this.step(job);
    }, this.timing.documentMs);
  }

  /**
   * Step 3: publish the processed documents and the removals as one new index version.
   * The problems in the job's range become the ones this job found, as in the
   * worker's `settleProblems`: a document that can be read again but was not
   * processed because its text did not change loses its problem too.
   */
  private finish(job: JobRecord): void {
    const next = new Map(this.published);
    for (const id of job.removed) next.delete(id);
    for (const id of job.queue) {
      const doc = this.tree.get(id);
      if (!doc?.body) continue;
      next.set(id, doc.body);
    }
    this.published = next;
    for (const doc of this.scope(job)) this.problems.delete(doc.id);
    for (const item of job.skipped) {
      const id = nodeIdOf(item.fileId);
      if (id !== undefined) this.problems.set(id, item.reason);
    }
    job.status = 'done';
    job.timer = undefined;
    this.emit({ type: 'published', jobId: job.id, indexVersion: ++this.indexVersion });
    this.pump();
  }

  private stop(job: JobRecord): void {
    clearTimeout(job.timer);
    job.timer = undefined;
    job.status = 'cancelled';
    this.emit({ type: 'cancelled', jobId: job.id });
  }

  private scope(job: JobRecord): MockNode[] {
    const ids = new Set<number>();
    for (const root of job.root === null ? [...this.registered] : [job.root]) {
      if (!this.tree.get(root)) continue;
      ids.add(root);
      for (const node of this.tree.descendants(root)) ids.add(node.id);
    }
    return [...ids].flatMap((id) => {
      const node = this.tree.get(id);
      return node && !node.folder && this.covered(node) ? [node] : [];
    });
  }

  private skipReason(doc: MockNode): SkipReason {
    if (this.isUnavailable(doc)) return 'temporarily-unavailable';
    return /\.pdf$/i.test(doc.name) ? 'no-text-layer' : 'empty';
  }

  /** A document locked by another program, or one the options name as unreadable now. */
  private isUnavailable(doc: MockNode): boolean {
    return doc.locked === true || this.unavailable.has(this.tree.pathOf(doc.id));
  }

  /** The documents the scope counts but the sample does not create. */
  private uncreatedIn(job: JobRecord): number {
    const roots = job.root === null ? [...this.registered] : [job.root];
    const ids = new Set<number>();
    for (const root of roots) {
      if (!this.tree.get(root)) continue;
      ids.add(root);
      for (const node of this.tree.descendants(root)) ids.add(node.id);
    }
    let count = 0;
    for (const id of ids) {
      const node = this.tree.get(id);
      if (node && this.covered(node)) count += node.bulk ?? 0;
    }
    return count;
  }

  private snapshot(job: JobRecord): IndexJob {
    const current = job.status === 'running' ? job.queue[job.at] : undefined;
    return {
      id: job.id,
      rootPath: job.root === null ? null : this.tree.pathOf(job.root),
      status: job.status,
      total: job.queue.length + job.uncreated,
      done: job.status === 'done' ? job.queue.length : job.at,
      currentPath: current === undefined ? null : this.tree.pathOf(current),
      removed: job.removed.length,
      other: job.other,
      skipped: structuredClone(job.skipped),
    };
  }

  emit(event: IndexEvent): void {
    for (const listener of [...this.listeners]) listener(structuredClone(event));
  }
}
