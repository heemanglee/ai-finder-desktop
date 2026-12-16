import type { Result } from '../../shared/result';
import type { IncludedItem, IndexEvent, IndexJob } from '../../shared/search-scope';

/**
 * A change the app itself made to files: a file operation (copy, new folder,
 * move, rename, trash) or a save in the editor. Main forwards it so the search
 * scope follows the files without waiting for a manual refresh (AIF-34).
 * `created` is a new item, `changed` an item whose content was saved in place.
 */
export type FileChange =
  | { type: 'created' | 'changed' | 'trashed'; paths: string[] }
  | { type: 'moved'; moves: { fromPath: string; toPath: string }[] };

/**
 * Messages between main and the indexing worker. Main validates renderer input
 * before sending a request, and the worker answers each request with a Result.
 */
export type WorkerCall =
  | { method: 'include'; path: string }
  | { method: 'exclude'; path: string }
  | { method: 'includedItems' }
  | { method: 'fileChanged'; change: FileChange }
  | { method: 'refresh' }
  | { method: 'cancelJob'; jobId: string }
  | { method: 'confirmJob'; jobId: string };

/** What each call resolves to. */
export interface WorkerCallResults {
  include: IndexJob;
  exclude: null;
  includedItems: IncludedItem[];
  /** The job queued to follow the change, or null when the change is outside the search scope. */
  fileChanged: IndexJob | null;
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
