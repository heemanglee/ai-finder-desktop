import { lstat, stat } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import type { FileEntry, FileId } from '../../shared/files';
import { type SystemHiddenReader, hiddenRules, readSystemHiddenNames } from './hidden';

/**
 * The one place a `FileEntry` is built in main, for `listFolder`, the file
 * operations, and the editor's save (preload API spec "파일 작업 결과
 * `FileEntry`", AIF-53). An operation's result is the value `listFolder`
 * returns for the same item.
 */

/**
 * The FileId of a stat: device and inode on macOS, volume serial number and
 * file index on Windows. It is the same key the indexing worker uses, so a file
 * renamed or moved keeps its place in the index.
 */
export function fileIdOf(stat: { dev: bigint; ino: bigint }): FileId {
  return `${stat.dev.toString()}:${stat.ino.toString()}` as FileId;
}

/**
 * The FileId of the item itself, without following a symbolic link and
 * without the hidden check. Rejects when the item cannot be read.
 */
export async function fileIdAt(path: string): Promise<FileId> {
  return fileIdOf(await lstat(path, { bigint: true }));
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
 * Reads one item with the given `hidden`. The id comes from the item itself
 * (`lstat`), so a symbolic link keeps its own id. Kind, size, and time come
 * from what the link points to, so a link to a folder opens like a folder. A
 * broken link is its own kind, size, and time. Rejects when the item cannot
 * be read.
 */
export async function entryAt(path: string, name: string, hidden: boolean): Promise<FileEntry> {
  const { own, target } = await statAt(path);
  const kind = kindOf(target);
  return {
    id: fileIdOf(own),
    path,
    name,
    kind,
    size: kind === 'folder' ? 0 : Number(target.size),
    modifiedAt: new Date(Number(target.mtimeMs)).toISOString(),
    hidden,
  };
}

/**
 * Whether an item is a file or a folder, decided the way `listFolder` lists it:
 * a link takes the kind of what it points to, and a broken link is a file.
 * Rejects when the item cannot be checked, such as when it does not exist.
 */
export async function itemKindAt(path: string): Promise<FileEntry['kind']> {
  return kindOf((await statAt(path)).target);
}

/**
 * Fills `hidden` of entries read with `entryAt`, reading the hidden rule of
 * each folder the entries are in once (one attribute read for all folders on
 * Windows). Attributes that cannot be read leave only the name rule, so this
 * never rejects. A drive or file system root is never hidden.
 */
export async function markHidden(
  entries: FileEntry[],
  readSystemHidden: SystemHiddenReader = readSystemHiddenNames,
): Promise<void> {
  const folders = [
    ...new Set(
      entries.filter((entry) => dirname(entry.path) !== entry.path).map((e) => dirname(e.path)),
    ),
  ];
  if (folders.length === 0) return;
  const rules = await hiddenRules(folders, readSystemHidden);
  for (const entry of entries) {
    const rule = rules[folders.indexOf(dirname(entry.path))];
    entry.hidden = rule?.(entry.name) ?? false;
  }
}

/**
 * Reads the FileEntry of one item that exists, such as the result of a rename,
 * with `hidden` from its folder's hidden rule. Rejects when the item cannot be read.
 */
export async function readEntry(
  path: string,
  readSystemHidden: SystemHiddenReader = readSystemHiddenNames,
): Promise<FileEntry> {
  const entry = await entryAt(path, basename(path), false);
  await markHidden([entry], readSystemHidden);
  return entry;
}
