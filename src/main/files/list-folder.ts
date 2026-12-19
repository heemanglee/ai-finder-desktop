import { lstat, readdir, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { FileEntry, FileId, FolderListing } from '../../shared/files';
import type { Result } from '../../shared/result';
import { fail, failFromError } from './errors';
import { type SystemHiddenReader, hiddenRules, readSystemHiddenNames } from './hidden';

/**
 * Reads one item. The id comes from the item itself (`lstat`), so a symbolic
 * link keeps its own id. Kind, size, and time come from what the link points
 * to, so a link to a folder opens like a folder. A broken link is listed as a file.
 */
async function entryAt(path: string, name: string, hidden: boolean): Promise<FileEntry> {
  const { own, target } = await statAt(path);
  const kind = kindOf(target);
  return {
    // The OS file number: device and inode on macOS, volume serial and file index on Windows.
    id: `${own.dev.toString()}:${own.ino.toString()}` as FileId,
    path,
    name,
    kind,
    size: kind === 'folder' ? 0 : Number(target.size),
    modifiedAt: new Date(Number(target.mtimeMs)).toISOString(),
    hidden,
  };
}

/** The item itself and, for a symbolic link, what it points to. A broken link is its own target. */
async function statAt(path: string) {
  const own = await lstat(path, { bigint: true });
  const target = own.isSymbolicLink() ? await stat(path, { bigint: true }).catch(() => own) : own;
  return { own, target };
}

function kindOf(target: { isDirectory(): boolean }): FileEntry['kind'] {
  return target.isDirectory() ? 'folder' : 'file';
}

/**
 * Whether an item is a file or a folder, decided the way `listFolder` lists it:
 * a link takes the kind of what it points to, and a broken link is a file.
 * Rejects when the item cannot be checked, such as when it does not exist.
 */
export async function itemKindAt(path: string): Promise<FileEntry['kind']> {
  return kindOf((await statAt(path)).target);
}

/** The name shown for a folder. A drive or file system root has no base name, so it shows the path. */
function nameOf(path: string): string {
  return basename(path) || path;
}

/**
 * Lists the items in a folder, without hidden items: names starting with a dot,
 * and on Windows items whose hidden and system attributes are both on (see
 * `hidden.ts`). The folder itself may be hidden, such as the macOS trash
 * `~/.Trash`, and still lists.
 *
 * The attributes of the folder's items and of the folder itself (in its
 * parent) are read with one process, alongside `readdir`. When they cannot be
 * read, only the name rule applies and the listing still succeeds.
 *
 * Errors: `not-found` when the folder is gone, `access-denied` when the OS
 * refuses to read it (on macOS, for example `~/.Trash` without Full Disk
 * Access), `invalid-input` for a relative path or a file, and
 * `temporarily-unavailable` for a drive that does not answer.
 */
export async function listFolder(
  requested: string,
  readSystemHidden: SystemHiddenReader = readSystemHiddenNames,
): Promise<Result<FolderListing>> {
  if (!isAbsolute(requested)) {
    return fail('invalid-input', `${requested} is not an absolute path.`, requested);
  }
  const path = resolve(requested);

  // A drive or file system root has no parent and is never hidden.
  const parent = dirname(path);
  const hasParent = parent !== path;

  let folder: FileEntry;
  let names: string[];
  try {
    folder = await entryAt(path, nameOf(path), false);
    if (folder.kind !== 'folder') return fail('invalid-input', `${path} is not a folder.`, path);
    const [all, [isHiddenInside, isHiddenInParent]] = await Promise.all([
      readdir(path),
      hiddenRules(hasParent ? [path, parent] : [path], readSystemHidden),
    ]);
    names = all.filter((name) => isHiddenInside?.(name) !== true);
    folder.hidden = isHiddenInParent?.(folder.name) ?? false;
  } catch (error) {
    return failFromError(error, path);
  }

  const read = await Promise.all(
    names
      // An item that disappears or cannot be read between `readdir` and `lstat`
      // is left out, so one item does not fail the whole folder.
      .map((name) => entryAt(join(path, name), name, false).catch(() => undefined)),
  );
  return {
    ok: true,
    value: { folder, entries: read.filter((entry) => entry !== undefined) },
  };
}
