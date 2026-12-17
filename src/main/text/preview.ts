import { open, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute } from 'node:path';
import type { FilePreview } from '../../shared/files';
import type { Result } from '../../shared/result';
import { fail, failFromError, ok } from '../file-ops/errors';
import { decodeText } from './encoding';
import { PREVIEW_SIGNATURE_BYTES, PREVIEW_TEXT_BYTES, PREVIEW_THUMBNAIL_MAX_EDGE } from './limits';
import { hasThumbnailSignature } from './signature';

/**
 * Extensions shown as the start of their text: the files the editor opens.
 * Keep it the same as `isEditable` in `src/renderer/format.ts`.
 */
const TEXT_EXTENSIONS = new Set(['md', 'html', 'css', 'js', 'txt']);

/** Extensions both OSes make a thumbnail of without other programs. A PDF shows its first page. */
const THUMBNAIL_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'heic',
  'tif',
  'tiff',
  'pdf',
]);

interface Size {
  width: number;
  height: number;
}

/** The part of Electron's `NativeImage` a preview uses. */
export interface ThumbnailImage {
  isEmpty(): boolean;
  getSize(): Size;
  resize(options: { width: number; height: number; quality: 'best' }): ThumbnailImage;
  toPNG(): Uint8Array;
}

/** Electron's `nativeImage.createThumbnailFromPath`. */
export type MakeThumbnail = (path: string, size: Size) => Promise<ThumbnailImage>;

const NONE: FilePreview = { kind: 'none' };

/**
 * The size of an image shrunk to fit a square of `maxEdge`, keeping its
 * proportions. An image that already fits keeps its size, and no edge becomes
 * smaller than one pixel.
 */
export function fitWithin(size: Size, maxEdge: number): Size {
  const longest = Math.max(size.width, size.height);
  if (longest <= maxEdge) return size;
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.min(maxEdge, Math.round(size.width * scale))),
    height: Math.max(1, Math.min(maxEdge, Math.round(size.height * scale))),
  };
}

/** Reads at most `limit` bytes from the start of the file. */
async function readStart(
  path: string,
  limit: number,
): Promise<{ bytes: Uint8Array; cut: boolean }> {
  const handle = await open(path, 'r');
  try {
    const { size } = await handle.stat();
    const buffer = Buffer.alloc(limit);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    return { bytes: buffer.subarray(0, length), cut: size > length };
  } finally {
    await handle.close();
  }
}

/**
 * Preview data for quick look, the preview column, and the gallery
 * (`files.preview`, preview API contract "미리보기 데이터 `files.preview`").
 * Resolves to a Result with the error codes of the other file APIs and does
 * not throw for a file system error.
 *
 * - Text files (`TEXT_EXTENSIONS`): the first `PREVIEW_TEXT_BYTES`, decoded in
 *   the order `files.readText` uses. A character cut off at the end is
 *   dropped. Bytes in none of the encodings give `none`.
 * - Images and PDFs (`THUMBNAIL_EXTENSIONS`): the OS thumbnail as a PNG data
 *   URL, longest edge at most `PREVIEW_THUMBNAIL_MAX_EDGE`. The first
 *   `PREVIEW_SIGNATURE_BYTES` are checked first, and a file whose bytes are not
 *   the kind its extension names (damaged, or a JPEG named `.png`) gives
 *   `none` without asking the OS. When the OS makes none (a missing HEIC
 *   extension on Windows), `none`.
 * - Other files, Office documents included, are not opened: `none`.
 */
export class PreviewFiles {
  constructor(private readonly makeThumbnail: MakeThumbnail) {}

  async preview(path: string): Promise<Result<FilePreview>> {
    if (!isAbsolute(path)) return fail('invalid-input', `${path} is not an absolute path.`, path);
    try {
      const real = await realpath(path);
      if ((await stat(real)).isDirectory()) {
        return fail('invalid-input', `${path} is a folder, not a file.`, path);
      }
      // The extension of the name the user sees, as the renderer picks the window by it.
      const extension = extname(path).slice(1).toLowerCase();
      if (TEXT_EXTENSIONS.has(extension)) return ok(await this.text(real));
      if (THUMBNAIL_EXTENSIONS.has(extension)) {
        // Reading the start also reports a locked file, which the OS would give no reason for.
        const { bytes } = await readStart(real, PREVIEW_SIGNATURE_BYTES);
        return ok(hasThumbnailSignature(extension, bytes) ? await this.thumbnail(real) : NONE);
      }
      return ok(NONE);
    } catch (error) {
      return failFromError(error, path);
    }
  }

  private async text(path: string): Promise<FilePreview> {
    const { bytes, cut } = await readStart(path, PREVIEW_TEXT_BYTES);
    const decoded = decodeText(bytes, { cut });
    return decoded ? { kind: 'text', text: decoded.text } : NONE;
  }

  private async thumbnail(path: string): Promise<FilePreview> {
    const maxEdge = PREVIEW_THUMBNAIL_MAX_EDGE;
    let image: ThumbnailImage;
    try {
      image = await this.makeThumbnail(path, { width: maxEdge, height: maxEdge });
    } catch {
      return NONE;
    }
    if (image.isEmpty()) return NONE;
    // Windows sizes the thumbnail by its width only, so a tall image can come back taller.
    const size = image.getSize();
    const fitted = fitWithin(size, maxEdge);
    if (fitted.width !== size.width || fitted.height !== size.height) {
      image = image.resize({ ...fitted, quality: 'best' });
    }
    const png = image.toPNG();
    if (png.length === 0) return NONE;
    return {
      kind: 'image',
      dataUrl: `data:image/png;base64,${Buffer.from(png).toString('base64')}`,
    };
  }
}
