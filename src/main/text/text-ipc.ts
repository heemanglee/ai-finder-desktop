import { ipcMain } from 'electron';
import { IPC } from '../../shared/ipc-channels';
import { ipcInput } from '../../shared/ipc-schemas';
import type { Result } from '../../shared/result';
import { fail } from '../file-ops/errors';
import type { FileChange, FileIdChange } from '../../workers/indexing/protocol';
import type { IpcMainLike } from '../files/browse-ipc';
import { requestScopeUpdate } from '../scope-updates';
import { type TextSaved, TextFiles } from './text-files';

/** Turns an unexpected exception into an `internal` Result, since an exception across IPC keeps only its message. */
async function guarded<T>(run: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await run();
  } catch (error) {
    return fail('internal', error instanceof Error ? error.message : String(error));
  }
}

/**
 * Handles the editor calls of `window.aiFinder.files`: `readText` and
 * `writeText`. Each input is checked with `ipcInput` before the file system is
 * touched.
 */
export function registerTextHandlers(ipc: IpcMainLike, texts: TextFiles): void {
  ipc.handle(IPC.files.readText, (_event, path) => {
    const parsed = ipcInput.path.safeParse(path);
    if (!parsed.success) return fail('invalid-input', parsed.error.message);
    return guarded(() => texts.readText(parsed.data));
  });

  ipc.handle(IPC.files.writeText, (_event, file) => {
    const parsed = ipcInput.textFile.safeParse(file);
    if (!parsed.success) return fail('invalid-input', parsed.error.message);
    return guarded(() => texts.writeText(parsed.data));
  });
}

/**
 * The search scope update for a save: the saved path, with the FileIds the
 * save replaced. A symbolic link keeps its id, and the file it points to gets
 * a new one, so only ids that changed are sent.
 */
export function savedChange(saved: TextSaved): FileChange {
  const idChanges: FileIdChange[] = [];
  for (const change of [
    { previousId: saved.previousId, fileId: saved.entry.id },
    ...(saved.target ? [{ previousId: saved.target.previousId, fileId: saved.target.id }] : []),
  ])
    if (change.previousId !== change.fileId) idChanges.push(change);
  return { type: 'changed', paths: [saved.entry.path], idChanges };
}

/**
 * Registers the editor handlers on Electron's `ipcMain`. Every save is passed
 * to the search scope (AIF-57): the worker records the FileId change at once,
 * and queues a job only when the file is in the search scope.
 */
export function registerTextIpc(): TextFiles {
  const texts = new TextFiles({ platform: process.platform });
  texts.onSaved((saved) => {
    requestScopeUpdate(savedChange(saved));
  });
  registerTextHandlers(ipcMain, texts);
  return texts;
}
