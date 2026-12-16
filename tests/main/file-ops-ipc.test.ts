import { existsSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileOps } from '../../src/main/file-ops/file-ops';
import {
  type IpcMainLike,
  registerFileOpsHandlers,
  registerFileOpsIpc,
} from '../../src/main/file-ops-ipc';
import { setScopeUpdateHandler } from '../../src/main/scope-updates';
import type { FileChange } from '../../src/workers/indexing/protocol';
import { IPC } from '../../src/shared/ipc-channels';
import type { Result } from '../../src/shared/result';
import { TempTree } from './file-ops/helpers';

const electron = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  trashItem: vi.fn<(path: string) => Promise<void>>(() => Promise.resolve()),
  openPath: vi.fn<(path: string) => Promise<string>>(() => Promise.resolve('')),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
      electron.handlers.set(channel, listener);
    },
  },
  shell: { trashItem: electron.trashItem, openPath: electron.openPath },
}));

let tree: TempTree;

beforeEach(() => {
  tree = new TempTree();
  electron.handlers.clear();
  electron.trashItem.mockClear();
  electron.openPath.mockClear();
});

afterEach(() => {
  tree.remove();
});

function fakeIpc() {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const ipc: IpcMainLike = {
    handle: (channel, listener) => {
      handlers.set(channel, listener);
    },
  };
  const invoke = async (channel: string, ...args: unknown[]) => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`No handler for ${channel}`);
    return (await handler({}, ...args)) as Result<unknown>;
  };
  return { ipc, invoke, handlers };
}

function register() {
  const { ipc, invoke, handlers } = fakeIpc();
  const ops = new FileOps({
    platform: process.platform,
    trashItem: () => Promise.resolve(),
    openPath: () => Promise.resolve(''),
  });
  registerFileOpsHandlers(ipc, ops);
  return { invoke, handlers };
}

function codeOf(result: Result<unknown>): string | undefined {
  return result.ok ? undefined : result.error.code;
}

