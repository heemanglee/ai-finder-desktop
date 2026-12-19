import { homedir } from 'node:os';
import type { z } from 'zod';
import { IPC } from '../shared/ipc-channels';
import { ipcInput } from '../shared/ipc-schemas';
import type { Result } from '../shared/result';
import type { IndexEvent, IndexJob, ItemSearchState } from '../shared/search-scope';
import { isInTrash } from '../shared/trash';
import type { MarkedItem } from '../workers/indexing/protocol';
import { itemKindAt } from './files/list-folder';
import type { IndexingWorker } from './indexing-worker';
import { JobMirror } from './job-mirror';
import { setScopeUpdateHandler } from './scope-updates';

/** The parts of `ipcMain` used here, so the handlers can be tested without Electron. */
export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

type Broadcast = (channel: string, payload: IndexEvent) => void;

/** Where the OS trash is, for rejecting items in it. */
interface TrashLocation {
  platform: NodeJS.Platform;
  home: string;
}

function invalid(error: z.ZodError): Result<never> {
  return { ok: false, error: { code: 'invalid-input', message: error.message } };
}

/**
 * Handles `window.aiFinder.searchScope` calls (include, exclude, refresh,
 * cancelJob, confirmJob, jobs, includedItems, itemStates) and forwards the worker's
 * progress events to every window. Main only validates input and relays: the
 * scope entries, scanning, text extraction, and embedding live in the worker
 * process. Changes the app makes to files reach the worker through
 * `requestScopeUpdate`. `embeddingReady` tells whether the embedding model is
 * installed, which `include` and `refresh` need.
 */
export function registerSearchScopeIpc(
  ipcMain: IpcMainLike,
  worker: IndexingWorker,
  broadcast: Broadcast,
  embeddingReady: () => Promise<boolean>,
  trash: TrashLocation = { platform: process.platform, home: homedir() },
): JobMirror {
  const mirror = new JobMirror();

  worker.onEvent((event) => {
    mirror.apply(event);
    broadcast(IPC.searchScope.event, event);
  });
  worker.onExit((expected) => {
    if (expected) return;
    for (const event of mirror.failLive('The indexing worker stopped.'))
      broadcast(IPC.searchScope.event, event);
  });

  // `include` and `refresh` check the embedding model before a job is made,
  // the way `ask` checks the models before its paths (preload API, "검색 대상
  // 작업 전 모델 확인"). Without it the job would fail on its first document.
  const modelMissing = async (): Promise<Result<never> | null> => {
    let ready: boolean;
    try {
      ready = await embeddingReady();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, error: { code: 'internal', message } };
    }
    if (ready) return null;
    return {
      ok: false,
      error: { code: 'model-not-installed', message: 'The embedding model is not installed.' },
    };
  };

  const remember = (result: Result<IndexJob>) => {
    if (result.ok) mirror.upsert(result.value);
    return result;
  };

  setScopeUpdateHandler((change) => {
    void worker.request({ method: 'fileChanged', change }).then((result) => {
      if (!result.ok) console.error(`Search scope update failed: ${result.error.message}`);
      else if (result.value) mirror.upsert(result.value);
    });
  });

  ipcMain.handle(IPC.searchScope.include, async (_event, path) => {
    const parsed = ipcInput.path.safeParse(path);
    if (!parsed.success) return invalid(parsed.error);
    // Checked here too, so the worker is not woken for a request the contract rejects.
    if (isInTrash(parsed.data, trash.platform, trash.home))
      return {
        ok: false,
        error: {
          code: 'invalid-input',
          message: 'Items in the trash cannot join the search scope.',
          path: parsed.data,
        },
      };
    const missing = await modelMissing();
    if (missing) return missing;
    return remember(await worker.request({ method: 'include', path: parsed.data }));
  });

  ipcMain.handle(IPC.searchScope.exclude, async (_event, path) => {
    const parsed = ipcInput.path.safeParse(path);
    if (!parsed.success) return invalid(parsed.error);
    return worker.request({ method: 'exclude', path: parsed.data });
  });

  ipcMain.handle(IPC.searchScope.includedItems, () => worker.request({ method: 'includedItems' }));

  ipcMain.handle(IPC.searchScope.refresh, async () => {
    const missing = await modelMissing();
    if (missing) return missing;
    return remember(await worker.request({ method: 'refresh' }));
  });

  ipcMain.handle(IPC.searchScope.cancelJob, async (_event, jobId) => {
    const parsed = ipcInput.jobId.safeParse(jobId);
    if (!parsed.success) return invalid(parsed.error);
    if (!mirror.has(parsed.data))
      return { ok: false, error: { code: 'not-found', message: `No job ${parsed.data}.` } };
    // A finished job has nothing to cancel, and there is no reason to wake the worker.
    if (!mirror.isLive(parsed.data)) return { ok: true, value: null };
    return worker.request({ method: 'cancelJob', jobId: parsed.data });
  });

  ipcMain.handle(IPC.searchScope.confirmJob, async (_event, jobId) => {
    const parsed = ipcInput.jobId.safeParse(jobId);
    if (!parsed.success) return invalid(parsed.error);
    if (!mirror.has(parsed.data))
      return { ok: false, error: { code: 'not-found', message: `No job ${parsed.data}.` } };
    if (!mirror.isLive(parsed.data))
      return {
        ok: false,
        error: { code: 'cancelled', message: `Job ${parsed.data} is not awaiting confirmation.` },
      };
    return remember(await worker.request({ method: 'confirmJob', jobId: parsed.data }));
  });

  ipcMain.handle(IPC.searchScope.jobs, () => ({ ok: true, value: mirror.jobs() }));

  // The marks next to names. Main checks each item on disk the way the file
  // list does, so a link to a folder is marked as a folder; an item it cannot
  // find is unmarked (`null`), as in the mock. The worker, which owns the jobs
  // and the published index, marks the rest. The reply uses the paths as the
  // renderer sent them, before `ipcInput.path` normalized them.
  ipcMain.handle(IPC.searchScope.itemStates, async (_event, paths) => {
    const parsed = ipcInput.markPaths.safeParse(paths);
    if (!parsed.success) return invalid(parsed.error);
    const requested = paths as string[];
    const kinds = await Promise.all(
      parsed.data.map((path) => itemKindAt(path).catch(() => undefined)),
    );
    const items: MarkedItem[] = [];
    parsed.data.forEach((path, index) => {
      const kind = kinds[index];
      if (kind) items.push({ path, folder: kind === 'folder' });
    });
    let marks: Record<string, ItemSearchState> = {};
    if (items.length > 0) {
      const result = await worker.request({ method: 'itemStates', items });
      if (!result.ok) return result;
      marks = result.value;
    }
    const states: Record<string, ItemSearchState> = {};
    parsed.data.forEach((path, index) => {
      const key = requested[index];
      if (key !== undefined) states[key] = kinds[index] ? (marks[path] ?? null) : null;
    });
    return { ok: true, value: states };
  });

  return mirror;
}
