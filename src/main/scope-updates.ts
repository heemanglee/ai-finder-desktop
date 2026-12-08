import type { FileChange } from '../workers/indexing/protocol';

type Handler = (change: FileChange) => void;

let handler: Handler | undefined;

/**
 * Sets where `requestScopeUpdate` sends changes. `registerSearchScopeIpc`
 * points it at the indexing worker; until then changes are dropped, and the
 * next refresh picks them up.
 */
export function setScopeUpdateHandler(next: Handler | undefined): void {
  handler = next;
}

/**
 * Asks the search scope to follow a change the app made to files (AIF-34).
 * File operations call it through `FileOps.onChange`, and an editor save calls
 * it with `{ type: 'changed', paths: [path] }` after writing the file. It
 * returns at once; the worker queues a job only when the change touches the
 * search scope.
 */
export function requestScopeUpdate(change: FileChange): void {
  handler?.(change);
}
