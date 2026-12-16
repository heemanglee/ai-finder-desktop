import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { absolutePath, ipcInput, isAbsolutePath } from '../../src/shared/ipc-schemas';

// Absolute on the OS the tests run on: `/tmp/a` on macOS, `C:\tmp\a` on Windows.
const abs = (path: string) => resolve(path);

describe('ipcInput', () => {
  it('accepts a Korean file name and rejects names that escape the folder', () => {
    expect(ipcInput.rename.safeParse([abs('/Users/me/문서/a.md'), '여행 준비물.txt']).success).toBe(
      true,
    );

    for (const bad of ['', '   ', '..', '.', 'a/b', 'a\\b', 'x'.repeat(256)]) {
      expect(ipcInput.rename.safeParse([abs('/Users/me/a.md'), bad]).success, bad).toBe(false);
    }
  });

  it('requires at least one source and a destination for copy and move', () => {
    expect(
      ipcInput.transfer.safeParse({ sources: [], destinationFolder: abs('/tmp') }).success,
    ).toBe(false);
    expect(
      ipcInput.transfer.safeParse({ sources: [abs('/tmp/a')], destinationFolder: abs('/tmp/b') })
        .success,
    ).toBe(true);
  });

  it('requires the modification time read with the file when saving text', () => {
    const file = { path: abs('/tmp/a.md'), text: '본문', modifiedAt: '2026-12-07T01:00:00.000Z' };

    expect(ipcInput.textFile.safeParse(file).success).toBe(true);
    expect(ipcInput.textFile.safeParse({ ...file, modifiedAt: 'yesterday' }).success).toBe(false);
  });

  it('trims the question and rejects an empty one', () => {
    const request = {
      rootPath: abs('/Users/me/여행'),
      attachedPaths: [],
      question: '  체크인은 몇 시야?  ',
    };

    expect(ipcInput.ask.parse(request).question).toBe('체크인은 몇 시야?');
    expect(ipcInput.ask.safeParse({ ...request, question: '   ' }).success).toBe(false);
  });

  it('rejects empty paths and empty path lists', () => {
    expect(ipcInput.path.safeParse('').success).toBe(false);
    expect(ipcInput.paths.safeParse([]).success).toBe(false);
  });
});

describe('path inputs accept absolute paths only (AIF-34)', () => {
  it('tells absolute from relative paths on macOS', () => {
    for (const path of ['/', '/Users/me/a.md', '/Volumes/USB'])
      expect(isAbsolutePath(path, 'darwin'), path).toBe(true);
    for (const path of ['docs/a.md', 'a.md', '.', '..', './a', '~/a', 'C:\\a'])
      expect(isAbsolutePath(path, 'darwin'), path).toBe(false);
  });

  it('accepts drive and UNC paths on Windows and rejects C:a and \\a', () => {
    for (const path of [
      'C:\\',
      'C:\\Users\\me',
      'd:/work/a.md',
      '\\\\server\\share\\a',
      '//server/share',
    ])
      expect(isAbsolutePath(path, 'win32'), path).toBe(true);
    // `path.win32.isAbsolute('\\a')` is true, but `\a` depends on the current drive.
    for (const path of ['C:a', 'C:', '\\a', '/a', '\\\\server', 'docs\\a.md', '..'])
      expect(isAbsolutePath(path, 'win32'), path).toBe(false);
  });

  it('normalizes . and .. steps and trailing separators instead of rejecting them', () => {
    expect(absolutePath('darwin').parse('/Users/a/../b/./c/')).toBe('/Users/b/c');
    expect(absolutePath('darwin').parse('/Users/kim/Documents/../.Trash/x')).toBe(
      '/Users/kim/.Trash/x',
    );
    expect(absolutePath('win32').parse('C:/Users/a/../b\\')).toBe('C:\\Users\\b');
    expect(absolutePath('win32').parse('\\\\server\\share\\a\\..\\b')).toBe('\\\\server\\share\\b');
  });

  it('rejects a request with any relative path among several', () => {
    expect(ipcInput.paths.safeParse([abs('/tmp/a'), 'b']).success).toBe(false);
    expect(
      ipcInput.transfer.safeParse({
        sources: [abs('/tmp/a'), '../b'],
        destinationFolder: abs('/x'),
      }).success,
    ).toBe(false);
    expect(
      ipcInput.ask.safeParse({
        rootPath: abs('/Users/me'),
        attachedPaths: [abs('/Users/me/a.md'), 'b.md'],
        question: '질문',
      }).success,
    ).toBe(false);
  });

  it('applies the OS main runs on to every path input', () => {
    const relative = process.platform === 'win32' ? ['C:a', '\\a', 'a'] : ['a', '..', 'docs/a.md'];
    for (const path of relative) expect(ipcInput.path.safeParse(path).success, path).toBe(false);
    expect(ipcInput.path.parse(abs('/tmp/x/../a'))).toBe(abs('/tmp/a'));
  });
});
