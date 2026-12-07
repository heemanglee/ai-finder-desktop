import { readdirSync } from 'node:fs';
import type * as FsPromises from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileOps } from '../../../src/main/file-ops/file-ops';
import { errorOf, TempTree } from './helpers';

// A copy that fails halfway through one file, as when the source drive is
// unplugged: `copyFile` writes part of the target and then fails with EIO.
const fsHooks = vi.hoisted(() => ({ failCopyFile: false }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return {
    ...actual,
    copyFile: async (...args: Parameters<typeof actual.copyFile>) => {
      if (!fsHooks.failCopyFile) return actual.copyFile(...args);
      const [, target, mode = 0] = args;
      const exclusive = (mode & actual.constants.COPYFILE_EXCL) !== 0;
      await actual.writeFile(target, 'part of', { flag: exclusive ? 'wx' : 'w' });
      throw Object.assign(new Error('EIO: i/o error, copyfile'), { code: 'EIO' });
    },
  };
});

let tree: TempTree;

beforeEach(() => {
  tree = new TempTree();
  fsHooks.failCopyFile = true;
});

afterEach(() => {
  fsHooks.failCopyFile = false;
  tree.remove();
});

describe('FileOps.copy when copying a file fails halfway', () => {
  it('removes the partly written file and keeps the original error', async () => {
    const report = tree.file('a/report.txt', 'report body');
    const destination = tree.folder('b');
    const ops = new FileOps({
      platform: process.platform,
      trashItem: () => Promise.reject(new Error('not used')),
      openPath: () => Promise.resolve(''),
    });

    const error = errorOf(await ops.copy({ sources: [report], destinationFolder: destination }));

    expect(error).toMatchObject({ code: 'temporarily-unavailable', path: report });
    expect(readdirSync(destination)).toEqual([]);
  });
});
