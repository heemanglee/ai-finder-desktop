import { describe, expect, it } from 'vitest';
import { failFromError } from '../../../src/main/files/errors';

function osError(code: string): Error {
  return Object.assign(new Error(`${code}: failed`), { code });
}

describe('failFromError', () => {
  it.each([
    ['EACCES', 'access-denied'],
    ['EPERM', 'access-denied'],
    ['ENOENT', 'not-found'],
    ['ENOTDIR', 'not-found'],
    ['EIO', 'temporarily-unavailable'],
    ['EBUSY', 'temporarily-unavailable'],
    ['ETIMEDOUT', 'temporarily-unavailable'],
    ['EMFILE', 'internal'],
  ])('turns %s into %s with the path', (code, apiCode) => {
    expect(failFromError(osError(code), '/a')).toEqual({
      ok: false,
      error: { code: apiCode, message: `${code}: failed`, path: '/a' },
    });
  });

  it('treats a value without an OS error code as internal', () => {
    expect(failFromError('boom', '/a')).toMatchObject({ ok: false, error: { code: 'internal' } });
  });
});
