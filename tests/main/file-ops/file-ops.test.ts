import { existsSync, lstatSync, readdirSync, readFileSync, renameSync, utimesSync } from 'node:fs';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type FileChange, FileOps, type FileOpsDeps } from '../../../src/main/file-ops/file-ops';
import { canTestPermissions, errorOf, TempTree, tempDiskIgnoresCase, value } from './helpers';

let tree: TempTree;
let trashFolder: string;
let changes: FileChange[];
let opened: string[];
let trashCalls: string[];

/**
 * The OS trash stands in as a folder in the temporary tree: `trashItem` moves
 * the item there, as `shell.trashItem` moves it to the OS trash.
 */
function makeOps(overrides: Partial<FileOpsDeps> = {}): FileOps {
  const ops = new FileOps({
    platform: process.platform,
    trashItem: (path) => {
      trashCalls.push(path);
      renameSync(path, join(trashFolder, basename(path)));
      return Promise.resolve();
    },
    openPath: (path) => {
      opened.push(path);
      return Promise.resolve('');
    },
    ...overrides,
  });
  ops.onChange((change) => changes.push(change));
  return ops;
}

beforeEach(() => {
  tree = new TempTree();
  trashFolder = tree.folder('.os-trash');
  changes = [];
  opened = [];
  trashCalls = [];
});

afterEach(() => {
  tree.remove();
});

const permissionIt = it.skipIf(!canTestPermissions);
/** `Report.txt` and `report.txt` name the same item only on a case-insensitive disk. */
const ignoreCaseIt = it.skipIf(!tempDiskIgnoresCase);

