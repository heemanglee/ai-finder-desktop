import { realpathSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PreviewFiles } from '../../../src/main/text/preview';
import { registerPreviewHandlers, registerPreviewIpc } from '../../../src/main/text/preview-ipc';
import { IPC } from '../../../src/shared/ipc-channels';
import type { Result } from '../../../src/shared/result';
import { TempTree, errorOf, value } from '../file-ops/helpers';

type Handler = (event: unknown, ...args: unknown[]) => unknown;

const electron = vi.hoisted(() => {
  /** An image of one pixel per point, whose PNG bytes name its size. */
  const pixelImage = (width: number, height: number) => ({
    isEmpty: () => false,
    getSize: () => ({ width, height }),
    resize: (size: { width: number; height: number }) => pixelImage(size.width, size.height),
    toPNG: () => Buffer.from(`${String(width)}x${String(height)}`),
  });
  return {
    handlers: new Map<string, Handler>(),
    thumbnails: [] as { path: string; size: unknown }[],
    readBack: [] as string[],
    pixelImage,
  };
});

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, listener: Handler) => {
      electron.handlers.set(channel, listener);
    },
  },
  nativeImage: {
    // A Retina thumbnail: 512 points, written as 1,024 pixels.
    createThumbnailFromPath: (path: string, size: unknown) => {
      electron.thumbnails.push({ path, size });
      return Promise.resolve({ toPNG: () => Buffer.from('1024 px of a 512 pt thumbnail') });
    },
    createFromBuffer: (png: Buffer) => {
      electron.readBack.push(png.toString());
      return electron.pixelImage(1024, 768);
    },
  },
}));

let tree: TempTree;
let handlers: Map<string, Handler>;
let thumbnails: string[];

function invoke(...args: unknown[]): Promise<Result<unknown>> {
  const handler = handlers.get(IPC.files.preview);
  if (!handler) throw new Error('No handler for files:preview');
  return Promise.resolve(handler({}, ...args) as Result<unknown>);
}

beforeEach(() => {
  tree = new TempTree();
  handlers = new Map();
  thumbnails = [];
  registerPreviewHandlers(
    { handle: (channel, listener) => handlers.set(channel, listener) },
    new PreviewFiles((path) => {
      thumbnails.push(path);
      return Promise.reject(new Error('no thumbnail'));
    }),
  );
});

afterEach(() => {
  tree.remove();
});

describe('registerPreviewHandlers', () => {
  it('handles files:preview only', () => {
    expect([...handlers.keys()]).toEqual([IPC.files.preview]);
  });

  it('returns the preview through the channel', async () => {
    const path = tree.file('memo.md', '# 메모');
    expect(value(await invoke(path))).toEqual({ kind: 'text', text: '# 메모' });
  });

  it('returns invalid-input for input that fails `ipcInput.path`, before touching the disk', async () => {
    for (const bad of ['', 42, null, undefined, 'relative/a.png', ['/a.png']]) {
      expect(errorOf(await invoke(bad)).code, JSON.stringify(bad)).toBe('invalid-input');
    }
    expect(thumbnails).toEqual([]);
  });

  it('turns an unexpected exception into internal', async () => {
    const throwing = new Map<string, Handler>();
    const previews = new PreviewFiles(() => Promise.reject(new Error('unused')));
    vi.spyOn(previews, 'preview').mockRejectedValue(new Error('boom'));
    registerPreviewHandlers(
      { handle: (channel, listener) => throwing.set(channel, listener) },
      previews,
    );

    const result = (await throwing.get(IPC.files.preview)?.(
      {},
      tree.path('a.txt'),
    )) as Result<unknown>;
    expect(errorOf(result)).toEqual({ code: 'internal', message: 'boom' });
  });
});

describe('registerPreviewIpc', () => {
  it('registers on ipcMain and limits the pixels of a Retina thumbnail to 512', async () => {
    registerPreviewIpc();
    // A real PNG signature, as `files.preview` checks it before asking the OS.
    const path = tree.path('사진.png');
    writeFileSync(path, Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    const result = (await electron.handlers.get(IPC.files.preview)?.({}, path)) as Result<unknown>;

    expect(electron.thumbnails).toEqual([
      { path: realpathSync.native(path), size: { width: 512, height: 512 } },
    ]);
    // The thumbnail's PNG is read back, so its size is in pixels before it is shrunk.
    expect(electron.readBack).toEqual(['1024 px of a 512 pt thumbnail']);
    expect(value(result)).toEqual({
      kind: 'image',
      dataUrl: `data:image/png;base64,${Buffer.from('512x384').toString('base64')}`,
    });
  });
});
