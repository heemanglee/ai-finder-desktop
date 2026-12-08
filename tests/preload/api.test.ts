import { describe, expect, it } from 'vitest';
import { createApi, type IpcRendererLike } from '../../src/preload/api';
import { IPC } from '../../src/shared/ipc-channels';
import type { FolderChange } from '../../src/shared/files';
import type { IndexEvent } from '../../src/shared/search-scope';

type Listener = (event: unknown, payload: unknown) => void;

function fakeIpc() {
  const invoked: { channel: string; args: unknown[] }[] = [];
  const listeners = new Map<string, Set<Listener>>();
  const ipc: IpcRendererLike = {
    invoke(channel, ...args) {
      invoked.push({ channel, args });
      return Promise.resolve({ ok: true, value: channel });
    },
    on(channel, listener) {
      const set = listeners.get(channel) ?? new Set();
      set.add(listener);
      listeners.set(channel, set);
    },
    removeListener(channel, listener) {
      listeners.get(channel)?.delete(listener);
    },
  };
  const emit = (channel: string, payload: unknown) => {
    for (const listener of listeners.get(channel) ?? []) listener({ sender: 'ipc-event' }, payload);
  };
  return { ipc, invoked, listeners, emit };
}

const EVENT_CHANNELS = new Set<string>([
  IPC.files.folderChanged,
  IPC.searchScope.event,
  IPC.assistant.event,
  IPC.models.statusChanged,
]);

describe('createApi', () => {
  it('forwards every call channel to ipcRenderer.invoke with its arguments', async () => {
    const { ipc, invoked } = fakeIpc();
    const api = createApi(ipc, 'darwin') as unknown as Record<
      string,
      Record<string, (...args: unknown[]) => Promise<unknown>>
    >;

    for (const [group, channels] of Object.entries(IPC)) {
      for (const [method, channel] of Object.entries(channels)) {
        if (EVENT_CHANNELS.has(channel)) continue;
        const fn = api[group]?.[method];
        expect(fn, `${group}.${method}`).toBeTypeOf('function');
        await expect(fn?.('/Users/me/문서', 'x')).resolves.toEqual({ ok: true, value: channel });
        expect(invoked.at(-1)).toEqual({ channel, args: ['/Users/me/문서', 'x'] });
      }
    }
  });

  it('delivers one event per message without the IPC event object, and stops after unsubscribe', () => {
    const { ipc, emit, listeners } = fakeIpc();
    const api = createApi(ipc, 'darwin');
    const received: IndexEvent[] = [];

    const unsubscribe = api.searchScope.onEvent((event) => received.push(event));
    const started = { type: 'scan-started', jobId: 'job-1' } satisfies IndexEvent;
    emit(IPC.searchScope.event, started);
    unsubscribe();
    emit(IPC.searchScope.event, { type: 'cancelled', jobId: 'job-1' });

    expect(received).toEqual([started]);
    expect(listeners.get(IPC.searchScope.event)?.size).toBe(0);
  });

  it('forwards confirmJob with the job id to its own channel', async () => {
    const { ipc, invoked } = fakeIpc();
    const api = createApi(ipc, 'darwin');

    await api.searchScope.confirmJob('job-1');

    expect(invoked).toEqual([{ channel: 'searchScope:confirmJob', args: ['job-1'] }]);
  });

  it('tells Windows apart from macOS by the preload process platform', () => {
    const { ipc } = fakeIpc();

    expect(createApi(ipc, 'win32').platform).toBe('win32');
    expect(createApi(ipc, 'darwin').platform).toBe('darwin');
    // Every other OS counts as macOS.
    expect(createApi(ipc, 'linux').platform).toBe('darwin');
  });

  it('asks for the start folder without arguments on its own channel', async () => {
    const { ipc, invoked } = fakeIpc();
    const api = createApi(ipc, 'darwin');

    await api.files.startFolder();

    expect(invoked).toEqual([{ channel: 'files:startFolder', args: [] }]);
  });

  it('asks for the included items without arguments', async () => {
    const { ipc, invoked } = fakeIpc();
    const api = createApi(ipc, 'darwin');

    await api.searchScope.includedItems();

    expect(invoked).toEqual([{ channel: 'searchScope:includedItems', args: [] }]);
  });

  it('delivers the large folder confirmation request as an event', () => {
    const { ipc, emit } = fakeIpc();
    const api = createApi(ipc, 'darwin');
    const received: IndexEvent[] = [];

    api.searchScope.onEvent((event) => received.push(event));
    const confirmation = {
      type: 'confirmation-required',
      jobId: 'job-1',
      total: 2001,
    } satisfies IndexEvent;
    emit(IPC.searchScope.event, confirmation);

    expect(received).toEqual([confirmation]);
  });

  it('subscribes the answer and model events to their own channels', () => {
    const { ipc, listeners } = fakeIpc();
    const api = createApi(ipc, 'darwin');

    api.assistant.onEvent(() => undefined);
    api.models.onStatus(() => undefined);

    expect(listeners.get(IPC.assistant.event)?.size).toBe(1);
    expect(listeners.get(IPC.models.statusChanged)?.size).toBe(1);
  });

  it('asks main to watch a folder on its own channel', async () => {
    const { ipc, invoked } = fakeIpc();
    const api = createApi(ipc, 'darwin');

    await api.files.watchFolder('/Users/me/문서');

    expect(invoked).toEqual([{ channel: 'files:watchFolder', args: ['/Users/me/문서'] }]);
  });

  it('delivers folder changes, and the unsubscribe removes only that renderer listener', () => {
    const { ipc, emit, invoked, listeners } = fakeIpc();
    const api = createApi(ipc, 'darwin');
    const first: FolderChange[] = [];
    const second: FolderChange[] = [];

    const unsubscribe = api.files.onFolderChanged((change) => first.push(change));
    api.files.onFolderChanged((change) => second.push(change));
    emit(IPC.files.folderChanged, { path: '/Users/me/문서' });
    unsubscribe();
    emit(IPC.files.folderChanged, { path: '/Users/me/문서' });

    expect(first).toEqual([{ path: '/Users/me/문서' }]);
    expect(second).toHaveLength(2);
    expect(listeners.get(IPC.files.folderChanged)?.size).toBe(1);
    // Nothing goes to main: the watch there ends only with another folder or a closed window.
    expect(invoked).toEqual([]);
  });
});