describe('FileOps.copy', () => {
  it('copies files and folders into another folder with their content and modification time', async () => {
    const report = tree.file('a/report.txt', 'report body');
    const old = new Date('2020-01-02T03:04:05.000Z');
    utimesSync(report, old, old);
    tree.file('a/docs/notes/plan.md', 'plan');
    const destination = tree.folder('b');

    const entries = value(
      await makeOps().copy({
        sources: [report, tree.path('a/docs')],
        destinationFolder: destination,
      }),
    );

    expect(entries.map((entry) => [entry.name, entry.kind])).toEqual([
      ['report.txt', 'file'],
      ['docs', 'folder'],
    ]);
    expect(entries[0]?.path).toBe(tree.path('b/report.txt'));
    expect(entries[0]?.size).toBe('report body'.length);
    expect(readFileSync(tree.path('b/report.txt'), 'utf8')).toBe('report body');
    expect(Math.abs(lstatSync(tree.path('b/report.txt')).mtimeMs - old.getTime())).toBeLessThan(
      1000,
    );
    expect(readFileSync(tree.path('b/docs/notes/plan.md'), 'utf8')).toBe('plan');
    // The original stays.
    expect(readFileSync(report, 'utf8')).toBe('report body');
    expect(changes).toEqual([
      { type: 'created', paths: [tree.path('b/report.txt'), tree.path('b/docs')] },
    ]);
  });

  it('names a copy "<name> 복사본 n" when the name is taken, so copying into the same folder works', async () => {
    const report = tree.file('a/report.txt', 'original');
    const docs = tree.folder('a/docs');
    const ops = makeOps();

    const first = value(
      await ops.copy({ sources: [report, docs], destinationFolder: tree.path('a') }),
    );
    const second = value(await ops.copy({ sources: [report], destinationFolder: tree.path('a') }));

    expect(first.map((entry) => entry.name)).toEqual(['report 복사본 1.txt', 'docs 복사본 1']);
    expect(second.map((entry) => entry.name)).toEqual(['report 복사본 2.txt']);
    expect(readFileSync(tree.path('a/report 복사본 2.txt'), 'utf8')).toBe('original');
  });

  it('never overwrites an item with the same name in the destination', async () => {
    const report = tree.file('a/report.txt', 'new');
    tree.file('b/report.txt', 'existing');

    const [entry] = value(
      await makeOps().copy({ sources: [report], destinationFolder: tree.path('b') }),
    );

    expect(entry?.name).toBe('report 복사본 1.txt');
    expect(readFileSync(tree.path('b/report.txt'), 'utf8')).toBe('existing');
    expect(readFileSync(tree.path('b/report 복사본 1.txt'), 'utf8')).toBe('new');
  });

  it('refuses to copy a folder into itself', async () => {
    tree.file('a/docs/plan.md');

    const error = errorOf(
      await makeOps().copy({
        sources: [tree.path('a/docs')],
        destinationFolder: tree.path('a/docs'),
      }),
    );

    expect(error.code).toBe('invalid-input');
    expect(readdirSync(tree.path('a/docs'))).toEqual(['plan.md']);
  });

  it('fails with not-found for a missing source or destination', async () => {
    const report = tree.file('a/report.txt');
    const ops = makeOps();

    const missingSource = errorOf(
      await ops.copy({ sources: [tree.path('a/gone.txt')], destinationFolder: tree.path('a') }),
    );
    const missingDestination = errorOf(
      await ops.copy({ sources: [report], destinationFolder: tree.path('nowhere') }),
    );

    expect(missingSource).toMatchObject({ code: 'not-found', path: tree.path('a/gone.txt') });
    expect(missingDestination).toMatchObject({ code: 'not-found', path: tree.path('nowhere') });
    expect(changes).toEqual([]);
  });

  it('rejects a relative path as invalid input', async () => {
    const error = errorOf(
      await makeOps().copy({ sources: ['a/report.txt'], destinationFolder: tree.path() }),
    );

    expect(error.code).toBe('invalid-input');
  });

  permissionIt('fails with access-denied when the destination cannot be written', async () => {
    const report = tree.file('a/report.txt');
    const locked = tree.folder('locked');
    tree.chmod(locked, 0o555);

    const error = errorOf(await makeOps().copy({ sources: [report], destinationFolder: locked }));

    expect(error).toMatchObject({ code: 'access-denied', path: report });
    expect(readdirSync(locked)).toEqual([]);
  });

  permissionIt('removes a half-copied folder when a file inside cannot be read', async () => {
    tree.file('a/docs/readable.txt');
    const secret = tree.file('a/docs/secret.txt');
    tree.chmod(secret, 0o000);
    tree.folder('b');

    const denied = errorOf(
      await makeOps().copy({ sources: [tree.path('a/docs')], destinationFolder: tree.path('b') }),
    );

    expect(denied.code).toBe('access-denied');
    expect(readdirSync(tree.path('b'))).toEqual([]);
    expect(changes).toEqual([]);
  });

  permissionIt(
    'removes a half copy holding a read-only folder and returns the original error',
    async () => {
      tree.file('a/docs/a-locked/b.txt');
      tree.chmod(tree.path('a/docs/a-locked'), 0o555);
      const secret = tree.file('a/docs/z-secret.txt');
      tree.chmod(secret, 0o000);
      tree.folder('b');

      const denied = errorOf(
        await makeOps().copy({ sources: [tree.path('a/docs')], destinationFolder: tree.path('b') }),
      );

      // The copy of a-locked keeps its read-only mode, yet the half copy is gone.
      expect(readdirSync(tree.path('b'))).toEqual([]);
      // The error is the unreadable file, not a failure to clean up.
      expect(denied).toMatchObject({ code: 'access-denied', path: tree.path('a/docs') });
      expect(denied.message).toContain('z-secret.txt');
      expect(readFileSync(tree.path('a/docs/a-locked/b.txt'), 'utf8')).toBe(
        'a/docs/a-locked/b.txt',
      );
    },
  );

  ignoreCaseIt('treats a name differing only in letter case as taken', async () => {
    const report = tree.file('a/Report.txt', 'new');
    tree.file('b/report.txt', 'existing');

    const [entry] = value(
      await makeOps().copy({ sources: [report], destinationFolder: tree.path('b') }),
    );

    expect(entry?.name).toBe('Report 복사본 1.txt');
    expect(readFileSync(tree.path('b/report.txt'), 'utf8')).toBe('existing');
  });
});

