import type { ApiErrorCode, Result } from '../../shared/result';

export function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

export function fail(code: ApiErrorCode, message: string, path?: string): Result<never> {
  return { ok: false, error: path === undefined ? { code, message } : { code, message, path } };
}

/** The Node error code of a file system error, such as `ENOENT`. */
export function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  return typeof error.code === 'string' ? error.code : undefined;
}

/** Errors that mean the path cannot be reached right now but may be reachable later. */
const TEMPORARY = new Set([
  'EIO',
  'ENXIO',
  'ENODEV',
  'ETIMEDOUT',
  'ESTALE',
  'EHOSTDOWN',
  'EHOSTUNREACH',
  'ENETDOWN',
  'ENETUNREACH',
  'ECONNRESET',
  'ECONNABORTED',
]);

/**
 * The API error code for a Node file system error. Disk full (`ENOSPC`) and
 * file in use (`EBUSY`) have no code of their own yet, so they are `internal`
 * (preload API contract, "오류 코드"). Windows reports some files in use as
 * `EPERM`, which cannot be told apart from a denied access and becomes
 * `access-denied`.
 */
export function apiErrorCodeOf(error: unknown): ApiErrorCode {
  const code = errorCode(error);
  if (code === undefined) return 'internal';
  if (code === 'EACCES' || code === 'EPERM') return 'access-denied';
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'not-found';
  if (code === 'EEXIST' || code === 'ENOTEMPTY' || code === 'ERR_FS_CP_EEXIST')
    return 'already-exists';
  if (code === 'ENAMETOOLONG' || code === 'EILSEQ') return 'invalid-name';
  if (code === 'ERR_FS_CP_EINVAL') return 'invalid-input';
  if (TEMPORARY.has(code)) return 'temporarily-unavailable';
  return 'internal';
}

/** A failed Result for a file system error about `path`. */
export function failFromError(error: unknown, path: string): Result<never> {
  const message = error instanceof Error ? error.message : String(error);
  return fail(apiErrorCodeOf(error), message, path);
}

/**
 * The error with `note` added to its message for the logs. The code stays, so
 * the API error code is still the cause's.
 */
export function withNote(error: unknown, note: string): Error {
  const message = error instanceof Error ? error.message : String(error);
  return Object.assign(new Error(`${message} ${note}`), { code: errorCode(error) });
}