describe('file operation IPC handlers', () => {
  it('registers every file operation channel', () => {
    const { handlers } = register();

    expect([...handlers.keys()].sort()).toEqual(
      [
        IPC.files.copy,
        IPC.files.move,
        IPC.files.rename,
        IPC.files.createFolder,
        IPC.files.trash,
        IPC.files.openWithDefaultApp,
      ].sort(),
    );
  });

  it('rejects malformed input as invalid-input before touching the disk', async () => {
    const { invoke } = register();

    expect(codeOf(await invoke(IPC.files.copy, { sources: [], destinationFolder: '/' }))).toBe(
      'invalid-input',
    );
    expect(codeOf(await invoke(IPC.files.move, null))).toBe('invalid-input');
    expect(codeOf(await invoke(IPC.files.rename, '', 'name'))).toBe('invalid-input');
    expect(codeOf(await invoke(IPC.files.rename, tree.root, 42))).toBe('invalid-input');
    expect(codeOf(await invoke(IPC.files.createFolder, tree.root))).toBe('invalid-input');
    expect(codeOf(await invoke(IPC.files.trash, []))).toBe('invalid-input');
    expect(codeOf(await invoke(IPC.files.openWithDefaultApp, 7))).toBe('invalid-input');
  });

  it('answers invalid-name for a bad name, which the renderer shows under the name field', async () => {
    const { invoke } = register();
    const file = tree.file('a.txt');

    expect(codeOf(await invoke(IPC.files.rename, file, '   '))).toBe('invalid-name');
    expect(codeOf(await invoke(IPC.files.rename, file, 'a/b'))).toBe('invalid-name');
    expect(codeOf(await invoke(IPC.files.createFolder, tree.root, '..'))).toBe('invalid-name');
    expect(codeOf(await invoke(IPC.files.createFolder, tree.root, 'x'.repeat(256)))).toBe(
      'invalid-name',
    );
    expect(existsSync(file)).toBe(true);
  });

  it('trims the name before creating the folder', async () => {
    const { invoke } = register();

    const result = await invoke(IPC.files.createFolder, tree.root, '  새 폴더  ');

    expect(result.ok).toBe(true);
    expect(existsSync(tree.path('새 폴더'))).toBe(true);
  });

  it('rejects relative paths with invalid-input and does nothing (AIF-34)', async () => {
    const { ipc, invoke } = fakeIpc();
    const trashItem = vi.fn(() => Promise.resolve());
    const openPath = vi.fn(() => Promise.resolve(''));
    const ops = new FileOps({ platform: process.platform, trashItem, openPath });
    const calls = (
      ['copy', 'move', 'rename', 'createFolder', 'trash', 'openWithDefaultApp'] as const
    ).map((method) => vi.spyOn(ops, method));
    registerFileOpsHandlers(ipc, ops);
    const file = tree.file('a.txt');
    // `C:a` and `\a` depend on the current drive on Windows; `..` and `a.txt` on the working folder.
    const relatives =
      process.platform === 'win32'
        ? ['a.txt', '..', 'C:a.txt', '\\a.txt']
        : ['a.txt', '..', './a.txt'];

    for (const relative of relatives) {
      for (const [channel, ...args] of [
        [IPC.files.copy, { sources: [file, relative], destinationFolder: tree.root }],
        [IPC.files.copy, { sources: [file], destinationFolder: relative }],
        [IPC.files.move, { sources: [relative], destinationFolder: tree.root }],
        [IPC.files.rename, relative, 'b.txt'],
        [IPC.files.createFolder, relative, '새 폴더'],
        [IPC.files.trash, [file, relative]],
        [IPC.files.openWithDefaultApp, relative],
      ] as const)
        expect(codeOf(await invoke(channel, ...args)), `${channel} ${relative}`).toBe(
          'invalid-input',
        );
    }

    for (const call of calls) expect(call).not.toHaveBeenCalled();
    expect(trashItem).not.toHaveBeenCalled();
    expect(openPath).not.toHaveBeenCalled();
    expect(existsSync(file)).toBe(true);
  });

  it('returns internal instead of rejecting when the operation throws', async () => {
    const { ipc, invoke } = fakeIpc();
    const ops = new FileOps({
      platform: process.platform,
      trashItem: () => Promise.resolve(),
      openPath: () => Promise.reject(new Error('boom')),
    });
    registerFileOpsHandlers(ipc, ops);

    const result = await invoke(IPC.files.openWithDefaultApp, tree.file('a.txt'));

    expect(result).toEqual({ ok: false, error: { code: 'internal', message: 'boom' } });
  });
});

describe('registerFileOpsIpc', () => {
  it('asks the search scope to follow what the operations change (AIF-34)', async () => {
    const changes: FileChange[] = [];
    setScopeUpdateHandler((change) => changes.push(change));
    try {
      registerFileOpsIpc();
      const file = tree.file('a.txt');
      const renamed = tree.path('b.txt');

      await electron.handlers.get(IPC.files.rename)?.({}, file, 'b.txt');
      await electron.handlers.get(IPC.files.trash)?.({}, [renamed]);

      expect(changes).toEqual([
        { type: 'moved', moves: [{ fromPath: file, toPath: renamed }] },
        { type: 'trashed', paths: [renamed] },
      ]);
    } finally {
      setScopeUpdateHandler(undefined);
    }
  });

  it('sends trash to the OS trash with shell.trashItem and never deletes the file itself', async () => {
    registerFileOpsIpc();
    const file = tree.file('report.txt');
    const handler = electron.handlers.get(IPC.files.trash);

    const result = await handler?.({}, [file]);

    expect(result).toEqual({ ok: true, value: null });
    expect(electron.trashItem).toHaveBeenCalledWith(file);
    // The stand-in shell.trashItem does nothing, so the file is still there:
    // the operation itself removed nothing.
    expect(existsSync(file)).toBe(true);
  });

  it('opens with the default app through shell.openPath', async () => {
    registerFileOpsIpc();
    const file = tree.file('report.pdf');

    const result = await electron.handlers.get(IPC.files.openWithDefaultApp)?.({}, file);

    expect(result).toEqual({ ok: true, value: null });
    expect(electron.openPath).toHaveBeenCalledWith(file);
  });
});
