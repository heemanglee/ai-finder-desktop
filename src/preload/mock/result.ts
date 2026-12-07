import type { ApiErrorCode, Result } from '../../shared/result';

export function ok<T>(value: T): Result<T> {
  // Callers get their own copy, as values copied across IPC would be.
  return { ok: true, value: structuredClone(value) };
}

export function fail(code: ApiErrorCode, message: string, path?: string): Result<never> {
  return { ok: false, error: path === undefined ? { code, message } : { code, message, path } };
}
