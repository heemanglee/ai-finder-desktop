import { copyFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, test } from '@playwright/test';
import type { FilePreview } from '../../src/shared/files';
import type { Result } from '../../src/shared/result';

// `files.preview` in the built app, through the preload API: thumbnails come
// from the OS (`nativeImage.createThumbnailFromPath`), which only works inside
// Electron on macOS and Windows (AIF-59). No model is needed.

const PNG_PREFIX = 'data:image/png;base64,';

let app: ElectronApplication;
let dir: string;

test.beforeAll(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'aif-preview-e2e-')));
  app = await electron.launch({
    args: [join(import.meta.dirname, '../../out/main/index.js')],
    env: { ...process.env, AIF_USER_DATA_DIR: join(dir, 'data') },
  });
});

test.afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Writes an image of one color made by Electron, as PNG or JPEG. */
async function writeImage(name: string, width: number, height: number): Promise<string> {
  const base64 = await app.evaluate(
    ({ nativeImage }, { width, height, jpeg }) => {
      // BGRA pixels of one color.
      const pixels = Buffer.alloc(width * height * 4);
      for (let index = 0; index < pixels.length; index += 4) pixels.set([200, 120, 40, 255], index);
      const image = nativeImage.createFromBitmap(pixels, { width, height });
      return (jpeg ? image.toJPEG(90) : image.toPNG()).toString('base64');
    },
    { width, height, jpeg: /\.jpe?g$/i.test(name) },
  );
  const path = join(dir, name);
  writeFileSync(path, Buffer.from(base64, 'base64'));
  return path;
}

async function preview(path: string): Promise<FilePreview> {
  const page = await app.firstWindow();
  const result: Result<FilePreview> = await page.evaluate(
    (target) => window.aiFinder.files.preview(target),
    path,
  );
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
}

/** The pixel size of a PNG data URL, read back by Electron. */
async function sizeOf(found: FilePreview): Promise<{ width: number; height: number }> {
  if (found.kind !== 'image') throw new Error(`Expected an image, got ${found.kind}`);
  expect(found.dataUrl.startsWith(PNG_PREFIX)).toBe(true);
  // The bytes are a PNG file.
  const bytes = Buffer.from(found.dataUrl.slice(PNG_PREFIX.length), 'base64');
  expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return app.evaluate(
    ({ nativeImage }, dataUrl) => nativeImage.createFromDataURL(dataUrl).getSize(),
    found.dataUrl,
  );
}

test('a large PNG comes back as a PNG data URL with its longest edge at most 512 px', async () => {
  const size = await sizeOf(await preview(await writeImage('넓은 사진.png', 2000, 1000)));
  expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(512);
  expect(size.width / size.height).toBeCloseTo(2, 1);
});

test('a tall JPEG comes back within 512 px, keeping its proportions', async () => {
  const size = await sizeOf(await preview(await writeImage('세로 사진.JPG', 600, 1200)));
  expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(512);
  expect(size.width / size.height).toBeCloseTo(0.5, 1);
});

test('a PDF comes back as a thumbnail of its first page within 512 px', async () => {
  const path = join(dir, '문서.pdf');
  copyFileSync(join(import.meta.dirname, '../fixtures/pdf/arial-first.pdf'), path);
  const size = await sizeOf(await preview(path));
  expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(512);
  expect(size.width).toBeGreaterThan(0);
});

test('a text file comes back as text, and an Office document as none', async () => {
  const text = join(dir, '메모.txt');
  writeFileSync(text, '가'.repeat(5000));
  expect(await preview(text)).toEqual({ kind: 'text', text: '가'.repeat(1365) });

  const docx = join(dir, '보고서.docx');
  writeFileSync(docx, 'not shown');
  expect(await preview(docx)).toEqual({ kind: 'none' });
});

test('a damaged PNG comes back as none, not as the OS document icon', async () => {
  // macOS Quick Look returns a generic "PNG" document icon for this file
  // instead of failing, so main checks the signature first (AIF-59).
  const path = join(dir, '손상된 사진.png');
  writeFileSync(path, 'this is not a picture');
  expect(await preview(path)).toEqual({ kind: 'none' });
});

test('a JPEG named .png comes back as none, not as the OS document icon', async () => {
  // macOS Quick Look reads the file by its extension and returns the generic
  // "PNG" document icon, so main asks the OS only when the signature is the
  // kind the extension names (AIF-59).
  const jpeg = await writeImage('사실은 JPEG.jpg', 300, 200);
  const path = join(dir, '사실은 JPEG.png');
  copyFileSync(jpeg, path);
  expect((await preview(jpeg)).kind).toBe('image');
  expect(await preview(path)).toEqual({ kind: 'none' });
});
