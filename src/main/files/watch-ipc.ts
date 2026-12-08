import type { FolderChange } from '../../shared/files';
import { IPC } from '../../shared/ipc-channels';
import { ipcInput } from '../../shared/ipc-schemas';
import { fail } from './errors';
import { FolderWatcher, type FolderWatcherOptions } from './folder-watcher';

/** The parts of the window's `webContents` used here: where events go, and when it closes. */
export interface SenderLike {
  id: number;
  send(channel: string, payload: FolderChange): void;
  isDestroyed(): boolean;
  once(event: 'destroyed', listener: () => void): unknown;
}

/** The parts of `ipcMain` used here, so the handler can be tested without Electron. */
export interface WatchIpcMainLike {
  handle(
    channel: string,
    listener: (event: { sender: SenderLike }, ...args: unknown[]) => unknown,
  ): void;
}

/**
 * Handles `files.watchFolder`. Each window gets its own watcher, and its
 * `files:folderChanged` events go only to that window. The watch ends when
 * the window asks for another folder or closes.
 */
export function registerWatchIpc(
  ipcMain: WatchIpcMainLike,
  options: FolderWatcherOptions = {},
): void {
  const watchers = new Map<number, FolderWatcher>();

  const watcherFor = (sender: SenderLike): FolderWatcher => {
    const existing = watchers.get(sender.id);
    if (existing) return existing;
    const watcher = new FolderWatcher((change) => {
      if (!sender.isDestroyed()) sender.send(IPC.files.folderChanged, change);
    }, options);
    watchers.set(sender.id, watcher);
    sender.once('destroyed', () => {
      watcher.stop();
      watchers.delete(sender.id);
    });
    return watcher;
  };

  ipcMain.handle(IPC.files.watchFolder, async (event, path) => {
    const parsed = ipcInput.path.safeParse(path);
    if (!parsed.success) return fail('invalid-input', parsed.error.message);
    try {
      return await watcherFor(event.sender).watch(parsed.data);
    } catch (error) {
      return fail('internal', error instanceof Error ? error.message : String(error));
    }
  });
}