describe('FileOps.move', () => {
  it('moves files and folders and keeps their FileId', async () => {
    const report = tree.file('a/report.txt', 'report');
    tree.file('a/docs/plan.md');
    const destination = tree.folder('b');
    const idBefore = String(lstatSync(report, { bigint: true }).ino);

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
    expect(entries[0]?.id.endsWith(`:${idBefore}`)).toBe(true);
    expect(existsSync(report)).toBe(false);
    expect(readFileSync(tree.path('b/report.txt'), 'utf8')).toBe('report');
    expect(existsSync(tree.path('b/docs/plan.md'))).toBe(true);
    expect(changes).toEqual([
      {
        type: 'moved',
        moves: [
          { fromPath: report, toPath: tree.path('b/report.txt') },
          { fromPath: tree.path('a/docs'), toPath: tree.path('b/docs') },
        ],
      },
    ]);
  });

  it('fails with already-exists and moves nothing when a name is taken in the destination', async () => {
    const free = tree.file('a/free.txt');
    const taken = tree.file('a/report.txt', 'mine');
    tree.file('b/report.txt', 'theirs');

    const error = errorOf(
      await makeOps().move({ sources: [free, taken], destinationFolder: tree.path('b') }),
    );

    expect(error).toMatchObject({ code: 'already-exists', path: tree.path('b/report.txt') });
    expect(existsSync(free)).toBe(true);
    expect(readFileSync(taken, 'utf8')).toBe('mine');
    expect(readFileSync(tree.path('b/report.txt'), 'utf8')).toBe('theirs');
    expect(changes).toEqual([]);
  });

  it('fails with already-exists when two sources have the same name', async () => {
    const first = tree.file('a/report.txt');
    const second = tree.file('c/report.txt');
    const destination = tree.folder('b');

    const error = errorOf(
      await makeOps().move({ sources: [first, second], destinationFolder: destination }),
    );

    expect(error.code).toBe('already-exists');
    expect(existsSync(first) && existsSync(second)).toBe(true);
    expect(readdirSync(destination)).toEqual([]);
  });

  it('leaves an item that is already in the destination where it is', async () => {
    const report = tree.file('a/report.txt');

    const [entry] = value(
      await makeOps().move({ sources: [report], destinationFolder: tree.path('a') }),
    );

    expect(entry?.path).toBe(report);
    expect(changes).toEqual([]);
  });

  it('refuses to move a folder into its own subfolder', async () => {
    const inner = tree.folder('a/docs/inner');

    const error = errorOf(
      await makeOps().move({ sources: [tree.path('a/docs')], destinationFolder: inner }),
    );

    expect(error.code).toBe('invalid-input');
    expect(existsSync(inner)).toBe(true);
  });

  it('fails with not-found for a missing source', async () => {
    const error = errorOf(
      await makeOps().move({
        sources: [tree.path('a/gone.txt')],
        destinationFolder: tree.folder('b'),
      }),
    );

    expect(error).toMatchObject({ code: 'not-found', path: tree.path('a/gone.txt') });
  });

  it('rejects a relative path as invalid input', async () => {
    const report = tree.file('a/report.txt');
    const destination = tree.folder('b');
    const ops = makeOps();

    expect(
      errorOf(await ops.move({ sources: ['a/report.txt'], destinationFolder: destination })).code,
    ).toBe('invalid-input');
    expect(errorOf(await ops.move({ sources: [report], destinationFolder: 'b' })).code).toBe(
      'invalid-input',
    );
    expect(existsSync(report)).toBe(true);
  });

  ignoreCaseIt('fails with already-exists for a name differing only in letter case', async () => {
    const report = tree.file('a/Report.txt', 'mine');
    tree.file('b/report.txt', 'theirs');

    const error = errorOf(
      await makeOps().move({ sources: [report], destinationFolder: tree.path('b') }),
    );

    expect(error.code).toBe('already-exists');
    expect(readFileSync(report, 'utf8')).toBe('mine');
    expect(readFileSync(tree.path('b/report.txt'), 'utf8')).toBe('theirs');
  });

  ignoreCaseIt(
    'fails with already-exists when two sources differ only in letter case',
    async () => {
      const first = tree.file('a/Report.txt', 'first');
      const second = tree.file('c/report.txt', 'second');
      const destination = tree.folder('b');

      const error = errorOf(
        await makeOps().move({ sources: [first, second], destinationFolder: destination }),
      );

      expect(error.code).toBe('already-exists');
      // The second never overwrites the first.
      expect(readdirSync(destination)).toEqual(['Report.txt']);
      expect(readFileSync(tree.path('b/Report.txt'), 'utf8')).toBe('first');
      expect(readFileSync(second, 'utf8')).toBe('second');
    },
  );

  permissionIt('fails with access-denied when the source folder cannot be changed', async () => {
    const report = tree.file('locked/report.txt');
    tree.chmod(tree.path('locked'), 0o555);
    const destination = tree.folder('b');

    const error = errorOf(
      await makeOps().move({ sources: [report], destinationFolder: destination }),
    );

    expect(error).toMatchObject({ code: 'access-denied', path: report });
    expect(existsSync(report)).toBe(true);
    expect(readdirSync(destination)).toEqual([]);
  });

  permissionIt('fails with access-denied when the destination cannot be written', async () => {
    const report = tree.file('a/report.txt');
    const locked = tree.folder('locked');
    tree.chmod(locked, 0o555);

    const error = errorOf(await makeOps().move({ sources: [report], destinationFolder: locked }));

    expect(error.code).toBe('access-denied');
    expect(existsSync(report)).toBe(true);
  });
});

