import type { ApiError, ApiErrorCode, Result } from '../../shared/result';

/** OS error codes that mean the path may be reachable again later, such as a disconnected drive. */
const TEMPORARY = new Set(['EBUSY', 'EAGAIN', 'EIO', 'ETIMEDOUT', 'ENXIO', 'ENODEV', 'EHOSTDOWN']);

/** The Node error code of a failed file system call, such as `ENOENT`. */
export function errorCodeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  return typeof error.code === 'string' ? error.code : undefined;
}

/** Turns a Node file system error into the API error code the renderer understands. */
function apiCodeOf(error: unknown): ApiErrorCode {
  const code = errorCodeOf(error);
  if (code === 'EACCES' || code === 'EPERM') return 'access-denied';
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'not-found';
  if (code !== undefined && TEMPORARY.has(code)) return 'temporarily-unavailable';
  return 'internal';
}

export function fail(code: ApiErrorCode, message: string, path?: string): Result<never> {
  const error: ApiError = path === undefined ? { code, message } : { code, message, path };
  return { ok: false, error };
}

/** A failed Result for a file system error on `path`. */
export function failFromError(error: unknown, path: string): Result<never> {
  const message = error instanceof Error ? error.message : String(error);
  return fail(apiCodeOf(error), message, path);
}
