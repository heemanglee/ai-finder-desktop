import { lstat } from 'node:fs/promises';
import { basename } from 'node:path';
import type { FileEntry, FileId } from '../../shared/files';

/**
 * The FileId of a stat: device and inode on macOS, volume serial number and
 * file index on Windows. It is the same key the indexing worker uses, so a file
 * renamed or moved here keeps its place in the index.
 */
export function fileIdOf(stat: { dev: bigint; ino: bigint }): FileId {
  return `${stat.dev.toString()}:${stat.ino.toString()}` as FileId;
}

/** Reads the FileEntry of `path` without following a symbolic link. */
export async function readEntry(path: string): Promise<FileEntry> {
  const stat = await lstat(path, { bigint: true });
  const name = basename(path);
  const folder = stat.isDirectory();
  return {
    id: fileIdOf(stat),
    path,
    name,
    kind: folder ? 'folder' : 'file',
    size: folder ? 0 : Number(stat.size),
    modifiedAt: new Date(Number(stat.mtimeMs)).toISOString(),
    hidden: name.startsWith('.'),
  };
}
