import { describe, expect, it } from 'vitest';
import { ipcInput } from '../../src/shared/ipc-schemas';

describe('ipcInput', () => {
  it('accepts a Korean file name and rejects names that escape the folder', () => {
    expect(ipcInput.rename.safeParse(['/Users/me/문서/a.md', '여행 준비물.txt']).success).toBe(
      true,
    );

    for (const bad of ['', '   ', '..', '.', 'a/b', 'a\\b', 'x'.repeat(256)]) {
      expect(ipcInput.rename.safeParse(['/Users/me/a.md', bad]).success, bad).toBe(false);
    }
  });

  it('requires at least one source and a destination for copy and move', () => {
    expect(ipcInput.transfer.safeParse({ sources: [], destinationFolder: '/tmp' }).success).toBe(
      false,
    );
    expect(
      ipcInput.transfer.safeParse({ sources: ['/tmp/a'], destinationFolder: '/tmp/b' }).success,
    ).toBe(true);
  });

  it('requires the modification time read with the file when saving text', () => {
    const file = { path: '/tmp/a.md', text: '본문', modifiedAt: '2026-12-07T01:00:00.000Z' };

    expect(ipcInput.textFile.safeParse(file).success).toBe(true);
    expect(ipcInput.textFile.safeParse({ ...file, modifiedAt: 'yesterday' }).success).toBe(false);
  });

  it('trims the question and rejects an empty one', () => {
    const request = {
      rootPath: '/Users/me/여행',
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
