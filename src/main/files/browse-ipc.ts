import { IPC } from '../../shared/ipc-channels';
import { ipcInput } from '../../shared/ipc-schemas';
import type { Result } from '../../shared/result';
import { fail } from './errors';
import { listFolder } from './list-folder';
import { type OsLocations, sidebarPlaces, startFolder } from './places';

/** The parts of `ipcMain` used here, so the handlers can be tested without Electron. */
export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

/**
 * Runs a handler and turns an unexpected exception into an `internal` Result,
 * because an exception thrown across IPC keeps only its message.
 */
async function guarded<T>(run: () => Result<T> | Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await run();
  } catch (error) {
    return fail('internal', error instanceof Error ? error.message : String(error));
  }
}

/**
 * Handles the browsing calls of `window.aiFinder.files`: `sidebarPlaces`,
 * `startFolder`, and `listFolder`. File operations (copy, move, rename, and
 * the rest) are registered elsewhere.
 */
export function registerBrowseIpc(ipcMain: IpcMainLike, os: OsLocations): void {
  ipcMain.handle(IPC.files.sidebarPlaces, () => guarded(() => sidebarPlaces(os)));

  ipcMain.handle(IPC.files.startFolder, () => guarded(() => startFolder(os)));

  ipcMain.handle(IPC.files.listFolder, (_event, path) =>
    guarded(() => {
      const parsed = ipcInput.path.safeParse(path);
      if (!parsed.success) return fail('invalid-input', parsed.error.message);
      return listFolder(parsed.data);
    }),
  );
}