describe('FileOps.rename', () => {
  it('renames in place, keeps the FileId, and reports a move', async () => {
    const report = tree.file('a/report.txt', 'body');
    const id = String(lstatSync(report, { bigint: true }).ino);

    const entry = value(await makeOps().rename(report, '보고서.txt'));

    expect(entry).toMatchObject({
      name: '보고서.txt',
      path: tree.path('a/보고서.txt'),
      kind: 'file',
    });
    expect(entry.id.endsWith(`:${id}`)).toBe(true);
    expect(readFileSync(tree.path('a/보고서.txt'), 'utf8')).toBe('body');
    expect(changes).toEqual([
      { type: 'moved', moves: [{ fromPath: report, toPath: tree.path('a/보고서.txt') }] },
    ]);
  });

  it('fails with already-exists when the new name is taken and changes nothing', async () => {
    const report = tree.file('a/report.txt', 'mine');
    tree.file('a/plan.txt', 'theirs');

    const error = errorOf(await makeOps().rename(report, 'plan.txt'));

    expect(error).toMatchObject({ code: 'already-exists', path: report });
    expect(readFileSync(report, 'utf8')).toBe('mine');
    expect(readFileSync(tree.path('a/plan.txt'), 'utf8')).toBe('theirs');
  });

  it('allows changing only the letter case, also on a case-insensitive disk', async () => {
    const report = tree.file('a/report.txt');

    const entry = value(await makeOps().rename(report, 'Report.txt'));

    expect(entry.name).toBe('Report.txt');
    expect(readdirSync(tree.path('a'))).toEqual(['Report.txt']);
  });

  it('accepts the same name without touching the disk', async () => {
    const report = tree.file('a/report.txt');

    expect(value(await makeOps().rename(report, 'report.txt')).path).toBe(report);
    expect(changes).toEqual([]);
  });

  it('fails with invalid-name for names the OS does not allow', async () => {
    const report = tree.file('a/report.txt');

    expect(errorOf(await makeOps().rename(report, 'a/b')).code).toBe('invalid-name');
    expect(errorOf(await makeOps().rename(report, '..')).code).toBe('invalid-name');
    expect(errorOf(await makeOps({ platform: 'win32' }).rename(report, 'a?b')).code).toBe(
      'invalid-name',
    );
    expect(errorOf(await makeOps({ platform: 'darwin' }).rename(report, 'a:b')).code).toBe(
      'invalid-name',
    );
    expect(existsSync(report)).toBe(true);
  });

  it('fails with not-found for a missing item', async () => {
    const error = errorOf(await makeOps().rename(tree.path('a/gone.txt'), 'x.txt'));

    expect(error).toMatchObject({ code: 'not-found', path: tree.path('a/gone.txt') });
  });

  it('rejects a relative path as invalid input', async () => {
    expect(errorOf(await makeOps().rename('a/report.txt', 'x.txt')).code).toBe('invalid-input');
  });

  ignoreCaseIt(
    'fails with already-exists for another item whose name differs only in letter case',
    async () => {
      const report = tree.file('a/report.txt', 'mine');
      tree.file('a/plan.txt', 'theirs');

      const error = errorOf(await makeOps().rename(report, 'Plan.txt'));

      expect(error.code).toBe('already-exists');
      expect(readFileSync(report, 'utf8')).toBe('mine');
      expect(readdirSync(tree.path('a')).sort()).toEqual(['plan.txt', 'report.txt']);
    },
  );

  permissionIt('fails with access-denied when the folder cannot be changed', async () => {
    const report = tree.file('locked/report.txt');
    tree.chmod(tree.path('locked'), 0o555);

    const error = errorOf(await makeOps().rename(report, 'renamed.txt'));

    expect(error).toMatchObject({ code: 'access-denied', path: report });
    expect(existsSync(report)).toBe(true);
  });
});

