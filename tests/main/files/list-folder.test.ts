import { existsSync } from 'node:fs';
import { mkdir, rename, symlink, utimes, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SystemHiddenReader } from '../../../src/main/files/hidden';
import { listFolder } from '../../../src/main/files/list-folder';
import type { FolderListing } from '../../../src/shared/files';
import type { Result } from '../../../src/shared/result';
import {
  allowListing,
  denyListing,
  patientHiddenReader,
  removeFolder,
  setAttributes,
  tempFolder,
} from './helpers';
import { REAL_FILES_TIMEOUT_MS } from '../../real-files-timeout';

vi.setConfig({ testTimeout: REAL_FILES_TIMEOUT_MS, hookTimeout: REAL_FILES_TIMEOUT_MS });

function listed(result: Result<FolderListing>): FolderListing {
  if (!result.ok)
    throw new Error(`Expected a listing, got ${result.error.code}: ${result.error.message}`);
  return result.value;
}

function names(listing: FolderListing): string[] {
  return listing.entries.map((entry) => entry.name).sort();
}

describe('listFolder', () => {
  let root: string;

  beforeEach(async () => {
    root = await tempFolder();
  });

  afterEach(async () => {
    await removeFolder(root);
  });

  it('lists each item with its name, kind, size, modification time, and visibility', async () => {
    await mkdir(join(root, '여행'));
    await writeFile(join(root, 'notes.txt'), 'hello');
    const modified = new Date('2026-03-04T05:06:07.000Z');
    await utimes(join(root, 'notes.txt'), modified, modified);

    const listing = listed(await listFolder(root, patientHiddenReader));

    expect(listing.folder).toMatchObject({ path: root, kind: 'folder', size: 0, hidden: false });
    const byName = new Map(listing.entries.map((entry) => [entry.name, entry]));
    expect(byName.get('여행')).toMatchObject({
      path: join(root, '여행'),
      kind: 'folder',
      size: 0,
      hidden: false,
    });
    expect(byName.get('notes.txt')).toMatchObject({
      path: join(root, 'notes.txt'),
      kind: 'file',
      size: 5,
      modifiedAt: '2026-03-04T05:06:07.000Z',
      hidden: false,
    });
  });

  it('keeps the same id for an item after it is renamed', async () => {
    await writeFile(join(root, 'before.txt'), 'x');
    const before = listed(await listFolder(root, patientHiddenReader)).entries[0];
    await rename(join(root, 'before.txt'), join(root, 'after.txt'));
    const after = listed(await listFolder(root, patientHiddenReader)).entries[0];

    expect(after?.name).toBe('after.txt');
    expect(after?.id).toBe(before?.id);
  });

  it('leaves out items whose name starts with a dot', async () => {
    await writeFile(join(root, '.DS_Store'), '');
    await mkdir(join(root, '.git'));
    await writeFile(join(root, 'visible.md'), '');

    expect(names(listed(await listFolder(root, patientHiddenReader)))).toEqual(['visible.md']);
  });

  it('lists a hidden folder opened directly and marks the folder hidden', async () => {
    await mkdir(join(root, '.Trash'));
    await writeFile(join(root, '.Trash', 'old.txt'), '');

    const listing = listed(await listFolder(join(root, '.Trash'), patientHiddenReader));

    expect(listing.folder).toMatchObject({ name: '.Trash', hidden: true });
    expect(names(listing)).toEqual(['old.txt']);
  });

  it('opens a subfolder with its own path, the way the list expands a folder', async () => {
    await mkdir(join(root, 'a', 'b'), { recursive: true });
    await writeFile(join(root, 'a', 'b', 'deep.txt'), '');

    const listing = listed(await listFolder(join(root, 'a', 'b'), patientHiddenReader));

    expect(listing.folder.name).toBe('b');
    expect(names(listing)).toEqual(['deep.txt']);
  });

  it('opens a link to a folder as a folder', async () => {
    await mkdir(join(root, 'target'));
    await writeFile(join(root, 'target', 'inside.txt'), '');
    // A junction needs no administrator rights on Windows.
    await symlink(join(root, 'target'), join(root, 'link'), 'junction');

    const listing = listed(await listFolder(root, patientHiddenReader));
    const link = listing.entries.find((entry) => entry.name === 'link');
    const target = listing.entries.find((entry) => entry.name === 'target');

    expect(link?.kind).toBe('folder');
    expect(link?.id).not.toBe(target?.id);
    expect(names(listed(await listFolder(join(root, 'link'), patientHiddenReader)))).toEqual([
      'inside.txt',
    ]);
  });

  it('returns not-found for a folder that is gone', async () => {
    const gone = join(root, 'gone');

    await expect(listFolder(gone, patientHiddenReader)).resolves.toMatchObject({
      ok: false,
      error: { code: 'not-found', path: gone },
    });
  });

  it('returns invalid-input for a file or a relative path', async () => {
    await writeFile(join(root, 'file.txt'), '');

    await expect(listFolder(join(root, 'file.txt'), patientHiddenReader)).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    await expect(listFolder('relative/folder', patientHiddenReader)).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
  });

  it('returns access-denied for a folder the OS refuses to list, and other folders still list', async (context) => {
    const denied = join(root, 'denied');
    await mkdir(denied);
    await writeFile(join(denied, 'secret.txt'), '');
    if (!(await denyListing(denied))) {
      await allowListing(denied);
      context.skip('This process can still list a denied folder.');
    }
    try {
      await expect(listFolder(denied, patientHiddenReader)).resolves.toMatchObject({
        ok: false,
        error: { code: 'access-denied', path: denied },
      });
      // The parent still lists, with the denied folder in it.
      expect(names(listed(await listFolder(root, patientHiddenReader)))).toEqual(['denied']);
    } finally {
      await allowListing(denied);
    }
  });
});

