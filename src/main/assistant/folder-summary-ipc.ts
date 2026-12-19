import { IPC } from '../../shared/ipc-channels';
import { ipcInput } from '../../shared/ipc-schemas';
import type { Result } from '../../shared/result';
import { fail } from '../files/errors';
import { type FolderScanOptions, folderSummary } from './folder-summary';

/** The parts of the window's `webContents` used here: which window asked, and when it closes. */
export interface SummarySenderLike {
  id: number;
  once(event: 'destroyed', listener: () => void): unknown;
}

/** The parts of `ipcMain` used here, so the handler can be tested without Electron. */
export interface FolderSummaryIpcMainLike {
  handle(
    channel: string,
    listener: (event: { sender: SummarySenderLike }, ...args: unknown[]) => unknown,
  ): void;
}

/** Makes the sentence. Replaced in tests to control when a scan ends. */
export type FolderSummaryFn = (path: string, options: FolderScanOptions) => Promise<Result<string>>;

/**
 * Handles `assistant.folderSummary` (preload API "폴더 요약"). The path is
 * validated with `ipcInput.path`. Each window has at most one scan: a new
 * request from the same window stops the earlier scan, and the earlier request
 * resolves with `cancelled` right away. A scan also stops when its window closes.
 */
export function registerFolderSummaryIpc(
  ipcMain: FolderSummaryIpcMainLike,
  summarize: FolderSummaryFn = folderSummary,
): void {
  const running = new Map<number, AbortController>();
  const watched = new Set<number>();

  ipcMain.handle(IPC.assistant.folderSummary, async (event, path) => {
    const parsed = ipcInput.path.safeParse(path);
    if (!parsed.success) return fail('invalid-input', parsed.error.message);
    const { sender } = event;
    running.get(sender.id)?.abort();
    const controller = new AbortController();
    running.set(sender.id, controller);
    if (!watched.has(sender.id)) {
      watched.add(sender.id);
      sender.once('destroyed', () => {
        running.get(sender.id)?.abort();
        running.delete(sender.id);
        watched.delete(sender.id);
      });
    }

    const { signal } = controller;
    const replaced = new Promise<Result<string>>((resolve) => {
      signal.addEventListener('abort', () => {
        resolve(fail('cancelled', `The summary of ${parsed.data} was replaced.`, parsed.data));
      });
    });
    try {
      return await Promise.race([
        summarize(parsed.data, { signal }).catch((error: unknown) =>
          fail('internal', error instanceof Error ? error.message : String(error), parsed.data),
        ),
        replaced,
      ]);
    } finally {
      if (running.get(sender.id) === controller) running.delete(sender.id);
    }
  });
}
