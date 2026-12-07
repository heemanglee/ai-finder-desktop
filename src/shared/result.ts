/**
 * Error codes the main process returns to the renderer. The renderer picks the
 * message to show from the code, so every code maps to one kind of situation.
 */
export type ApiErrorCode =
  /** The OS denied access to the path, for example without Full Disk Access on macOS. */
  | 'access-denied'
  /** The file or folder no longer exists. */
  | 'not-found'
  /** A copy, move, rename, or new folder would overwrite an existing item. */
  | 'already-exists'
  /**
   * The file changed on disk after the editor opened it: the `modifiedAt` sent
   * to `files.writeText` differs from the file's modification time on disk.
   */
  | 'modified-on-disk'
  /** The name is empty or contains characters the OS does not allow. */
  | 'invalid-name'
  /** The path is briefly unreachable, for example a disconnected drive. Existing search results are kept. */
  | 'temporarily-unavailable'
  /** The file is larger than the editor or text extraction accepts. */
  | 'too-large'
  /** A search feature was used before its model finished downloading. */
  | 'model-not-installed'
  /** The request was replaced or cancelled before it finished. */
  | 'cancelled'
  /** The input failed validation in the main process. */
  | 'invalid-input'
  /** Anything else. The message is for logs, not for the user. */
  | 'internal';

export interface ApiError {
  code: ApiErrorCode;
  /** Detail for logs and debugging. The renderer shows its own text for each code. */
  message: string;
  /** The path the error is about, when there is one. */
  path?: string;
}

/**
 * Every preload call resolves to a Result instead of rejecting. Errors thrown
 * across IPC keep only their message, so the code would be lost otherwise.
 */
export type Result<T> = { ok: true; value: T } | { ok: false; error: ApiError };