describe('FileOps.createFolder', () => {
  it('creates an empty folder and reports it', async () => {
    const parent = tree.folder('a');

    const entry = value(await makeOps().createFolder(parent, '새 폴더'));

    expect(entry).toMatchObject({ name: '새 폴더', kind: 'folder', size: 0, hidden: false });
    expect(lstatSync(tree.path('a/새 폴더')).isDirectory()).toBe(true);
    expect(changes).toEqual([{ type: 'created', paths: [tree.path('a/새 폴더')] }]);
  });

  it('returns a hidden name as hidden instead of failing', async () => {
    const entry = value(await makeOps().createFolder(tree.folder('a'), '.cache'));

    expect(entry.hidden).toBe(true);
  });

  it('fails with already-exists when a file or folder has the name', async () => {
    const parent = tree.folder('a');
    tree.folder('a/docs');
    tree.file('a/notes', 'a file');

    expect(errorOf(await makeOps().createFolder(parent, 'docs'))).toMatchObject({
      code: 'already-exists',
      path: parent,
    });
    expect(errorOf(await makeOps().createFolder(parent, 'notes')).code).toBe('already-exists');
    expect(readFileSync(tree.path('a/notes'), 'utf8')).toBe('a file');
  });

  it('fails with invalid-name for a name the OS does not allow', async () => {
    const parent = tree.folder('a');

    expect(errorOf(await makeOps({ platform: 'win32' }).createFolder(parent, 'CON')).code).toBe(
      'invalid-name',
    );
    expect(readdirSync(parent)).toEqual([]);
  });

  it('fails with not-found for a missing parent and invalid-input for a file parent', async () => {
    const file = tree.file('a.txt');

    expect(errorOf(await makeOps().createFolder(tree.path('gone'), 'x')).code).toBe('not-found');
    expect(errorOf(await makeOps().createFolder(file, 'x')).code).toBe('invalid-input');
  });

  it('rejects a relative path as invalid input', async () => {
    expect(errorOf(await makeOps().createFolder('a', 'x')).code).toBe('invalid-input');
  });

  ignoreCaseIt('fails with already-exists for a name differing only in letter case', async () => {
    const parent = tree.folder('a');
    tree.folder('a/docs');

    expect(errorOf(await makeOps().createFolder(parent, 'Docs')).code).toBe('already-exists');
    expect(readdirSync(parent)).toEqual(['docs']);
  });

  permissionIt('fails with access-denied when the parent cannot be written', async () => {
    const locked = tree.folder('locked');
    tree.chmod(locked, 0o555);

    const error = errorOf(await makeOps().createFolder(locked, 'new'));

    expect(error).toMatchObject({ code: 'access-denied', path: locked });
    expect(readdirSync(locked)).toEqual([]);
  });
});

