import { ipcMain, nativeImage } from 'electron';
import { IPC } from '../../shared/ipc-channels';
import { ipcInput } from '../../shared/ipc-schemas';
import { fail } from '../file-ops/errors';
import type { IpcMainLike } from '../files/browse-ipc';
import { PreviewFiles } from './preview';

/**
 * Handles `window.aiFinder.files.preview`. The path is checked with
 * `ipcInput.path` before the file system is touched, and an unexpected
 * exception becomes `internal`, since an exception across IPC keeps only its
 * message.
 */
export function registerPreviewHandlers(ipc: IpcMainLike, previews: PreviewFiles): void {
  ipc.handle(IPC.files.preview, async (_event, path) => {
    const parsed = ipcInput.path.safeParse(path);
    if (!parsed.success) return fail('invalid-input', parsed.error.message);
    try {
      return await previews.preview(parsed.data);
    } catch (error) {
      return fail('internal', error instanceof Error ? error.message : String(error));
    }
  });
}

/**
 * The OS thumbnail as an image whose size is in pixels. On a Retina display
 * macOS returns a 512-point thumbnail as 1,024 pixels: `getSize` reports
 * points while `toPNG` writes every pixel. Reading the PNG back gives an image
 * of one pixel per point, so the 512 px limit applies to the pixels sent.
 */
async function pixelThumbnail(path: string, size: { width: number; height: number }) {
  const thumbnail = await nativeImage.createThumbnailFromPath(path, size);
  return nativeImage.createFromBuffer(thumbnail.toPNG());
}

/** Registers the preview handler on Electron's `ipcMain`, with thumbnails from the OS. */
export function registerPreviewIpc(): void {
  registerPreviewHandlers(ipcMain, new PreviewFiles(pixelThumbnail));
}