describe('listFolder with the Windows attribute rule', () => {
  let root: string;

  beforeEach(async () => {
    root = await tempFolder();
    await writeFile(join(root, 'desktop.ini'), '');
    await writeFile(join(root, 'notes.txt'), '');
    await mkdir(join(root, 'AppData'));
  });

  afterEach(async () => {
    await removeFolder(root);
  });

  it('leaves out the items a reader reports as hidden and system, reading the folder and its parent at once', async () => {
    const calls: string[][] = [];
    const reader: SystemHiddenReader = (folders) => {
      calls.push([...folders]);
      return Promise.resolve(
        folders.map((folder) => new Set(folder === root ? ['desktop.ini'] : [])),
      );
    };

    const listing = listed(await listFolder(root, reader));

    expect(names(listing)).toEqual(['AppData', 'notes.txt']);
    expect(listing.entries.every((entry) => !entry.hidden)).toBe(true);
    expect(calls).toEqual([[root, dirname(root)]]);
  });

  it('marks the opened folder hidden when it is a system item of its parent, and still lists it', async () => {
    const reader: SystemHiddenReader = (folders) =>
      Promise.resolve(
        folders.map((folder) => new Set(folder === dirname(root) ? [basename(root)] : [])),
      );

    const listing = listed(await listFolder(root, reader));

    expect(listing.folder.hidden).toBe(true);
    expect(names(listing)).toEqual(['AppData', 'desktop.ini', 'notes.txt']);
  });

  it('lists every item as a normal item when the attributes cannot be read', async () => {
    const failing: SystemHiddenReader = () => Promise.reject(new Error('cmd did not start'));

    const listing = listed(await listFolder(root, failing));

    expect(names(listing)).toEqual(['AppData', 'desktop.ini', 'notes.txt']);
    expect(listing.folder.hidden).toBe(false);
  });

  it('still reports a missing folder as not-found when the attributes cannot be read', async () => {
    const gone = join(root, 'gone');
    const failing: SystemHiddenReader = () => Promise.reject(new Error('cmd did not start'));

    await expect(listFolder(gone, failing)).resolves.toMatchObject({
      ok: false,
      error: { code: 'not-found', path: gone },
    });
  });
});

describe.runIf(process.platform === 'win32')('listFolder on Windows', () => {
  let root: string;

  beforeEach(async () => {
    root = await tempFolder();
  });

  afterEach(async () => {
    await removeFolder(root);
  });

  it('leaves out items with both the hidden and system attributes, and lists items with only the hidden attribute', async () => {
    await writeFile(join(root, 'desktop.ini'), '');
    await writeFile(join(root, '시스템 파일.txt'), '');
    await mkdir(join(root, '$Recycle.Bin'));
    await writeFile(join(root, 'hidden-only.txt'), '');
    await mkdir(join(root, 'AppData'));
    await writeFile(join(root, '보통 파일.txt'), '');
    setAttributes(join(root, 'desktop.ini'), '+h', '+s');
    setAttributes(join(root, '시스템 파일.txt'), '+h', '+s');
    setAttributes(join(root, '$Recycle.Bin'), '+h', '+s');
    setAttributes(join(root, 'hidden-only.txt'), '+h');
    setAttributes(join(root, 'AppData'), '+h');

    const listing = listed(await listFolder(root, patientHiddenReader));

    expect(names(listing)).toEqual(['AppData', 'hidden-only.txt', '보통 파일.txt'].sort());
    expect(listing.entries.every((entry) => !entry.hidden)).toBe(true);
  });

  it('lists a hidden and system folder opened directly and marks it hidden', async () => {
    const bin = join(root, '$Recycle.Bin');
    await mkdir(bin);
    await writeFile(join(bin, 'old.txt'), '');
    setAttributes(bin, '+h', '+s');

    const listing = listed(await listFolder(bin, patientHiddenReader));

    expect(listing.folder).toMatchObject({ name: '$Recycle.Bin', hidden: true });
    expect(names(listing)).toEqual(['old.txt']);
  });

  it('applies the rule in a folder whose path has Korean letters and cmd syntax', async () => {
    const tricky = join(root, '내 문서 %PATH% & (1)');
    await mkdir(tricky);
    await writeFile(join(tricky, 'desktop.ini'), '');
    await writeFile(join(tricky, '메모.txt'), '');
    setAttributes(join(tricky, 'desktop.ini'), '+h', '+s');

    expect(names(listed(await listFolder(tricky, patientHiddenReader)))).toEqual(['메모.txt']);
  });
});

describe('listFolder on this OS', () => {
  it('lists the home folder', async () => {
    const listing = listed(await listFolder(homedir()));

    expect(listing.folder.kind).toBe('folder');
    expect(listing.entries.every((entry) => !entry.name.startsWith('.'))).toBe(true);
  });

  // The OS creates these on a normal account. A bare CI image may not have them.
  it.each(['Documents', 'Downloads', 'Desktop'])('lists %s in the home folder', async (name) => {
    const path = join(homedir(), name);
    if (!existsSync(path)) return;

    expect(listed(await listFolder(path)).folder.path).toBe(path);
  });
});
