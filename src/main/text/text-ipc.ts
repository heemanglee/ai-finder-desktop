import { ipcMain } from 'electron';
import { IPC } from '../../shared/ipc-channels';
import { ipcInput } from '../../shared/ipc-schemas';
import type { Result } from '../../shared/result';
import { fail } from '../file-ops/errors';
import type { IpcMainLike } from '../files/browse-ipc';
import { TextFiles } from './text-files';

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
 * Registers the editor handlers on Electron's `ipcMain`. Returns the service,
 * whose `onSaved` the search scope will follow (M3) to reflect a save in the
 * index.
 */
export function registerTextIpc(): TextFiles {
  const texts = new TextFiles({ platform: process.platform });
  registerTextHandlers(ipcMain, texts);
  return texts;
}
