import type { z } from 'zod';
import { IPC } from '../shared/ipc-channels';
import { ipcInput } from '../shared/ipc-schemas';
import type { Result } from '../shared/result';
import type { IndexEvent, IndexJob } from '../shared/search-scope';
import type { IndexingWorker } from './indexing-worker';
import { JobMirror } from './job-mirror';

/** The parts of `ipcMain` used here, so the handlers can be tested without Electron. */
export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

type Broadcast = (channel: string, payload: IndexEvent) => void;

function invalid(error: z.ZodError): Result<never> {
  return { ok: false, error: { code: 'invalid-input', message: error.message } };
}

/**
 * Handles the job calls of `window.aiFinder.searchScope` (include, refresh,
 * cancelJob, confirmJob, jobs) and forwards the worker's progress events to
 * every window. Main only validates input and relays: scanning, text
 * extraction, and embedding run in the worker process.
 */
export function registerSearchScopeIpc(
  ipcMain: IpcMainLike,
  worker: IndexingWorker,
  broadcast: Broadcast,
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

  const remember = (result: Result<IndexJob>) => {
    if (result.ok) mirror.upsert(result.value);
    return result;
  };

  ipcMain.handle(IPC.searchScope.include, async (_event, path) => {
    const parsed = ipcInput.path.safeParse(path);
    if (!parsed.success) return invalid(parsed.error);
    return remember(await worker.request({ method: 'include', path: parsed.data }));
  });

  ipcMain.handle(IPC.searchScope.refresh, async () =>
    remember(await worker.request({ method: 'refresh' })),
  );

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

  return mirror;
}
