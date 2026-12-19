import { IPC } from '../../shared/ipc-channels';
import type { ModelInstaller, ModelStatuses } from './model-installer';

/** The parts of `ipcMain` used here, so the handlers can be tested without Electron. */
interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

/**
 * Handles `models.status` and `models.install`, and sends every status change
 * to all windows: a download keeps going while the panel is closed, and any
 * window may be showing the install notice. Neither call takes input.
 */
export function registerModelsIpc(
  ipcMain: IpcMainLike,
  installer: ModelInstaller,
  broadcast: (channel: string, payload: ModelStatuses) => void,
): void {
  installer.onStatus((status) => {
    broadcast(IPC.models.statusChanged, status);
  });
  ipcMain.handle(IPC.models.status, () => installer.status());
  ipcMain.handle(IPC.models.install, () => installer.install());
}
