import { existsSync, readFileSync } from 'node:fs';
import type * as FsPromises from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileOps } from '../../../src/main/file-ops/file-ops';
import { canTestPermissions, errorOf, TempTree, value } from './helpers';

// A move between drives cannot be made in one temporary folder, so `rename`
// fails with EXDEV here as it does when the destination is on another drive.
const crossDevice = vi.hoisted(() => ({ on: false }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return {
    ...actual,
    rename: (from: string, to: string) =>
      crossDevice.on
        ? Promise.reject(Object.assign(new Error('EXDEV: cross-device link'), { code: 'EXDEV' }))
        : actual.rename(from, to),
  };
});

let tree: TempTree;

function makeOps(): FileOps {
  return new FileOps({
    platform: process.platform,
    trashItem: () => Promise.reject(new Error('not used')),
    openPath: () => Promise.resolve(''),
  });
}

beforeEach(() => {
  tree = new TempTree();
  crossDevice.on = true;
});

afterEach(() => {
  crossDevice.on = false;
  tree.remove();
});

describe('FileOps.move across drives', () => {
  it('copies the item and removes the original only after the copy is complete', async () => {
    const report = tree.file('a/report.txt', 'report');
    tree.file('a/docs/notes/plan.md', 'plan');
    const destination = tree.folder('b');

    const entries = value(
      await makeOps().move({
        sources: [report, tree.path('a/docs')],
        destinationFolder: destination,
      }),
    );

    expect(entries.map((entry) => entry.path)).toEqual([
      tree.path('b/report.txt'),
      tree.path('b/docs'),
    ]);
    expect(readFileSync(tree.path('b/report.txt'), 'utf8')).toBe('report');
    expect(readFileSync(tree.path('b/docs/notes/plan.md'), 'utf8')).toBe('plan');
    expect(existsSync(report)).toBe(false);
    expect(existsSync(tree.path('a/docs'))).toBe(false);
  });

  it.skipIf(!canTestPermissions)(
    'keeps the original and leaves no half copy when a file cannot be read',
    async () => {
      tree.file('a/docs/readable.txt');
      const secret = tree.file('a/docs/secret.txt');
      tree.chmod(secret, 0o000);
      const destination = tree.folder('b');

      const error = errorOf(
        await makeOps().move({ sources: [tree.path('a/docs')], destinationFolder: destination }),
      );

      expect(error.code).toBe('access-denied');
      expect(existsSync(tree.path('a/docs/readable.txt'))).toBe(true);
      expect(existsSync(tree.path('b/docs'))).toBe(false);
    },
  );
});
