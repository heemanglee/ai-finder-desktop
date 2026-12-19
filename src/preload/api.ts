import type { AiFinderApi, AppPlatform, Unsubscribe } from '../shared/api';
import { IPC } from '../shared/ipc-channels';

/** The parts of `ipcRenderer` the API uses, so the API can be tested without Electron. */
export interface IpcRendererLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  on(channel: string, listener: (event: unknown, payload: unknown) => void): unknown;
  removeListener(channel: string, listener: (event: unknown, payload: unknown) => void): unknown;
}

/** Windows is `win32`. Every other OS counts as macOS. */
function appPlatform(nodePlatform: string): AppPlatform {
  return nodePlatform === 'win32' ? 'win32' : 'darwin';
}

/**
 * Builds `window.aiFinder`. Each call forwards to one IPC channel, and main
 * replies with a Result. The renderer never receives `ipcRenderer` itself.
 * `nodePlatform` is `process.platform` of the preload script.
 */
export function createApi(ipc: IpcRendererLike, nodePlatform: string): AiFinderApi {
  // Each call takes the function type of the AiFinderApi slot it fills, and
  // main replies with that type. These two casts are the only places the reply
  // and event payload types are trusted rather than checked.
  const call = (channel: string) => ((...args: unknown[]) => ipc.invoke(channel, ...args)) as never;

  function subscribe(channel: string, listener: (payload: never) => void): Unsubscribe {
    // Drop the IpcRendererEvent so the renderer cannot reach the sender.
    const wrapped = (_event: unknown, payload: unknown) => {
      listener(payload as never);
    };
    ipc.on(channel, wrapped);
    return () => {
      ipc.removeListener(channel, wrapped);
    };
  }

  return {
    platform: appPlatform(nodePlatform),
    files: {
      sidebarPlaces: call(IPC.files.sidebarPlaces),
      startFolder: call(IPC.files.startFolder),
      listFolder: call(IPC.files.listFolder),
      watchFolder: call(IPC.files.watchFolder),
      onFolderChanged: (listener) => subscribe(IPC.files.folderChanged, listener),
      readText: call(IPC.files.readText),
      writeText: call(IPC.files.writeText),
      preview: call(IPC.files.preview),
      copy: call(IPC.files.copy),
      move: call(IPC.files.move),
      rename: call(IPC.files.rename),
      createFolder: call(IPC.files.createFolder),
      trash: call(IPC.files.trash),
      openWithDefaultApp: call(IPC.files.openWithDefaultApp),
    },
    searchScope: {
      include: call(IPC.searchScope.include),
      exclude: call(IPC.searchScope.exclude),
      refresh: call(IPC.searchScope.refresh),
      cancelJob: call(IPC.searchScope.cancelJob),
      confirmJob: call(IPC.searchScope.confirmJob),
      jobs: call(IPC.searchScope.jobs),
      itemStates: call(IPC.searchScope.itemStates),
      includedItems: call(IPC.searchScope.includedItems),
      onEvent: (listener) => subscribe(IPC.searchScope.event, listener),
    },
    assistant: {
      ask: call(IPC.assistant.ask),
      onEvent: (listener) => subscribe(IPC.assistant.event, listener),
      suggestedQuestions: call(IPC.assistant.suggestedQuestions),
      folderSummary: call(IPC.assistant.folderSummary),
      conversations: call(IPC.assistant.conversations),
      conversation: call(IPC.assistant.conversation),
    },
    models: {
      status: call(IPC.models.status),
      install: call(IPC.models.install),
      onStatus: (listener) => subscribe(IPC.models.statusChanged, listener),
    },
    system: {
      openAccessSettings: call(IPC.system.openAccessSettings),
    },
  };
}
