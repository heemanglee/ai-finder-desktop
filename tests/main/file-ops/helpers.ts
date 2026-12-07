import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ApiError, Result } from '../../../src/shared/result';

/**
 * Permission failures are made with chmod, which Windows ignores for folders,
 * and root ignores everywhere. Those runs skip the permission cases; the error
 * mapping tests cover the Windows codes.
 */
export const canTestPermissions =
  process.platform !== 'win32' && (process.getuid ? process.getuid() !== 0 : true);

/**
 * Whether the disk of the temporary folder treats `Report.txt` and
 * `report.txt` as one name, as macOS (APFS) and Windows (NTFS) do by default.
 */
export const tempDiskIgnoresCase = ((): boolean => {
  const probe = mkdtempSync(join(tmpdir(), 'aif-case-'));
  try {
    writeFileSync(join(probe, 'probe'), '');
    return existsSync(join(probe, 'PROBE'));
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})();

export function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`Expected success, got ${JSON.stringify(result.error)}`);
  return result.value;
}

export function errorOf(result: Result<unknown>): ApiError {
  if (result.ok) throw new Error(`Expected a failure, got ${JSON.stringify(result.value)}`);
  return result.error;
}

/** A temporary folder for one test, with helpers to fill it and lock parts of it. */
export class TempTree {
  readonly root = mkdtempSync(join(tmpdir(), 'aif-file-ops-'));

  path(...parts: string[]): string {
    return join(this.root, ...parts);
  }

  file(relativePath: string, text = relativePath): string {
    const path = this.path(relativePath);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return path;
  }

  folder(relativePath: string): string {
    const path = this.path(relativePath);
    mkdirSync(path, { recursive: true });
    return path;
  }

  /** Sets the mode of a path. Cleanup unlocks everything in the tree. */
  chmod(path: string, mode: number): void {
    chmodSync(path, mode);
  }

  /**
   * Removes the tree. Copies keep the mode of their original, so locked folders
   * can also appear outside the paths a test locked; every one is unlocked first.
   */
  remove(): void {
    unlock(this.root);
    rmSync(this.root, { recursive: true, force: true });
  }
}

function unlock(path: string): void {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) return;
  chmodSync(path, stat.isDirectory() ? 0o755 : 0o644);
  if (stat.isDirectory()) for (const child of readdirSync(path)) unlock(join(path, child));
}
