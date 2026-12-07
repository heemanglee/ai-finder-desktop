import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type IpcMainLike, registerBrowseIpc } from '../../../src/main/files/browse-ipc';
import type { OsLocations } from '../../../src/main/files/places';
import { IPC } from '../../../src/shared/ipc-channels';
import { allowListing, denyListing, removeFolder, tempFolder } from './helpers';

type Handler = (event: unknown, ...args: unknown[]) => unknown;

function fakeIpcMain() {
  const handlers = new Map<string, Handler>();
  const ipcMain: IpcMainLike = {
    handle(channel, listener) {
      handlers.set(channel, listener);
    },
  };
  const invoke = (channel: string, ...args: unknown[]) => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`No handler for ${channel}`);
    return Promise.resolve(handler({}, ...args));
  };
  return { ipcMain, handlers, invoke };
}

describe('registerBrowseIpc', () => {
  let root: string;
  let ipc: ReturnType<typeof fakeIpcMain>;

  beforeEach(async () => {
    root = await tempFolder();
    ipc = fakeIpcMain();
    const os: OsLocations = { platform: 'win32', getPath: (name) => join(root, name) };
    registerBrowseIpc(ipc.ipcMain, os);
  });

  afterEach(async () => {
    await removeFolder(root);
  });

  it('handles the three browsing channels and no file operations', () => {
    expect([...ipc.handlers.keys()].sort()).toEqual(
      [IPC.files.listFolder, IPC.files.sidebarPlaces, IPC.files.startFolder].sort(),
    );
  });

  it('answers files:startFolder with the home folder', async () => {
    await expect(ipc.invoke(IPC.files.startFolder)).resolves.toEqual({
      ok: true,
      value: join(root, 'home'),
    });
  });

  it('answers files:sidebarPlaces with the places whose folders exist', async () => {
    await mkdir(join(root, 'home'));
    await mkdir(join(root, 'documents'));

    await expect(ipc.invoke(IPC.files.sidebarPlaces)).resolves.toMatchObject({
      ok: true,
      value: [{ role: 'documents' }, { role: 'home' }],
    });
  });

  it('answers files:listFolder with the folder items', async () => {
    await writeFile(join(root, 'a.txt'), 'a');

    await expect(ipc.invoke(IPC.files.listFolder, root)).resolves.toMatchObject({
      ok: true,
      value: { folder: { path: root }, entries: [{ name: 'a.txt', kind: 'file', size: 1 }] },
    });
  });

  it.each([[undefined], [''], [42], [['/a']]])(
    'rejects %j on files:listFolder as invalid-input',
    async (input) => {
      await expect(ipc.invoke(IPC.files.listFolder, input)).resolves.toMatchObject({
        ok: false,
        error: { code: 'invalid-input' },
      });
    },
  );

  it('answers a denied folder with access-denied instead of throwing', async (context) => {
    const denied = join(root, 'denied');
    await mkdir(denied);
    if (!(await denyListing(denied))) {
      await allowListing(denied);
      context.skip('This process can still list a denied folder.');
    }
    try {
      await expect(ipc.invoke(IPC.files.listFolder, denied)).resolves.toMatchObject({
        ok: false,
        error: { code: 'access-denied', path: denied },
      });
    } finally {
      await allowListing(denied);
    }
  });

  it('fails files:startFolder with internal when the OS gives no home folder', async () => {
    const throwing = fakeIpcMain();
    registerBrowseIpc(throwing.ipcMain, {
      platform: 'darwin',
      getPath: () => {
        throw new Error('boom');
      },
    });

    await expect(throwing.invoke(IPC.files.startFolder)).resolves.toMatchObject({
      ok: false,
      error: { code: 'internal' },
    });
    // Places whose location the OS does not give are left out, not failed.
    await expect(throwing.invoke(IPC.files.sidebarPlaces)).resolves.toEqual({
      ok: true,
      value: [],
    });
  });
});
