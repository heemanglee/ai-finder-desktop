import { describe, expect, it } from 'vitest';
import {
  compareSuggested,
  contentQuestion,
  findsByName,
  locationQuestion,
} from '../../src/shared/suggested-questions';

describe('suggested question sentences', () => {
  it("puts the name as the list shows it, extension included, in the spec's templates", () => {
    expect(contentQuestion('제주 예약 확인서.md')).toBe('제주 예약 확인서.md에 어떤 내용이 있어?');
    expect(locationQuestion('회의록-1215.pdf')).toBe('회의록-1215.pdf 어디 있어?');
  });

  it('never says 인덱싱', () => {
    expect(contentQuestion('a.md') + locationQuestion('a.md')).not.toContain('인덱싱');
  });
});

describe('findsByName', () => {
  it('holds when a word of the question is in the name', () => {
    expect(findsByName(contentQuestion('제주 예약 확인서.md'), '제주 예약 확인서.md')).toBe(true);
    expect(findsByName(locationQuestion('a.md'), 'a.md')).toBe(true);
    expect(findsByName(locationQuestion('README'), 'README')).toBe(true);
  });

  it('fails for a name no question word finds, such as a single character', () => {
    expect(findsByName(contentQuestion('가'), '가')).toBe(false);
    expect(findsByName(locationQuestion('가'), '가')).toBe(false);
    expect(findsByName(locationQuestion('x'), 'x')).toBe(false);
  });

  it('compares decomposed Korean names as typed', () => {
    const decomposed = '회의록.md'.normalize('NFD');
    expect(findsByName(contentQuestion(decomposed), decomposed)).toBe(true);
  });
});

describe('compareSuggested', () => {
  it('puts the latest first, then the path in name order with numbers by value', () => {
    const files = [
      { path: '/a/b.md', modifiedMs: 1 },
      { path: '/a/폴더10/a.md', modifiedMs: 5 },
      { path: '/a/폴더9/a.md', modifiedMs: 5 },
      { path: '/a/c.md', modifiedMs: 9 },
    ];
    expect(files.sort(compareSuggested).map((file) => file.path)).toEqual([
      '/a/c.md',
      '/a/폴더9/a.md',
      '/a/폴더10/a.md',
      '/a/b.md',
    ]);
  });
});
