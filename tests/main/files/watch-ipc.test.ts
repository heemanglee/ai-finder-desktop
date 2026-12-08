import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WatchFolderFn } from '../../../src/main/files/folder-watcher';
import {
  registerWatchIpc,
  type SenderLike,
  type WatchIpcMainLike,
} from '../../../src/main/files/watch-ipc';
import type { FolderChange } from '../../../src/shared/files';
import { IPC } from '../../../src/shared/ipc-channels';
import { removeFolder, tempFolder } from './helpers';

type Handler = (event: { sender: SenderLike }, ...args: unknown[]) => unknown;

function fakeSender(id: number) {
  const sent: { channel: string; payload: FolderChange }[] = [];
  let destroyed: (() => void) | undefined;
  let isDestroyed = false;
  const sender: SenderLike = {
    id,
    send(channel, payload) {
      sent.push({ channel, payload });
    },
    isDestroyed: () => isDestroyed,
    once(_event, listener) {
      destroyed = listener;
    },
  };
  const close = () => {
    isDestroyed = true;
    destroyed?.();
  };
  return { sender, sent, close };
}

describe('registerWatchIpc', () => {
  let root: string;
  let handler: Handler;
  let started: { path: string; change: (name: string | null) => void; closed: boolean }[];

  beforeEach(async () => {
    root = await tempFolder();
    await mkdir(join(root, 'a'));
    await mkdir(join(root, 'b'));
    started = [];
    const watch: WatchFolderFn = (path, change) => {
      const record = { path, change, closed: false };
      started.push(record);
      return {
        close() {
          record.closed = true;
        },
      };
    };
    const ipcMain: WatchIpcMainLike = {
      handle(channel, listener) {
        if (channel === IPC.files.watchFolder) handler = listener;
      },
    };
    registerWatchIpc(ipcMain, { watch, batchMs: 0 });
  });

  afterEach(async () => {
    await removeFolder(root);
  });

  const until = async (done: () => boolean) => {
    for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 5));
    expect(done()).toBe(true);
  };

  it('sends a change only to the window that watches the folder', async () => {
    const one = fakeSender(1);
    const two = fakeSender(2);

    await expect(handler({ sender: one.sender }, join(root, 'a'))).resolves.toEqual({
      ok: true,
      value: null,
    });
    await handler({ sender: two.sender }, join(root, 'b'));
    started[0]?.change('new.txt');

    await until(() => one.sent.length === 1);
    expect(one.sent).toEqual([
      { channel: 'files:folderChanged', payload: { path: join(root, 'a') } },
    ]);
    expect(two.sent).toEqual([]);
  });

  it('keeps one watch per window and replaces it with the next folder', async () => {
    const one = fakeSender(1);

    await handler({ sender: one.sender }, join(root, 'a'));
    await handler({ sender: one.sender }, join(root, 'b'));

    expect(started.map((record) => [record.path, record.closed])).toEqual([
      [join(root, 'a'), true],
      [join(root, 'b'), false],
    ]);
  });

  it('ends the watch when the window closes', async () => {
    const one = fakeSender(1);
    await handler({ sender: one.sender }, join(root, 'a'));

    one.close();
    started[0]?.change('late.txt');
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(started[0]?.closed).toBe(true);
    expect(one.sent).toEqual([]);
  });

  it('rejects input that is not a path with invalid-input', async () => {
    const one = fakeSender(1);

    await expect(handler({ sender: one.sender }, 42)).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    await expect(handler({ sender: one.sender }, '')).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    expect(started).toEqual([]);
  });

  it('answers not-found for a folder that does not exist', async () => {
    const one = fakeSender(1);

    await expect(handler({ sender: one.sender }, join(root, 'missing'))).resolves.toMatchObject({
      ok: false,
      error: { code: 'not-found' },
    });
  });
});
