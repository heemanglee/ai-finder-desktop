import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { chown, copyFile, lstat, open, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

/**
 * The steps of an atomic save, so tests can make any of them fail. Every step
 * works on the temporary file only; the original is touched once, by `replace`.
 */
export interface SaveSteps {
  /** Creates the empty temporary file. Fails if it already exists. */
  createTemp(path: string): Promise<void>;
  /**
   * Gives the temporary file the original's permissions and other metadata
   * (macOS extended attributes such as Finder tags, ACLs, and flags; Windows
   * attributes and alternate data streams). The contents are replaced next.
   */
  copyMetadata(original: string, temp: string): Promise<void>;
  /** Replaces the file's contents with the bytes and flushes them to the disk. */
  writeContents(path: string, bytes: Uint8Array): Promise<void>;
  /** Makes the user and group of the file the given ones. Not called on Windows. */
  keepOwner(path: string, uid: number, gid: number): Promise<void>;
  /** Puts the temporary file in the original's place in one step. */
  replace(temp: string, original: string): Promise<void>;
}

const execFileAsync = promisify(execFile);

async function createTemp(path: string): Promise<void> {
  // 'wx' fails if the name exists. 0o600 keeps the half-written file private
  // until it gets the original's mode.
  const handle = await open(path, 'wx', 0o600);
  await handle.close();
}

/**
 * Node's `copyFile` keeps only the mode on macOS, not extended attributes or
 * ACLs, so macOS uses `cp -p`, which keeps both, the flags, and the owner when
 * allowed. On Windows `copyFile` is `CopyFileW`, which keeps attributes and
 * alternate data streams.
 */
function copyMetadataFor(platform: NodeJS.Platform): SaveSteps['copyMetadata'] {
  if (platform === 'darwin')
    return (original, temp) =>
      execFileAsync('/bin/cp', ['-p', original, temp]).then(() => undefined);
  return (original, temp) => copyFile(original, temp);
}

async function writeContents(path: string, bytes: Uint8Array): Promise<void> {
  const handle = await open(path, 'r+');
  try {
    await handle.truncate(0);
    await handle.write(bytes, 0, bytes.length, 0);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export function defaultSaveSteps(platform: NodeJS.Platform): SaveSteps {
  return {
    createTemp,
    copyMetadata: copyMetadataFor(platform),
    writeContents,
    keepOwner: (path, uid, gid) => chown(path, uid, gid),
    replace: rename,
  };
}

/** Why a save stopped before it touched the original. */
export class SaveRefused extends Error {
  constructor(
    readonly code: 'modified-on-disk' | 'access-denied',
    message: string,
  ) {
    super(message);
  }
}

/** Whether two stats are of the same, unchanged file. */
function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs;
}

/** Flushes the folder entry of the rename where the OS allows opening a folder. */
async function syncFolder(folder: string, platform: NodeJS.Platform): Promise<void> {
  if (platform === 'win32') return;
  try {
    const handle = await open(folder, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // The rename is done; a folder that cannot be flushed only loses durability.
  }
}

/**
 * Saves `bytes` as the contents of `path`, the real path of a regular file,
 * without ever leaving it half written:
 *
 * 1. Create a temporary file next to it (same folder, so the same drive). Its
 *    name starts with a dot, so the file list and the folder watcher skip it.
 * 2. Copy the original's metadata to it, then write and flush the new bytes.
 * 3. Check the user and group stayed the original's (rename would otherwise
 *    hand the file to the app's user). If they cannot be kept, stop.
 * 4. Check the original is still the file `expected` describes, so a change
 *    made while saving is not overwritten.
 * 5. Rename the temporary file over the original. The OS does this in one
 *    step: the path holds either the old or the new contents, never a mix.
 *
 * Any failure removes the temporary file and leaves the original as it was.
 * The saved file is a new file, so its OS file number (and FileId) changes,
 * and a hard link to the original keeps the old contents.
 */
export async function replaceContents(
  path: string,
  bytes: Uint8Array,
  expected: BigIntStats,
  steps: SaveSteps,
  platform: NodeJS.Platform,
): Promise<void> {
  const folder = dirname(path);
  const temp = join(folder, `.aif-save-${randomBytes(6).toString('hex')}.tmp`);
  await steps.createTemp(temp);
  try {
    await steps.copyMetadata(path, temp);
    await steps.writeContents(temp, bytes);
    if (platform !== 'win32') {
      const uid = Number(expected.uid);
      const gid = Number(expected.gid);
      const written = await lstat(temp);
      if (written.uid !== uid || written.gid !== gid) {
        try {
          await steps.keepOwner(temp, uid, gid);
        } catch (error) {
          throw new SaveRefused(
            'access-denied',
            `The file's owner or group cannot be kept, so it was not saved: ${String(error)}`,
          );
        }
      }
    }
    const now = await lstat(path, { bigint: true });
    if (!sameFile(now, expected)) {
      throw new SaveRefused(
        'modified-on-disk',
        'The file changed on disk while it was being saved.',
      );
    }
    await steps.replace(temp, path);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
  await syncFolder(folder, platform);
}
