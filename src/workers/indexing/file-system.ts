import { lstat, readdir, readFile } from 'node:fs/promises';
import type { SkipReason } from '../../shared/search-scope';

/** What the worker needs from a file or folder. */
export interface FileStat {
  /**
   * The OS file number: device and inode on macOS, volume serial number and
   * file index on Windows. It stays the same across renames and moves on the
   * same drive.
   */
  key: string;
  isFile: boolean;
  isDirectory: boolean;
  isSymbolicLink: boolean;
  size: number;
  modifiedMs: number;
}

/** File access used by scanning and text extraction. Tests replace it to simulate failures. */
export interface FileSystem {
  lstat(path: string): Promise<FileStat>;
  readdir(path: string): Promise<string[]>;
  readFile(path: string): Promise<Uint8Array>;
}

export const nodeFileSystem: FileSystem = {
  async lstat(path) {
    const stat = await lstat(path, { bigint: true });
    return {
      key: `${stat.dev.toString()}:${stat.ino.toString()}`,
      isFile: stat.isFile(),
      isDirectory: stat.isDirectory(),
      isSymbolicLink: stat.isSymbolicLink(),
      size: Number(stat.size),
      modifiedMs: Number(stat.mtimeNs / 1000n) / 1000,
    };
  },
  readdir: (path) => readdir(path),
  readFile: (path) => readFile(path),
};

/** Errors that mean the item cannot be read right now but may be readable later. */
const TEMPORARY = new Set([
  'ENOENT',
  'ENOTDIR',
  'EBUSY',
  'EAGAIN',
  'EIO',
  'ETIMEDOUT',
  'ENXIO',
  'ENODEV',
  'ESTALE',
  'EHOSTDOWN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ECONNRESET',
  'EMFILE',
  'ENFILE',
]);

/**
 * Maps a file system error to a skip reason. A missing file counts as
 * temporary: the scan found it a moment ago, so a disconnected drive is the
 * likely cause, and a real deletion is caught by the next scan.
 */
export function skipReasonOf(error: unknown): SkipReason {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'EACCES' || code === 'EPERM') return 'access-denied';
  if (typeof code === 'string' && TEMPORARY.has(code)) return 'temporarily-unavailable';
  return 'unreadable';
}
