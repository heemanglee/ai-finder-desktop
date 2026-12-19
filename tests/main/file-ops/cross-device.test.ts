import { spawnSync } from 'node:child_process';
import {
  type BigIntStats,
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  type Stats,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import type * as FsPromises from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type FileChange, FileOps } from '../../../src/main/file-ops/file-ops';
import { canTestPermissions, errorOf, TempTree, value } from './helpers';

// A move between drives cannot be made in one temporary folder, so `rename`
// fails with EXDEV here as it does when the destination is on another drive.
// `afterCp` runs after each `cp` call (the items of a folder) and
// `afterCopyFile` after each `copyFile` call (a single file) with the path just
// copied, standing in for another app that changes the original while it is
// being copied. `coarseTimes` makes `lstat` report the given times for paths
// below a folder, as a disk that keeps times in whole seconds (FAT, HFS+) does.
// `frozenTimes` makes `lstat` of a path report the modification and change
// times it had when it was frozen, as NTFS does for a second write within the
// same time step (AIF-73). `afterRead` runs after each read of a file opened
// for reading only (the content check) with the path and the bytes read so far.
const fsHooks = vi.hoisted(() => ({
  crossDevice: false,
  afterCp: undefined as ((source: string) => void) | undefined,
  afterCopyFile: undefined as ((source: string) => void) | undefined,
  coarseTimes: undefined as { below: string; timeMs: number } | undefined,
  frozenTimes: new Map<string, { mtimeNs: bigint; ctimeNs: bigint }>(),
  afterRead: undefined as ((path: string, bytesSoFar: number) => void) | undefined,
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
      fsHooks.afterCp?.(String(args[0]));
    },
    copyFile: async (...args: Parameters<typeof actual.copyFile>) => {
      await actual.copyFile(...args);
      fsHooks.afterCopyFile?.(String(args[0]));
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      const [path, flags] = args;
      if (flags !== 'r') return handle;
      let bytesSoFar = 0;
      const actualRead = handle.read.bind(handle);
      const read = async (...readArgs: Parameters<typeof actualRead>) => {
        const result = await actualRead(...readArgs);
        bytesSoFar += result.bytesRead;
        if (result.bytesRead > 0) fsHooks.afterRead?.(String(path), bytesSoFar);
        return result;
      };
      handle.read = read;
      return handle;
    },
    lstat: async (path: string, options?: { bigint?: boolean }) => {
      const frozen = fsHooks.frozenTimes.get(path);
      if (frozen && options?.bigint) {
        const stat = await actual.lstat(path, { bigint: true });
        return Object.assign(Object.create(stat) as BigIntStats, frozen);
      }
      const coarse = fsHooks.coarseTimes;
      if (!coarse || !path.startsWith(coarse.below)) return actual.lstat(path, options);
      const { timeMs } = coarse;
      const time = new Date(timeMs);
      if (!options?.bigint) {
        const stat = await actual.lstat(path);
        return Object.assign(Object.create(stat) as Stats, {
          mtimeMs: timeMs,
          ctimeMs: timeMs,
          mtime: time,
          ctime: time,
        });
      }
      const stat = await actual.lstat(path, { bigint: true });
      const ns = BigInt(timeMs) * 1_000_000n;
      return Object.assign(Object.create(stat) as BigIntStats, {
        mtimeNs: ns,
        ctimeNs: ns,
        mtimeMs: BigInt(timeMs),
        ctimeMs: BigInt(timeMs),
        mtime: time,
        ctime: time,
      });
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
  fsHooks.afterCopyFile = undefined;
  fsHooks.coarseTimes = undefined;
  fsHooks.frozenTimes.clear();
  fsHooks.afterRead = undefined;
  tree.remove();
});

const permissionIt = it.skipIf(!canTestPermissions);

/**
 * Writes `text` to the file once a write made now gets a later modification
 * time than the file has. NTFS on the Windows CI runner moves file times in
 * steps of about 0.5 to 2 ms, so two writes close together usually get the
 * same modification and change times: 259 to 281 of 300 rewrites did (AIF-60).
 * An edit of the same size with the same times cannot be told from the
 * original, so the "just saved" tests wait for the next step before editing.
 * The probe file sits outside the items being moved.
 */
function editAfterTimeStep(path: string, text: string): void {
  waitForTimeStep(path);
  writeFileSync(path, text);
}

/** Waits until a write made now gets a later modification time than `path` has. */
function waitForTimeStep(path: string): void {
  const before = statSync(path, { bigint: true }).mtimeNs;
  const probe = tree.path('time-probe');
  const deadline = Date.now() + 1000;
  for (let i = 0; ; i++) {
    writeFileSync(probe, String(i));
    if (statSync(probe, { bigint: true }).mtimeNs > before) break;
    if (Date.now() > deadline) throw new Error('File times did not move on within a second.');
  }
}

/** Overwrites the start of the file in place, keeping its size. */
function overwriteStart(path: string, text: string): void {
  const fd = openSync(path, 'r+');
  try {
    writeSync(fd, text, 0);
  } finally {
    closeSync(fd);
  }
}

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

  it('keeps an original file edited after it was copied, so the edit is not lost', async () => {
    tree.file('a/docs/plan.md', 'v1');
    tree.file('a/docs/other.md', 'other');
    const destination = tree.folder('b');
    fsHooks.afterCp = (source) => {
      if (source === tree.path('a/docs/plan.md')) writeFileSync(source, 'v2-edited');
    };

    const error = errorOf(
      await makeOps().move({ sources: [tree.path('a/docs')], destinationFolder: destination }),
    );

    // Not a name conflict or a missing item: the original changed during the move.
    expect(error).toMatchObject({ code: 'internal', path: tree.path('a/docs') });
    expect(error.message).toContain(tree.path('a/docs/plan.md'));
    expect(error.message).toContain(tree.path('b/docs'));
    expect(readFileSync(tree.path('a/docs/plan.md'), 'utf8')).toBe('v2-edited');
    expect(readFileSync(tree.path('b/docs/plan.md'), 'utf8')).toBe('v1');
    // Files that did not change are in the copy and removed from the original.
    expect(readFileSync(tree.path('b/docs/other.md'), 'utf8')).toBe('other');
    expect(existsSync(tree.path('a/docs/other.md'))).toBe(false);
    expect(changes).toEqual([{ type: 'created', paths: [tree.path('b/docs')] }]);
  });

  it('keeps an original file edited to the same size, told apart by its modification time', async () => {
    const plan = tree.file('a/docs/plan.md', 'v1');
    const lastWeek = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    utimesSync(plan, lastWeek, lastWeek);
    const destination = tree.folder('b');
    fsHooks.afterCp = () => {
      writeFileSync(plan, 'v2');
      fsHooks.afterCp = undefined;
    };

    const error = errorOf(
      await makeOps().move({ sources: [tree.path('a/docs')], destinationFolder: destination }),
    );

    expect(error.code).toBe('internal');
    expect(readFileSync(plan, 'utf8')).toBe('v2');
    expect(readFileSync(tree.path('b/docs/plan.md'), 'utf8')).toBe('v1');
  });

  it('keeps a just-saved original file edited to the same size right after it was copied', async () => {
    const plan = tree.file('a/docs/plan.md', 'v1');
    tree.file('a/docs/other.md', 'other');
    const destination = tree.folder('b');
    fsHooks.afterCp = (source) => {
      if (source === plan) editAfterTimeStep(plan, 'v2');
    };

    const error = errorOf(
      await makeOps().move({ sources: [tree.path('a/docs')], destinationFolder: destination }),
    );

    expect(error).toMatchObject({ code: 'internal', path: tree.path('a/docs') });
    expect(error.message).toContain(plan);
    expect(readFileSync(plan, 'utf8')).toBe('v2');
    expect(readFileSync(tree.path('b/docs/plan.md'), 'utf8')).toBe('v1');
    expect(readFileSync(tree.path('b/docs/other.md'), 'utf8')).toBe('other');
    expect(existsSync(tree.path('a/docs/other.md'))).toBe(false);
  });

  it('keeps a just-saved original file edited to the same size right after a single-file copy', async () => {
    const plan = tree.file('a/plan.md', 'v1');
    const destination = tree.folder('b');
    fsHooks.afterCopyFile = (source) => {
      if (source === plan) editAfterTimeStep(plan, 'v2');
    };

    const error = errorOf(
      await makeOps().move({ sources: [plan], destinationFolder: destination }),
    );

    expect(error).toMatchObject({ code: 'internal', path: plan });
    expect(readFileSync(plan, 'utf8')).toBe('v2');
    expect(readFileSync(tree.path('b/plan.md'), 'utf8')).toBe('v1');
    expect(changes).toEqual([{ type: 'created', paths: [tree.path('b/plan.md')] }]);
  });

  it('keeps an original file whose same-size edit put the old modification time back', async () => {
    const plan = tree.file('a/docs/plan.md', 'v1');
    // A whole second, so the time put back below is exactly the same.
    const saved = new Date(Math.floor(Date.now() / 1000) * 1000 - 7 * 24 * 60 * 60 * 1000);
    utimesSync(plan, saved, saved);
    const destination = tree.folder('b');
    fsHooks.afterCp = (source) => {
      if (source !== plan) return;
      writeFileSync(plan, 'v2');
      utimesSync(plan, saved, saved);
    };

    const error = errorOf(
      await makeOps().move({ sources: [tree.path('a/docs')], destinationFolder: destination }),
    );

    // Size and modification time match, so only the change time tells the edit apart.
    expect(error.code).toBe('internal');
    expect(readFileSync(plan, 'utf8')).toBe('v2');
    expect(readFileSync(tree.path('b/docs/plan.md'), 'utf8')).toBe('v1');
  });

  it('removes just-saved originals when nothing changes them during the move', async () => {
    const report = tree.file('a/report.txt', 'report');
    tree.file('a/docs/plan.md', 'plan');
    const destination = tree.folder('b');

    value(
      await makeOps().move({
        sources: [report, tree.path('a/docs')],
        destinationFolder: destination,
      }),
    );

    expect(readFileSync(tree.path('b/report.txt'), 'utf8')).toBe('report');
    expect(readFileSync(tree.path('b/docs/plan.md'), 'utf8')).toBe('plan');
    expect(existsSync(report)).toBe(false);
    expect(existsSync(tree.path('a/docs'))).toBe(false);
  });

  describe('comparing the content before removing the original (AIF-73)', () => {
    it('keeps an original file edited to the same size right after it was copied, with no wait', async () => {
      // No wait for the next time step, as another app saving right away would
      // not. On NTFS the edit usually keeps both times (AIF-60), so only the
      // content tells it apart; elsewhere the times may tell it too. How often
      // the times stayed the same is printed, to see whether the case happens.
      const rounds = 20;
      let sameTimes = 0;
      for (let round = 0; round < rounds; round++) {
        const plan = tree.file(`a/plan-${String(round)}.md`, 'v1');
        const destination = tree.folder(`b-${String(round)}`);
        fsHooks.afterCopyFile = (source) => {
          if (source !== plan) return;
          const before = statSync(plan, { bigint: true });
          writeFileSync(plan, 'v2');
          const after = statSync(plan, { bigint: true });
          if (before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs) sameTimes++;
        };

        const error = errorOf(
          await makeOps().move({ sources: [plan], destinationFolder: destination }),
        );

        expect(error).toMatchObject({ code: 'internal', path: plan });
        expect(readFileSync(plan, 'utf8')).toBe('v2');
        expect(readFileSync(tree.path(`b-${String(round)}/plan-${String(round)}.md`), 'utf8')).toBe(
          'v1',
        );
      }
      console.log(
        JSON.stringify({ case: 'AIF-73 same-size edit with no wait', rounds, sameTimes }),
      );
    });

    it('keeps an original file whose same-size edit kept both times, as within an NTFS time step', async () => {
      const plan = tree.file('a/docs/plan.md', 'v1');
      tree.file('a/docs/other.md', 'other');
      const destination = tree.folder('b');
      fsHooks.afterCp = (source) => {
        if (source !== plan) return;
        const { mtimeNs, ctimeNs } = statSync(plan, { bigint: true });
        fsHooks.frozenTimes.set(plan, { mtimeNs, ctimeNs });
        writeFileSync(plan, 'v2');
      };

      const error = errorOf(
        await makeOps().move({ sources: [tree.path('a/docs')], destinationFolder: destination }),
      );

      expect(error).toMatchObject({ code: 'internal', path: tree.path('a/docs') });
      expect(error.message).toContain(plan);
      expect(readFileSync(plan, 'utf8')).toBe('v2');
      expect(readFileSync(tree.path('b/docs/plan.md'), 'utf8')).toBe('v1');
      // Files that did not change are in the copy and removed from the original.
      expect(readFileSync(tree.path('b/docs/other.md'), 'utf8')).toBe('other');
      expect(existsSync(tree.path('a/docs/other.md'))).toBe(false);
    });

    it('keeps an original file edited in a part already read while it is read again', async () => {
      // Larger than one read, so the edit lands between reads of the check.
      const size = 10 * 1024 * 1024;
      const plan = tree.file('a/plan.bin', 'a'.repeat(size));
      const destination = tree.folder('b');
      let edited = false;
      fsHooks.afterRead = (path) => {
        if (path !== plan || edited) return;
        edited = true;
        // A later time step, so the times show the edit; the read has passed it.
        waitForTimeStep(plan);
        overwriteStart(plan, 'b');
      };

      const error = errorOf(
        await makeOps().move({ sources: [plan], destinationFolder: destination }),
      );

      expect(edited).toBe(true);
      expect(error).toMatchObject({ code: 'internal', path: plan });
      expect(readFileSync(plan, 'utf8')).toBe(`b${'a'.repeat(size - 1)}`);
      expect(readFileSync(tree.path('b/plan.bin'), 'utf8')).toBe('a'.repeat(size));
    });

    it.skipIf(process.platform !== 'win32')(
      'keeps the alternate data streams and the hidden attribute of a file on Windows',
      async () => {
        const plan = tree.file('a/plan.md', 'plan');
        writeFileSync(`${plan}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n');
        expect(spawnSync('attrib', ['+h', plan]).status).toBe(0);
        const destination = tree.folder('b');

        value(await makeOps().move({ sources: [plan], destinationFolder: destination }));

        const copy = tree.path('b/plan.md');
        expect(existsSync(plan)).toBe(false);
        expect(readFileSync(`${copy}:Zone.Identifier`, 'utf8')).toContain('ZoneId=3');
        const attributes = spawnSync('attrib', [copy], { encoding: 'utf8' }).stdout;
        expect(attributes.slice(0, attributes.indexOf(copy))).toContain('H');
      },
    );
  });

  describe('from a disk that keeps times in whole seconds', () => {
    /** Gives the files of `a` the time `timeMs`, both on disk and as `lstat` reports it. */
    function coarseTimes(timeMs: number, ...files: string[]): void {
      for (const file of files) utimesSync(file, new Date(timeMs), new Date(timeMs));
      fsHooks.coarseTimes = { below: tree.path('a'), timeMs };
    }

    it('keeps a just-saved original file whose same-size edit kept the same time', async () => {
      const plan = tree.file('a/docs/plan.md', 'v1');
      // Saved in this very second: an edit within it gets the same time on such a disk.
      const now = Math.ceil(Date.now() / 1000) * 1000;
      coarseTimes(now, plan);
      const destination = tree.folder('b');
      fsHooks.afterCp = (source) => {
        if (source !== plan) return;
        writeFileSync(plan, 'v2');
        utimesSync(plan, new Date(now), new Date(now));
      };

      const error = errorOf(
        await makeOps().move({ sources: [tree.path('a/docs')], destinationFolder: destination }),
      );

      expect(error.code).toBe('internal');
      expect(readFileSync(plan, 'utf8')).toBe('v2');
      expect(readFileSync(tree.path('b/docs/plan.md'), 'utf8')).toBe('v1');
    });

    it('keeps a just-saved original file in both places, since an edit could not be told apart', async () => {
      const plan = tree.file('a/plan.md', 'v1');
      coarseTimes(Math.ceil(Date.now() / 1000) * 1000, plan);
      const destination = tree.folder('b');

      const error = errorOf(
        await makeOps().move({ sources: [plan], destinationFolder: destination }),
      );

      expect(error.code).toBe('internal');
      expect(readFileSync(plan, 'utf8')).toBe('v1');
      expect(readFileSync(tree.path('b/plan.md'), 'utf8')).toBe('v1');
    });

    it('removes an original saved earlier', async () => {
      const report = tree.file('a/report.txt', 'report');
      const plan = tree.file('a/docs/plan.md', 'plan');
      coarseTimes(Math.floor(Date.now() / 1000) * 1000 - 60_000, report, plan);
      const destination = tree.folder('b');

      value(
        await makeOps().move({
          sources: [report, tree.path('a/docs')],
          destinationFolder: destination,
        }),
      );

      expect(readFileSync(tree.path('b/report.txt'), 'utf8')).toBe('report');
      expect(readFileSync(tree.path('b/docs/plan.md'), 'utf8')).toBe('plan');
      expect(existsSync(report)).toBe(false);
      expect(existsSync(tree.path('a/docs'))).toBe(false);
    });

    it('keeps an original file saved earlier whose same-size edit put the old time back, as FAT allows (AIF-54)', async () => {
      const plan = tree.file('a/docs/plan.md', 'v1');
      // Saved a minute ago, so the just-saved rule does not keep it. FAT has no
      // change time, so the times `lstat` reports are all that is left to compare.
      const saved = Math.floor(Date.now() / 1000) * 1000 - 60_000;
      coarseTimes(saved, plan);
      const destination = tree.folder('b');
      fsHooks.afterCp = (source) => {
        if (source !== plan) return;
        writeFileSync(plan, 'v2');
        utimesSync(plan, new Date(saved), new Date(saved));
      };

      const error = errorOf(
        await makeOps().move({ sources: [tree.path('a/docs')], destinationFolder: destination }),
      );

      expect(error).toMatchObject({ code: 'internal', path: tree.path('a/docs') });
      expect(readFileSync(plan, 'utf8')).toBe('v2');
      expect(readFileSync(tree.path('b/docs/plan.md'), 'utf8')).toBe('v1');
    });
  });

  it('still removes the original when the destination keeps modification times in coarser steps', async () => {
    const plan = tree.file('a/docs/plan.md', 'plan');
    const destination = tree.folder('b');
    // FAT keeps modification times in 2-second steps, so the copy's time can
    // be up to 2 seconds off the original's.
    fsHooks.afterCp = () => {
      const copied = tree.path('b/docs/plan.md');
      const rounded = new Date(Math.floor(statSync(plan).mtimeMs / 2000) * 2000 + 2000);
      utimesSync(copied, rounded, rounded);
    };

    value(await makeOps().move({ sources: [tree.path('a/docs')], destinationFolder: destination }));

    expect(readFileSync(tree.path('b/docs/plan.md'), 'utf8')).toBe('plan');
    expect(existsSync(tree.path('a/docs'))).toBe(false);
  });

  it('never follows a folder of the original that became a link, so files outside the move stay', async () => {
    tree.file('a/docs/sub/x.txt', 'inside');
    const outside = tree.file('outside/x.txt', 'outside');
    const destination = tree.folder('b');
    fsHooks.afterCp = () => {
      rmSync(tree.path('a/docs/sub'), { recursive: true });
      // A junction needs no extra rights on Windows; other systems ignore the type.
      symlinkSync(tree.path('outside'), tree.path('a/docs/sub'), 'junction');
      fsHooks.afterCp = undefined;
    };

    const error = errorOf(
      await makeOps().move({ sources: [tree.path('a/docs')], destinationFolder: destination }),
    );

    expect(readFileSync(outside, 'utf8')).toBe('outside');
    expect(lstatSync(tree.path('a/docs/sub')).isSymbolicLink()).toBe(true);
    expect(readFileSync(tree.path('b/docs/sub/x.txt'), 'utf8')).toBe('inside');
    // The link is not a missing item, so the code does not say not-found.
    expect(error).toMatchObject({ code: 'internal', path: tree.path('a/docs') });
    expect(error.message).toContain(tree.path('a/docs/sub'));
  });
});
