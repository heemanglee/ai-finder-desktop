import type { Result } from '../../shared/result';
import type { Embedder } from './embedder';
import { EngineError, IndexingEngine } from './engine';
import type { FileSystem } from './file-system';
import type { IndexStore } from './index-store';
import type { FromWorker, ToWorker, WorkerCall } from './protocol';

/** The worker's side of the message channel to main. */
export interface HostPort {
  post(message: FromWorker): void;
  onMessage(listener: (message: unknown) => void): void;
}

/**
 * How long the worker stays up after its last job before offering to exit.
 * Exiting unloads the embedding model. The default may change with AIF-37's
 * measurements of load time and memory.
 */
const IDLE_EXIT_MS = 3 * 60 * 1000;

interface HostOptions {
  port: HostPort;
  store: IndexStore;
  embedder: Embedder;
  fs?: FileSystem;
  idleMs?: number;
  /** Overrides the large folder confirmation threshold, for tests. */
  confirmationThreshold?: number;
  /** Ends the process. Called after main sends `shutdown`. */
  exit: () => void;
}

/** Connects the engine to main: answers requests, forwards events, and offers to exit when idle. */
export function startHost(options: HostOptions): void {
  const { port, store, embedder } = options;
  const idleMs = options.idleMs ?? IDLE_EXIT_MS;
  let idleTimer: NodeJS.Timeout | undefined;
  let busy = false;

  const armIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (!busy) port.post({ type: 'idle' });
    }, idleMs);
  };

  const engine = new IndexingEngine({
    store,
    embedder,
    ...(options.fs ? { fs: options.fs } : {}),
    ...(options.confirmationThreshold === undefined
      ? {}
      : { confirmationThreshold: options.confirmationThreshold }),
    emit: (event) => {
      // Every job is queued before it runs, so the worker counts as busy from
      // then until the queue is empty again, including while a job waits for
      // the large folder confirmation.
      if (event.type === 'job-queued') {
        busy = true;
        clearTimeout(idleTimer);
      }
      port.post({ type: 'event', event });
    },
    onIdle: () => {
      busy = false;
      armIdle();
    },
  });

  port.onMessage((message) => {
    // Main is the only sender, and it builds messages from protocol.ts.
    const request = message as ToWorker;
    if (request.type === 'shutdown') {
      clearTimeout(idleTimer);
      options.exit();
      return;
    }
    if (!busy) armIdle();
    void call(engine, request).then((result) => {
      port.post({ type: 'response', id: request.id, result });
    });
  });
  armIdle();
}

async function call(engine: IndexingEngine, request: WorkerCall): Promise<Result<unknown>> {
  try {
    switch (request.method) {
      case 'include':
        return { ok: true, value: await engine.include(request.path) };
      case 'exclude':
        engine.exclude(request.path);
        return { ok: true, value: null };
      case 'includedItems':
        return { ok: true, value: engine.includedItems() };
      case 'fileChanged':
        return { ok: true, value: engine.fileChanged(request.change) };
      case 'refresh':
        return { ok: true, value: engine.refresh() };
      case 'cancelJob':
        engine.cancel(request.jobId);
        return { ok: true, value: null };
      case 'confirmJob':
        return { ok: true, value: engine.confirm(request.jobId) };
    }
  } catch (error) {
    if (error instanceof EngineError)
      return { ok: false, error: { code: error.code, message: error.message } };
    return {
      ok: false,
      error: { code: 'internal', message: error instanceof Error ? error.message : String(error) },
    };
  }
}
