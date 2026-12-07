import { describe, expect, it } from 'vitest';
import { dateLabel, kindLabel, pathSteps, sizeLabel, sortEntries } from '../../src/renderer/format';
import type { FileEntry, FileId } from '../../src/shared/files';

function entry(name: string, kind: FileEntry['kind'], size = 0): FileEntry {
  return {
    id: name as FileId,
    path: `/홈/${name}`,
    name,
    kind,
    size,
    modifiedAt: '2026-12-06T03:00:00.000Z',
    hidden: false,
  };
}

describe('list labels', () => {
  it('labels kinds, sizes, and dates as the prototype does', () => {
    expect(kindLabel(entry('AGENTS.md', 'file'))).toBe('Markdown 문서');
    expect(kindLabel(entry('영수증.pdf', 'file'))).toBe('PDF 문서');
    expect(kindLabel(entry('준비물.txt', 'file'))).toBe('텍스트 문서');
    expect(kindLabel(entry('사진.png', 'file'))).toBe('PNG 이미지');
    expect(kindLabel(entry('docs', 'folder'))).toBe('폴더');
    expect(sizeLabel(entry('README.md', 'file', 2048))).toBe('2KB');
    expect(sizeLabel(entry('짧은.md', 'file', 20))).toBe('1KB');
    expect(sizeLabel(entry('docs', 'folder'))).toBe('--');
    expect(dateLabel(entry('README.md', 'file'))).toBe('2026년 12월 6일');
  });

  it('sorts folders first, then names in Korean order, where Hangul comes before Latin', () => {
    const sorted = sortEntries([
      entry('README.md', 'file'),
      entry('docs', 'folder'),
      entry('AGENTS.md', 'file'),
      entry('desktop', 'folder'),
      entry('파일 10.md', 'file'),
      entry('파일 9.md', 'file'),
    ]);

    expect(sorted.map((item) => item.name)).toEqual([
      'desktop',
      'docs',
      '파일 9.md',
      '파일 10.md',
      'AGENTS.md',
      'README.md',
    ]);
  });

  it('splits a path into the folders of the path bar', () => {
    expect(pathSteps('/홈/ai-finder')).toEqual([
      { name: '홈', path: '/홈' },
      { name: 'ai-finder', path: '/홈/ai-finder' },
    ]);
    expect(pathSteps('C:\\Users\\me')).toEqual([
      // The drive step opens the drive root, not the current folder on drive C.
      { name: 'C:', path: 'C:\\' },
      { name: 'Users', path: 'C:\\Users' },
      { name: 'me', path: 'C:\\Users\\me' },
    ]);
  });
});
