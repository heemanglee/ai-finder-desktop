import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REAL_FILES_TIMEOUT_MS } from '../../real-files-timeout';
import {
  readSystemHiddenNames,
  readSystemHiddenNamesWithDir,
  type SystemHiddenReader,
} from '../../../src/main/files/hidden';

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
 * folder's access list.
 *
 * Returns whether the refusal took effect for this process. Root ignores POSIX
 * permissions, and on the Windows CI runner the tests inside Electron's Node
 * runtime still list the folder despite the deny entry, so callers skip there.
 */
export async function denyListing(path: string): Promise<boolean> {
  if (process.platform === 'win32') {
    execFileSync('icacls', [path, '/deny', '*S-1-1-0:(RD)']);
  } else {
    await chmod(path, 0o000);
  }
  try {
    await readdir(path);
    return false;
  } catch {
    return true;
  }
}

export async function allowListing(path: string): Promise<void> {
  if (process.platform === 'win32') {
    execFileSync('icacls', [path, '/remove:d', '*S-1-1-0']);
  } else {
    await chmod(path, 0o755);
  }
}

/**
 * Sets Windows file attributes with `attrib`, such as `+h +s` for a system
 * file like `desktop.ini`. Only for tests that run on Windows.
 */
export function setAttributes(path: string, ...flags: string[]): void {
  execFileSync('attrib', [...flags, path]);
}

/**
 * The app's attribute reader with a longer limit than its 2 s on Windows.
 * Starting `cmd` on the Windows CI runner usually takes 15 to 25 ms but now and
 * then 1 to 3.4 s (AIF-60), and a read past the limit reports no system items.
 * Tests of what `dir` reports use this, so a slow start does not look like a
 * missing attribute. The limit itself has its own test with a 1 ms limit.
 */
export const patientHiddenReader: SystemHiddenReader = (folders) =>
  process.platform === 'win32'
    ? readSystemHiddenNamesWithDir(folders, REAL_FILES_TIMEOUT_MS)
    : readSystemHiddenNames(folders);
