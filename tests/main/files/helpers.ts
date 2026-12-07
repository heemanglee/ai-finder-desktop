import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A new empty temporary folder, with symbolic links in its path resolved. */
export async function tempFolder(): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), 'aif-files-')));
}

export async function removeFolder(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true });
}

/** Root ignores POSIX permissions, so a denied folder stays readable for it. */
export const permissionsApply = process.platform === 'win32' || process.getuid?.() !== 0;

/**
 * Makes the OS refuse to list a folder, the way macOS refuses `~/.Trash`
 * without Full Disk Access. On Windows it adds a deny entry for Everyone to the
 * folder's access list, which also applies to administrators.
 */
export async function denyListing(path: string): Promise<void> {
  if (process.platform === 'win32') {
    execFileSync('icacls', [path, '/deny', '*S-1-1-0:(RD)']);
  } else {
    await chmod(path, 0o000);
  }
}

export async function allowListing(path: string): Promise<void> {
  if (process.platform === 'win32') {
    execFileSync('icacls', [path, '/remove:d', '*S-1-1-0']);
  } else {
    await chmod(path, 0o755);
  }
}
