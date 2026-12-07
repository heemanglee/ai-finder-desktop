import type { FileId } from './files';

/**
 * How a file or folder relates to the search scope, shown next to its name.
 * `null` means the item is outside the search scope.
 */
export type ItemSearchState =
  | { state: 'queued' }
  | { state: 'busy' }
  | { state: 'processed' }
  | { state: 'failed'; reason: SkipReason }
  | { state: 'indexed' }
  | null;

/**
 * Why a document could not be added to the search scope. `no-text-layer` is a
 * PDF without extractable text, such as a scanned document.
 * `temporarily-unavailable` is a document that cannot be read right now, such
 * as one on a disconnected drive or locked by another program. Its existing
 * index entry stays in the published version and the next refresh retries it.
 */
export type SkipReason =
  | 'no-text-layer'
  | 'empty'
  | 'access-denied'
  | 'too-large'
  | 'unreadable'
  | 'temporarily-unavailable';

/**
 * `awaiting-confirmation` is a job that newly includes items outside the search
 * scope and found more than 2,000 documents to process. It waits after scanning
 * until the user confirms it with `confirmJob` or cancels it with `cancelJob`.
 */
export type JobStatus =
  'waiting' | 'scanning' | 'awaiting-confirmation' | 'running' | 'done' | 'cancelled' | 'failed';

/**
 * An item the user included in the search scope, with the paths inside it the
 * user excluded separately. Listed under "포함한 항목" in the search scope popover.
 */
export interface IncludedItem {
  path: string;
  excludedPaths: string[];
}

/** A request to bring part of the search scope up to date. */
export interface IndexJob {
  id: string;
  /** The included item the job covers, or null when it refreshes the whole search scope. */
  rootPath: string | null;
  status: JobStatus;
  /** Documents whose text changed and will be processed. Known after scanning. */
  total: number;
  /** Documents processed so far. */
  done: number;
  /** The document being processed now. */
  currentPath: string | null;
  /** Documents no longer present or no longer in scope, removed when the job publishes. */
  removed: number;
  /** Files in scope that are not TXT, Markdown, or PDF. They are found by file name only. */
  other: number;
  skipped: { fileId: FileId; path: string; reason: SkipReason }[];
}

/**
 * Progress events from the indexing worker, forwarded by main. Each processed
 * document produces one event. The index and the suggested questions change
 * only at `published`, so a cancelled job leaves the previous version in place.
 */
export type IndexEvent =
  | { type: 'job-queued'; job: IndexJob }
  | { type: 'scan-started'; jobId: string }
  | {
      type: 'scan-finished';
      jobId: string;
      total: number;
      removed: number;
      other: number;
      skipped: IndexJob['skipped'];
    }
  /**
   * The job newly includes items outside the search scope and has more than
   * 2,000 documents to process. It waits in `awaiting-confirmation` until the
   * user confirms or cancels it, and later jobs do not start meanwhile.
   */
  | { type: 'confirmation-required'; jobId: string; total: number }
  | { type: 'document-started'; jobId: string; fileId: FileId; path: string }
  | { type: 'document-finished'; jobId: string; fileId: FileId; path: string }
  | { type: 'document-skipped'; jobId: string; fileId: FileId; path: string; reason: SkipReason }
  /** A file in scope moved or was renamed. Its index entry keeps its embeddings and changes path only. */
  | { type: 'document-moved'; fileId: FileId; fromPath: string; toPath: string }
  | { type: 'published'; jobId: string; indexVersion: number }
  | { type: 'cancelled'; jobId: string }
  | { type: 'failed'; jobId: string; message: string };
