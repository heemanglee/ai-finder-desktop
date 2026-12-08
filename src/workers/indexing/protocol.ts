import type { Result } from '../../shared/result';
import type { IndexEvent, IndexJob } from '../../shared/search-scope';

/**
 * Messages between main and the indexing worker. Main validates renderer input
 * before sending a request, and the worker answers each request with a Result.
 */
export type WorkerCall =
  | { method: 'include'; path: string }
  | { method: 'refresh' }
  | { method: 'cancelJob'; jobId: string }
  | { method: 'confirmJob'; jobId: string };

/** What each call resolves to. */
export interface WorkerCallResults {
  include: IndexJob;
  refresh: IndexJob;
  cancelJob: null;
  confirmJob: IndexJob;
}

export type ToWorker =
  | ({ type: 'request'; id: number } & WorkerCall)
  /** Main asks the worker to exit, after an idle notice or when the app quits. */
  | { type: 'shutdown' };

export type FromWorker =
  | { type: 'response'; id: number; result: Result<unknown> }
  | { type: 'event'; event: IndexEvent }
  /**
   * No job has run for the idle time. Main replies with `shutdown` unless it
   * has a request in flight, so the process exits and the model is unloaded.
   */
  | { type: 'idle' };
