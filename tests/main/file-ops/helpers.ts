import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
  private readonly locked: string[] = [];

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

  /** Sets the mode of a path and restores it before cleanup. */
  chmod(path: string, mode: number): void {
    chmodSync(path, mode);
    this.locked.push(path);
  }

  remove(): void {
    for (const path of this.locked.reverse()) chmodSync(path, 0o755);
    rmSync(this.root, { recursive: true, force: true });
  }
}
