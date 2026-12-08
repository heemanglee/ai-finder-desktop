import { describe, expect, it } from 'vitest';
import {
  columnFolders,
  dateLabel,
  isEditable,
  kindLabel,
  locationLabel,
  pathSteps,
  sizeLabel,
  sortEntries,
  type SortOrder,
} from '../../src/renderer/format';
import type { FileEntry, FileId } from '../../src/shared/files';

function entry(
  name: string,
  kind: FileEntry['kind'],
  size = 0,
  modifiedAt = '2026-12-06T03:00:00.000Z',
): FileEntry {
  return {
    id: name as FileId,
    path: `/홈/${name}`,
    name,
    kind,
    size,
    modifiedAt,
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

describe('sorting by a column (AIF-18)', () => {
  const items = [
    entry('README.md', 'file', 2048, '2026-12-06T03:00:00.000Z'),
    entry('docs', 'folder', 0, '2026-12-01T03:00:00.000Z'),
    entry('photo.png', 'file', 4096, '2026-11-28T03:00:00.000Z'),
    entry('AGENTS.md', 'file', 1024, '2026-12-06T03:00:00.000Z'),
    entry('trip.pdf', 'file', 512, '2026-12-03T03:00:00.000Z'),
  ];
  const names = (order: SortOrder) => sortEntries(items, order).map((item) => item.name);

  it('sorts folders and files together once a column is chosen', () => {
    expect(names({ key: 'name', direction: 'ascending', chosen: true })).toEqual([
      'AGENTS.md',
      'docs',
      'photo.png',
      'README.md',
      'trip.pdf',
    ]);
    expect(names({ key: 'name', direction: 'descending', chosen: true })).toEqual([
      'trip.pdf',
      'README.md',
      'photo.png',
      'docs',
      'AGENTS.md',
    ]);
  });

  it('sorts by date, size, and kind, with ties in name order in either direction', () => {
    expect(names({ key: 'date', direction: 'ascending', chosen: true })).toEqual([
      'photo.png',
      'docs',
      'trip.pdf',
      'AGENTS.md',
      'README.md',
    ]);
    expect(names({ key: 'date', direction: 'descending', chosen: true })).toEqual([
      'AGENTS.md',
      'README.md',
      'trip.pdf',
      'docs',
      'photo.png',
    ]);
    expect(names({ key: 'size', direction: 'descending', chosen: true })).toEqual([
      'photo.png',
      'README.md',
      'AGENTS.md',
      'trip.pdf',
      'docs',
    ]);
    // Kinds in Korean order, Hangul before Latin: 폴더, Markdown 문서, PDF 문서, PNG 이미지.
    expect(names({ key: 'kind', direction: 'ascending', chosen: true })).toEqual([
      'docs',
      'AGENTS.md',
      'README.md',
      'trip.pdf',
      'photo.png',
    ]);
  });

  it('keeps folders first while no column is chosen', () => {
    expect(names({ key: 'name', direction: 'ascending', chosen: false })[0]).toBe('docs');
  });
});

describe('opening and previews', () => {
  it('opens text files in the editor and other files in quick look', () => {
    for (const name of ['a.md', 'a.html', 'a.css', 'a.js', 'a.txt', 'B.TXT']) {
      expect(isEditable(name)).toBe(true);
    }
    for (const name of ['a.pdf', 'a.png', 'README', 'archive.zip']) {
      expect(isEditable(name)).toBe(false);
    }
  });

  it('writes the location of an item as the folders that hold it', () => {
    expect(locationLabel('/홈/ai-finder/docs/README.md')).toBe('홈 › ai-finder › docs');
    expect(locationLabel('C:\\Users\\me\\a.txt')).toBe('C: › Users › me');
  });
});

describe('column view folders', () => {
  it('starts at the home folder, as the prototype starts at 홈, with no / or Users column', () => {
    expect(columnFolders('/Users/me/proj/docs', '/Users/me')).toEqual([
      { name: 'me', path: '/Users/me' },
      { name: 'proj', path: '/Users/me/proj' },
      { name: 'docs', path: '/Users/me/proj/docs' },
    ]);
    expect(columnFolders('/홈/ai-finder', '/홈').map((step) => step.name)).toEqual([
      '홈',
      'ai-finder',
    ]);
    expect(columnFolders('C:\\Users\\me\\Documents', 'C:\\Users\\me')).toEqual([
      { name: 'me', path: 'C:\\Users\\me' },
      { name: 'Documents', path: 'C:\\Users\\me\\Documents' },
    ]);
  });

  it('starts at the top step outside the home folder', () => {
    expect(columnFolders('/Applications/Utilities', '/Users/me')).toEqual([
      { name: 'Applications', path: '/Applications' },
      { name: 'Utilities', path: '/Applications/Utilities' },
    ]);
    expect(columnFolders('/홈/ai-finder', undefined).map((step) => step.name)).toEqual([
      '홈',
      'ai-finder',
    ]);
  });
});
