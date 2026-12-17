import { readFileSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TextFiles } from '../../../src/main/text/text-files';
import { registerTextHandlers, registerTextIpc } from '../../../src/main/text/text-ipc';
import type { TextFile } from '../../../src/shared/files';
import { IPC } from '../../../src/shared/ipc-channels';
import type { Result } from '../../../src/shared/result';
import { TempTree, errorOf, value } from '../file-ops/helpers';

type Handler = (event: unknown, ...args: unknown[]) => unknown;

const electron = vi.hoisted(() => ({ handlers: new Map<string, Handler>() }));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, listener: Handler) => {
      electron.handlers.set(channel, listener);
    },
  },
}));

let tree: TempTree;
let handlers: Map<string, Handler>;

function invoke<T>(channel: string, ...args: unknown[]): Promise<Result<T>> {
  const handler = handlers.get(channel);
  if (!handler) throw new Error(`No handler for ${channel}`);
  return Promise.resolve(handler({}, ...args) as Result<T>);
}

beforeEach(() => {
  tree = new TempTree();
  handlers = new Map();
  registerTextHandlers(
    { handle: (channel, listener) => handlers.set(channel, listener) },
    new TextFiles({ platform: process.platform }),
  );
});

afterEach(() => {
  tree.remove();
});

describe('registerTextHandlers', () => {
  it('handles files:readText and files:writeText only', () => {
    expect([...handlers.keys()].sort()).toEqual([IPC.files.readText, IPC.files.writeText].sort());
  });

  it('reads and saves through the channels', async () => {
    const path = tree.file('memo.md', 'old');
    const file = value(await invoke<TextFile>(IPC.files.readText, path));
    value(await invoke(IPC.files.writeText, { ...file, text: 'new' }));
    expect(readFileSync(path, 'utf8')).toBe('new');
  });

  it('returns not-text through the channel for a file that is not text', async () => {
    const path = tree.path('image.txt');
    writeFileSync(path, Uint8Array.from([0x41, 0xc3, 0x28, 0xff]));
    expect(errorOf(await invoke(IPC.files.readText, path))).toMatchObject({
      code: 'not-text',
      path,
    });
  });

  it('returns invalid-input for input that fails validation, before touching the disk', async () => {
    const path = tree.file('memo.md', 'old');
    const bad: unknown[][] = [
      [IPC.files.readText, ''],
      [IPC.files.readText, 42],
      [IPC.files.writeText, { path, text: 'new' }],
      [IPC.files.writeText, { path, text: 'new', modifiedAt: 'yesterday' }],
      [IPC.files.writeText, { path, text: 7, modifiedAt: new Date().toISOString() }],
      [IPC.files.writeText, path],
    ];
    for (const [channel, input] of bad) {
      expect(errorOf(await invoke(channel as string, input)).code).toBe('invalid-input');
    }
    expect(readFileSync(path, 'utf8')).toBe('old');
  });
});

describe('registerTextIpc', () => {
  it("registers the handlers on Electron's ipcMain", () => {
    electron.handlers.clear();
    registerTextIpc();
    expect([...electron.handlers.keys()].sort()).toEqual(
      [IPC.files.readText, IPC.files.writeText].sort(),
    );
  });
});
