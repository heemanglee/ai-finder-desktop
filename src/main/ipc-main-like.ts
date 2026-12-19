/**
 * The part of Electron `ipcMain` the handlers use, so they can be tested
 * without Electron. Handlers that read `event.sender` (assistant, folder
 * summary, folder watch) keep their own types.
 */
export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}
