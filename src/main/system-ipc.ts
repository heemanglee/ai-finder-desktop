import { IPC } from '../shared/ipc-channels';
import type { Result } from '../shared/result';

/** The parts of `ipcMain` used here, so the handler can be tested without Electron. */
interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

/**
 * The Full Disk Access page of System Settings. On macOS 27.3 (2026-12-19,
 * AIF-37) opening this address started System Settings without an error; which
 * page it showed was not checked by a script.
 */
export const FULL_DISK_ACCESS_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles';

/**
 * Handles `system.openAccessSettings`. On macOS it opens the Full Disk Access
 * page with `openExternal` (Electron `shell.openExternal`), and fails with
 * `internal` when that fails. Windows has no such page, so it is
 * `invalid-input` there.
 */
export function registerSystemIpc(
  ipcMain: IpcMainLike,
  platform: NodeJS.Platform,
  openExternal: (url: string) => Promise<void>,
): void {
  ipcMain.handle(IPC.system.openAccessSettings, async (): Promise<Result<null>> => {
    if (platform === 'win32')
      return {
        ok: false,
        error: { code: 'invalid-input', message: 'Windows has no Full Disk Access settings.' },
      };
    try {
      await openExternal(FULL_DISK_ACCESS_URL);
      return { ok: true, value: null };
    } catch (error) {
      return {
        ok: false,
        error: {
          code: 'internal',
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
  });
}
