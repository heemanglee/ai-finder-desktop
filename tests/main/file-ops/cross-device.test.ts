import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import type * as FsPromises from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type FileChange, FileOps } from '../../../src/main/file-ops/file-ops';
import { canTestPermissions, errorOf, TempTree, value } from './helpers';

// A move between drives cannot be made in one temporary folder, so `rename`
// fails with EXDEV here as it does when the destination is on another drive.
// `afterCp` runs after each `cp` call, standing in for another app that
// changes the original while it is being copied.
const fsHooks = vi.hoisted(() => ({
  crossDevice: false,
  afterCp: undefined as (() => void) | undefined,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return {
    ...actual,
    rename: (from: string, to: string) =>
      fsHooks.crossDevice
        ? Promise.reject(Object.assign(new Error('EXDEV: cross-device link'), { code: 'EXDEV' }))
        : actual.rename(from, to),
    cp: async (...args: Parameters<typeof actual.cp>) => {
      await actual.cp(...args);
      fsHooks.afterCp?.();
    },
  };
});

let tree: TempTree;
let changes: FileChange[];

function makeOps(): FileOps {
  const ops = new FileOps({
    platform: process.platform,
    trashItem: () => Promise.reject(new Error('not used')),
    openPath: () => Promise.resolve(''),
  });
  ops.onChange((change) => changes.push(change));
  return ops;
}

beforeEach(() => {
  tree = new TempTree();
  changes = [];
  fsHooks.crossDevice = true;
});

afterEach(() => {
  fsHooks.crossDevice = false;
  fsHooks.afterCp = undefined;
  tree.remove();
});

const permissionIt = it.skipIf(!canTestPermissions);

/** The text of a file in the original or, when the original is gone, in the copy. */
function survivingText(original: string, copy: string): string {
  if (existsSync(original)) return readFileSync(original, 'utf8');
  return readFileSync(copy, 'utf8');
}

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

  permissionIt(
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

  permissionIt(
    'keeps the complete copy when part of the original cannot be removed, so no file is lost',
    async () => {
      tree.file('a/docs/a.txt', 'first');
      tree.file('a/docs/locked/b.txt', 'second');
      tree.chmod(tree.path('a/docs/locked'), 0o555);
      const destination = tree.folder('b');

      const error = errorOf(
        await makeOps().move({ sources: [tree.path('a/docs')], destinationFolder: destination }),
      );

      // The cause of the failed removal is the error code; the message says where the copy is.
      expect(error).toMatchObject({ code: 'access-denied', path: tree.path('a/docs') });
      expect(error.message).toContain(tree.path('b/docs'));
      // Every file is still on disk: in the original, or in the copy when the original is gone.
      expect(survivingText(tree.path('a/docs/a.txt'), tree.path('b/docs/a.txt'))).toBe('first');
      expect(
        survivingText(tree.path('a/docs/locked/b.txt'), tree.path('b/docs/locked/b.txt')),
      ).toBe('second');
      // The copy is whole, so it alone holds everything.
      expect(readFileSync(tree.path('b/docs/a.txt'), 'utf8')).toBe('first');
      expect(readFileSync(tree.path('b/docs/locked/b.txt'), 'utf8')).toBe('second');
      expect(changes).toEqual([{ type: 'created', paths: [tree.path('b/docs')] }]);
    },
  );

  permissionIt(
    'fails before copying when the folder holding the original cannot be changed',
    async () => {
      tree.file('locked/docs/plan.md', 'plan');
      tree.chmod(tree.path('locked'), 0o555);
      const destination = tree.folder('b');

      const error = errorOf(
        await makeOps().move({
          sources: [tree.path('locked/docs')],
          destinationFolder: destination,
        }),
      );

      expect(error).toMatchObject({ code: 'access-denied', path: tree.path('locked/docs') });
      expect(readFileSync(tree.path('locked/docs/plan.md'), 'utf8')).toBe('plan');
      expect(readdirSync(destination)).toEqual([]);
    },
  );

  it('removes only what was copied, so a file added to the original meanwhile stays', async () => {
    tree.file('a/docs/plan.md', 'plan');
    const destination = tree.folder('b');
    fsHooks.afterCp = () => {
      writeFileSync(tree.path('a/docs/late.txt'), 'late');
      fsHooks.afterCp = undefined;
    };

    const error = errorOf(
      await makeOps().move({ sources: [tree.path('a/docs')], destinationFolder: destination }),
    );

    expect(error).toMatchObject({ code: 'internal', path: tree.path('a/docs') });
    expect(readFileSync(tree.path('a/docs/late.txt'), 'utf8')).toBe('late');
    expect(readFileSync(tree.path('b/docs/plan.md'), 'utf8')).toBe('plan');
    expect(existsSync(tree.path('a/docs/plan.md'))).toBe(false);
  });
});
