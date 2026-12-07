import type { Result } from '../../../src/shared/result';

/** The value of a successful Result, or a failed test. */
export function value<T>(result: Result<T>): T {
  if (!result.ok)
    throw new Error(`Expected success, got ${result.error.code}: ${result.error.message}`);
  return result.value;
}