describe('FileOps.trash', () => {
  it('sends items to the trash, where they still exist, instead of deleting them', async () => {
    const report = tree.file('a/report.txt', 'keep me');
    const docs = tree.folder('a/docs');
    const plan = tree.file('a/docs/plan.md', 'plan');

    value(await makeOps().trash([report, docs, plan]));

    // The file inside the trashed folder goes with it, not on its own.
    expect(trashCalls).toEqual([report, docs]);
    expect(existsSync(report)).toBe(false);
    expect(readFileSync(join(trashFolder, 'report.txt'), 'utf8')).toBe('keep me');
    expect(readFileSync(join(trashFolder, 'docs/plan.md'), 'utf8')).toBe('plan');
    expect(changes).toEqual([{ type: 'trashed', paths: [report, docs] }]);
  });

  it('checks every path first, so a missing one sends nothing to the trash', async () => {
    const report = tree.file('a/report.txt');

    const error = errorOf(await makeOps().trash([report, tree.path('a/gone.txt')]));

    expect(error).toMatchObject({ code: 'not-found', path: tree.path('a/gone.txt') });
    expect(trashCalls).toEqual([]);
    expect(existsSync(report)).toBe(true);
  });

  it('rejects a relative path as invalid input and sends nothing to the trash', async () => {
    const report = tree.file('a/report.txt');

    expect(errorOf(await makeOps().trash([report, 'a/report.txt'])).code).toBe('invalid-input');
    expect(trashCalls).toEqual([]);
  });

  it('fails with internal and keeps the item when the OS trash refuses for an unknown reason', async () => {
    const report = tree.file('a/report.txt');
    const ops = makeOps({ trashItem: () => Promise.reject(new Error('Trash is not available')) });

    const error = errorOf(await ops.trash([report]));

    expect(error).toMatchObject({ code: 'internal', message: 'Trash is not available' });
    expect(existsSync(report)).toBe(true);
    expect(changes).toEqual([]);
  });

  permissionIt(
    'fails with access-denied when the folder of the item cannot be changed',
    async () => {
      const report = tree.file('locked/report.txt');
      tree.chmod(tree.path('locked'), 0o555);
      // shell.trashItem rejects with a message only, so main finds the cause on disk.
      const ops = makeOps({
        trashItem: () => Promise.reject(new Error('Operation not permitted')),
      });

      const error = errorOf(await ops.trash([report]));

      expect(error).toMatchObject({ code: 'access-denied', path: report });
      expect(existsSync(report)).toBe(true);
    },
  );
});

describe('FileOps.openWithDefaultApp', () => {
  it('opens the item with the OS default app', async () => {
    const report = tree.file('a/report.pdf');

    value(await makeOps().openWithDefaultApp(report));

    expect(opened).toEqual([report]);
  });

  it('fails with not-found for a missing item without asking the OS', async () => {
    const error = errorOf(await makeOps().openWithDefaultApp(tree.path('gone.pdf')));

    expect(error.code).toBe('not-found');
    expect(opened).toEqual([]);
  });

  it('rejects a relative path as invalid input without asking the OS', async () => {
    expect(errorOf(await makeOps().openWithDefaultApp('a/report.pdf')).code).toBe('invalid-input');
    expect(opened).toEqual([]);
  });

  it('fails with internal when the OS cannot open it', async () => {
    const report = tree.file('a/report.xyz');
    const ops = makeOps({ openPath: () => Promise.resolve('No application knows how to open it') });

    expect(errorOf(await ops.openWithDefaultApp(report))).toMatchObject({
      code: 'internal',
      message: 'No application knows how to open it',
      path: report,
    });
  });

  permissionIt('fails with access-denied when the folder cannot be entered', async () => {
    const report = tree.file('locked/report.pdf');
    tree.chmod(tree.path('locked'), 0o600);

    const error = errorOf(await makeOps().openWithDefaultApp(report));

    expect(error).toMatchObject({ code: 'access-denied', path: report });
    expect(opened).toEqual([]);
  });
});
