import { ipcMain, shell } from 'electron';
import type { z } from 'zod';
import { IPC } from '../shared/ipc-channels';
import { ipcInput } from '../shared/ipc-schemas';
import type { Result } from '../shared/result';
import { FileOps } from './file-ops/file-ops';
import { requestScopeUpdate } from './scope-updates';

/** The parts of `ipcMain` used here, so the handlers can be tested without Electron. */
export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

function invalidInput(error: z.ZodError): Result<never> {
  return { ok: false, error: { code: 'invalid-input', message: error.message } };
}

/**
 * The failed Result for `[path, name]` input. A name that is empty, too long,
 * or has a path separator is `invalid-name`, which the renderer shows under the
 * name field. A missing or non-string argument is a programming error and stays
 * `invalid-input`.
 */
function invalidPathAndName(error: z.ZodError): Result<never> {
  const nameOnly = error.issues.every(
    (issue) => issue.path[0] === 1 && issue.code !== 'invalid_type',
  );
  if (!nameOnly) return invalidInput(error);
  return { ok: false, error: { code: 'invalid-name', message: error.message } };
}

/**
 * The failed Result for an unexpected throw, such as an item that vanished
 * between the operation and reading its entry back.
 */
function internal(error: unknown): Result<never> {
  const message = error instanceof Error ? error.message : String(error);
  return { ok: false, error: { code: 'internal', message } };
}

async function guarded<T>(run: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await run();
  } catch (error) {
    return internal(error);
  }
}

/**
 * Handles the file operation calls of `window.aiFinder.files`: copy, move,
 * rename, createFolder, trash, and openWithDefaultApp. Each input is checked
 * with `ipcInput` before the file system is touched.
 */
export function registerFileOpsHandlers(ipc: IpcMainLike, ops: FileOps): void {
  ipc.handle(IPC.files.copy, (_event, request) => {
    const parsed = ipcInput.transfer.safeParse(request);
    if (!parsed.success) return invalidInput(parsed.error);
    return guarded(() => ops.copy(parsed.data));
  });

  ipc.handle(IPC.files.move, (_event, request) => {
    const parsed = ipcInput.transfer.safeParse(request);
    if (!parsed.success) return invalidInput(parsed.error);
    return guarded(() => ops.move(parsed.data));
  });

  ipc.handle(IPC.files.rename, (_event, path, newName) => {
    const parsed = ipcInput.rename.safeParse([path, newName]);
    if (!parsed.success) return invalidPathAndName(parsed.error);
    return guarded(() => ops.rename(...parsed.data));
  });

  ipc.handle(IPC.files.createFolder, (_event, parentPath, name) => {
    const parsed = ipcInput.createFolder.safeParse([parentPath, name]);
    if (!parsed.success) return invalidPathAndName(parsed.error);
    return guarded(() => ops.createFolder(...parsed.data));
  });

  ipc.handle(IPC.files.trash, (_event, paths) => {
    const parsed = ipcInput.paths.safeParse(paths);
    if (!parsed.success) return invalidInput(parsed.error);
    return guarded(() => ops.trash(parsed.data));
  });

  ipc.handle(IPC.files.openWithDefaultApp, (_event, path) => {
    const parsed = ipcInput.path.safeParse(path);
    if (!parsed.success) return invalidInput(parsed.error);
    return guarded(() => ops.openWithDefaultApp(parsed.data));
  });
}

/**
 * Registers the file operation handlers on Electron's `ipcMain`. Trash goes to
 * the OS trash on both macOS and Windows (`shell.trashItem`), never a
 * permanent delete. What the operations change on disk is passed to the search
 * scope, so moved, renamed, and trashed items are followed (AIF-34).
 */
export function registerFileOpsIpc(): FileOps {
  const ops = new FileOps({
    platform: process.platform,
    trashItem: (path) => shell.trashItem(path),
    openPath: (path) => shell.openPath(path),
  });
  ops.onChange(requestScopeUpdate);
  registerFileOpsHandlers(ipcMain, ops);
  return ops;
}
