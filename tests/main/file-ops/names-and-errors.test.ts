import { describe, expect, it } from 'vitest';
import { apiErrorCodeOf } from '../../../src/main/file-ops/errors';
import { copyName, nameProblem } from '../../../src/main/file-ops/names';

function withCode(code: string): Error {
  return Object.assign(new Error(code), { code });
}

describe('nameProblem', () => {
  it('accepts ordinary names on every OS', () => {
    for (const platform of ['darwin', 'win32', 'linux'] as const) {
      for (const name of ['보고서.pdf', '.env', 'a b', 'notes.v2.md'])
        expect(nameProblem(name, platform), `${platform} ${name}`).toBeUndefined();
    }
  });

  it('rejects empty names, dot names, separators, and null characters everywhere', () => {
    for (const platform of ['darwin', 'win32', 'linux'] as const) {
      for (const name of ['', '.', '..', 'a/b', 'a\\b', 'a\u0000b'])
        expect(nameProblem(name, platform), `${platform} ${JSON.stringify(name)}`).toBeDefined();
    }
  });

  it('rejects ":" on macOS, where Finder shows it as "/"', () => {
    expect(nameProblem('a:b', 'darwin')).toBeDefined();
    expect(nameProblem('a:b', 'linux')).toBeUndefined();
  });

  it('rejects the characters, endings, and device names Windows does not allow', () => {
    for (const name of [
      'a<b',
      'a>b',
      'a:b',
      'a"b',
      'a|b',
      'a?b',
      'a*b',
      'a\tb',
      'name.',
      'name ',
      'CON',
      'nul.txt',
      'com1',
      'LPT9.log',
    ])
      expect(nameProblem(name, 'win32'), name).toBeDefined();
    expect(nameProblem('console.txt', 'win32')).toBeUndefined();
    expect(nameProblem('CON', 'darwin')).toBeUndefined();
  });
});

describe('copyName', () => {
  it('puts "복사본 n" before the extension, as the prototype does', () => {
    expect(copyName('보고서.pdf', false, 1)).toBe('보고서 복사본 1.pdf');
    expect(copyName('archive.tar.gz', false, 2)).toBe('archive.tar 복사본 2.gz');
    expect(copyName('.env', false, 1)).toBe('.env 복사본 1');
    expect(copyName('v1.2', true, 1)).toBe('v1.2 복사본 1');
  });
});

describe('apiErrorCodeOf', () => {
  it('maps file system errors to the contract error codes', () => {
    expect(apiErrorCodeOf(withCode('EACCES'))).toBe('access-denied');
    // Windows reports a denied access as EPERM.
    expect(apiErrorCodeOf(withCode('EPERM'))).toBe('access-denied');
    expect(apiErrorCodeOf(withCode('ENOENT'))).toBe('not-found');
    expect(apiErrorCodeOf(withCode('EEXIST'))).toBe('already-exists');
    expect(apiErrorCodeOf(withCode('ENOTEMPTY'))).toBe('already-exists');
    expect(apiErrorCodeOf(withCode('ENAMETOOLONG'))).toBe('invalid-name');
    expect(apiErrorCodeOf(withCode('EIO'))).toBe('temporarily-unavailable');
    expect(apiErrorCodeOf(withCode('ENXIO'))).toBe('temporarily-unavailable');
  });

  it('returns internal for disk full and file in use, which have no code yet', () => {
    expect(apiErrorCodeOf(withCode('ENOSPC'))).toBe('internal');
    expect(apiErrorCodeOf(withCode('EBUSY'))).toBe('internal');
    expect(apiErrorCodeOf(new Error('no code'))).toBe('internal');
  });
});
