import type { IndexEvent, IndexJob } from '../shared/search-scope';

const KEPT_JOBS = 50;
const LIVE = new Set<IndexJob['status']>([
  'waiting',
  'scanning',
  'awaiting-confirmation',
  'running',
]);

/** How far a job has come. A reply never moves a job back to an earlier step. */
const STEP: Record<IndexJob['status'], number> = {
  waiting: 0,
  scanning: 1,
  'awaiting-confirmation': 2,
  running: 3,
  done: 4,
  cancelled: 4,
  failed: 4,
};

/**
 * Main's copy of the jobs, built from the worker's events. `searchScope.jobs()`
 * reads it, so it answers without waking the worker, and the list survives the
 * worker exiting when idle.
 */
export class JobMirror {
  /** Newest first. */
  private list: IndexJob[] = [];

  jobs(): IndexJob[] {
    return this.list.map((job) => ({ ...job, skipped: [...job.skipped] }));
  }

  /** Whether the job is still waiting or running. Unknown jobs are not live. */
  isLive(jobId: string): boolean {
    const job = this.find(jobId);
    return job !== undefined && LIVE.has(job.status);
  }

  has(jobId: string): boolean {
    return this.find(jobId) !== undefined;
  }

  /**
   * Takes a job from a worker reply. The reply is a snapshot from when the
   * worker handled the request, and events sent after it can arrive first: a
   * confirmed job may already report its first document. So a known job only
   * moves its status forward, and its progress stays as the events left it.
   */
  upsert(job: IndexJob): void {
    const known = this.find(job.id);
    if (!known) {
      this.put(job);
      return;
    }
    if (STEP[job.status] > STEP[known.status]) known.status = job.status;
  }

  apply(event: IndexEvent): void {
    if (event.type === 'job-queued') {
      this.put(event.job);
      return;
    }
    if (event.type === 'document-moved') return;
    const job = this.find(event.jobId);
    if (!job) return;
    switch (event.type) {
      case 'scan-started':
        job.status = 'scanning';
        return;
      case 'scan-finished':
        job.total = event.total;
        job.removed = event.removed;
        job.other = event.other;
        job.skipped = [...event.skipped];
        return;
      case 'confirmation-required':
        job.status = 'awaiting-confirmation';
        job.total = event.total;
        return;
      case 'document-started':
        job.status = 'running';
        job.currentPath = event.path;
        return;
      case 'document-finished':
        job.done += 1;
        return;
      case 'document-skipped':
        job.done += 1;
        job.skipped.push({ fileId: event.fileId, path: event.path, reason: event.reason });
        return;
      case 'published':
        job.status = 'done';
        job.currentPath = null;
        return;
      case 'cancelled':
        job.status = 'cancelled';
        job.currentPath = null;
        return;
      case 'failed':
        job.status = 'failed';
        job.currentPath = null;
        return;
    }
  }

  /** Fails every live job, after the worker stopped unexpectedly. Returns the events to send. */
  failLive(message: string): IndexEvent[] {
    const events: IndexEvent[] = this.list
      .filter((job) => LIVE.has(job.status))
      .map((job) => ({ type: 'failed', jobId: job.id, message }));
    for (const event of events) this.apply(event);
    return events;
  }

  /** Adds a job or replaces it with a newer state from the event stream. */
  private put(job: IndexJob): void {
    const index = this.list.findIndex((candidate) => candidate.id === job.id);
    const copy = { ...job, skipped: [...job.skipped] };
    if (index >= 0) this.list[index] = copy;
    else this.list = [copy, ...this.list].slice(0, KEPT_JOBS);
  }

  private find(jobId: string): IndexJob | undefined {
    return this.list.find((job) => job.id === jobId);
  }
}
