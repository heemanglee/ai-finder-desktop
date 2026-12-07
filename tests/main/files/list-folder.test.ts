import { existsSync } from 'node:fs';
import { mkdir, rename, symlink, utimes, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listFolder } from '../../../src/main/files/list-folder';
import type { FolderListing } from '../../../src/shared/files';
import type { Result } from '../../../src/shared/result';
import { allowListing, denyListing, removeFolder, tempFolder } from './helpers';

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

    const listing = listed(await listFolder(root));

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
    const before = listed(await listFolder(root)).entries[0];
    await rename(join(root, 'before.txt'), join(root, 'after.txt'));
    const after = listed(await listFolder(root)).entries[0];

    expect(after?.name).toBe('after.txt');
    expect(after?.id).toBe(before?.id);
  });

  it('leaves out items whose name starts with a dot', async () => {
    await writeFile(join(root, '.DS_Store'), '');
    await mkdir(join(root, '.git'));
    await writeFile(join(root, 'visible.md'), '');

    expect(names(listed(await listFolder(root)))).toEqual(['visible.md']);
  });

  it('lists a hidden folder opened directly and marks the folder hidden', async () => {
    await mkdir(join(root, '.Trash'));
    await writeFile(join(root, '.Trash', 'old.txt'), '');

    const listing = listed(await listFolder(join(root, '.Trash')));

    expect(listing.folder).toMatchObject({ name: '.Trash', hidden: true });
    expect(names(listing)).toEqual(['old.txt']);
  });

  it('opens a subfolder with its own path, the way the list expands a folder', async () => {
    await mkdir(join(root, 'a', 'b'), { recursive: true });
    await writeFile(join(root, 'a', 'b', 'deep.txt'), '');

    const listing = listed(await listFolder(join(root, 'a', 'b')));

    expect(listing.folder.name).toBe('b');
    expect(names(listing)).toEqual(['deep.txt']);
  });

  it('opens a link to a folder as a folder', async () => {
    await mkdir(join(root, 'target'));
    await writeFile(join(root, 'target', 'inside.txt'), '');
    // A junction needs no administrator rights on Windows.
    await symlink(join(root, 'target'), join(root, 'link'), 'junction');

    const listing = listed(await listFolder(root));
    const link = listing.entries.find((entry) => entry.name === 'link');
    const target = listing.entries.find((entry) => entry.name === 'target');

    expect(link?.kind).toBe('folder');
    expect(link?.id).not.toBe(target?.id);
    expect(names(listed(await listFolder(join(root, 'link'))))).toEqual(['inside.txt']);
  });

  it('returns not-found for a folder that is gone', async () => {
    const gone = join(root, 'gone');

    await expect(listFolder(gone)).resolves.toMatchObject({
      ok: false,
      error: { code: 'not-found', path: gone },
    });
  });

  it('returns invalid-input for a file or a relative path', async () => {
    await writeFile(join(root, 'file.txt'), '');

    await expect(listFolder(join(root, 'file.txt'))).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    await expect(listFolder('relative/folder')).resolves.toMatchObject({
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
      await expect(listFolder(denied)).resolves.toMatchObject({
        ok: false,
        error: { code: 'access-denied', path: denied },
      });
      // The parent still lists, with the denied folder in it.
      expect(names(listed(await listFolder(root)))).toEqual(['denied']);
    } finally {
      await allowListing(denied);
    }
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
