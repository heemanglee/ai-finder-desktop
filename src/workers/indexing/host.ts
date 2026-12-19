import type { Result } from '../../shared/result';
import type { AnswerModel } from './answer-model';
import type { Embedder } from './embedder';
import { conversationCall } from './conversation-store';
import { EngineError, IndexingEngine } from './engine';
import type { FileSystem } from './file-system';
import type { IndexStore } from './index-store';
import { ModelNotInstalledError } from './llama-embedder';
import type { FromWorker, ToWorker, WorkerCall } from './protocol';
import { searchBodies } from './question-search';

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
  /** Writes answers to questions (AIF-43). */
  answerModel: AnswerModel;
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
    const context: CallContext = {
      engine,
      store,
      embedder,
      answerModel: options.answerModel,
      onAnswerText: (text) => {
        port.post({ type: 'answer-text', id: request.id, text });
      },
    };
    void call(context, request).then((result) => {
      port.post({ type: 'response', id: request.id, result });
      // An answer can take longer than the idle time, and main ignores an idle
      // notice while a request is in flight, so the wait starts again after it.
      if (!busy) armIdle();
    });
  });
  armIdle();
}

interface CallContext {
  engine: IndexingEngine;
  store: IndexStore;
  embedder: Embedder;
  answerModel: AnswerModel;
  onAnswerText: (text: string) => void;
}

async function call(context: CallContext, request: WorkerCall): Promise<Result<unknown>> {
  const { engine } = context;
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
      case 'itemStates':
        return { ok: true, value: engine.itemStates(request.items) };
      case 'cancelJob':
        engine.cancel(request.jobId);
        return { ok: true, value: null };
      case 'confirmJob':
        return { ok: true, value: engine.confirm(request.jobId) };
      case 'search':
        return { ok: true, value: await searchBodies(context.store, context.embedder, request) };
      case 'prepareAnswer':
        await context.answerModel.prepare();
        return { ok: true, value: null };
      case 'answer':
        return {
          ok: true,
          value: await context.answerModel.write(request.prompt, context.onAnswerText),
        };
      case 'folderQuestions':
        return { ok: true, value: context.store.folderQuestions(request.folder) };
      case 'conversationRoot':
      case 'saveQuestion':
      case 'saveAnswer':
      case 'conversations':
      case 'conversation':
        return conversationCall(context.store.conversations, context.store, request);
    }
  } catch (error) {
    if (error instanceof ModelNotInstalledError)
      return { ok: false, error: { code: 'model-not-installed', message: error.message } };
    if (error instanceof EngineError)
      return { ok: false, error: { code: error.code, message: error.message } };
    return {
      ok: false,
      error: { code: 'internal', message: error instanceof Error ? error.message : String(error) },
    };
  }
}
