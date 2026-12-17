import type { Result } from '../shared/result';
import type { IndexEvent } from '../shared/search-scope';
import type {
  FromWorker,
  ToWorker,
  WorkerCall,
  WorkerCallResults,
} from '../workers/indexing/protocol';

/** The parts of Electron's UtilityProcess the client uses, so it can be tested without Electron. */
export interface WorkerProcess {
  postMessage(message: ToWorker): void;
  on(event: 'message', listener: (message: FromWorker) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  kill(): boolean;
}

type ExitListener = (expected: boolean) => void;

/**
 * Talks to the indexing worker. The worker runs in its own OS process, so a
 * crash during text extraction or embedding does not take down the app, and
 * the work never blocks main or the renderer. It is started on the first
 * request and exits when it has been idle, which unloads the embedding model.
 */
export class IndexingWorker {
  private child: WorkerProcess | undefined;
  private stopping = new Set<WorkerProcess>();
  private nextId = 1;
  /** Set when the app quits. No worker is started after that. */
  private stopped = false;
  private readonly pending = new Map<number, (result: Result<unknown>) => void>();
  /** Where the answer text of an `answer` request goes while it is written. */
  private readonly answerText = new Map<number, (text: string) => void>();
  private readonly eventListeners: ((event: IndexEvent) => void)[] = [];
  private readonly exitListeners: ExitListener[] = [];

  constructor(private readonly spawn: () => WorkerProcess) {}

  /**
   * Sends a request and resolves with its Result. `onAnswerText` receives the
   * text an `answer` request streams before it resolves.
   */
  request<M extends WorkerCall['method']>(
    call: Extract<WorkerCall, { method: M }>,
    onAnswerText?: (text: string) => void,
  ): Promise<Result<WorkerCallResults[M]>> {
    // A request that comes in while the app quits, such as saving an answer
    // that finished during the quit, must not start a new worker. The saved
    // question stays incomplete (preload API, "저장 규칙" step 5).
    if (this.stopped)
      return Promise.resolve({
        ok: false,
        error: { code: 'internal', message: 'The app is quitting.' },
      });
    const child = this.start();
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve as (result: Result<unknown>) => void);
      if (onAnswerText) this.answerText.set(id, onAnswerText);
      child.postMessage({ type: 'request', id, ...call });
    });
  }

  onEvent(listener: (event: IndexEvent) => void): void {
    this.eventListeners.push(listener);
  }

  /** Called when the worker process ends. `expected` is false after a crash. */
  onExit(listener: ExitListener): void {
    this.exitListeners.push(listener);
  }

  /** Stops the worker for good, when the app quits. Later requests fail without starting one. */
  stop(): void {
    this.stopped = true;
    const child = this.child;
    if (!child) return;
    this.retire(child);
    // Force the worker down if it does not exit on its own.
    const timer = setTimeout(() => child.kill(), 2000);
    child.on('exit', () => {
      clearTimeout(timer);
    });
  }

  private start(): WorkerProcess {
    if (this.child) return this.child;
    const child = this.spawn();
    child.on('message', (message) => {
      this.receive(child, message);
    });
    child.on('exit', (code) => {
      this.exited(child, code);
    });
    this.child = child;
    return child;
  }

  private receive(child: WorkerProcess, message: FromWorker): void {
    switch (message.type) {
      case 'response': {
        const resolve = this.pending.get(message.id);
        this.pending.delete(message.id);
        this.answerText.delete(message.id);
        resolve?.(message.result);
        return;
      }
      case 'answer-text':
        this.answerText.get(message.id)?.(message.text);
        return;
      case 'event':
        for (const listener of this.eventListeners) listener(message.event);
        return;
      case 'idle':
        // A request sent before the notice arrived keeps the worker up.
        if (child === this.child && this.pending.size === 0) this.retire(child);
        return;
    }
  }

  /** Asks a worker to exit. New requests start a fresh worker. */
  private retire(child: WorkerProcess): void {
    if (this.child === child) this.child = undefined;
    this.stopping.add(child);
    child.postMessage({ type: 'shutdown' });
  }

  private exited(child: WorkerProcess, code: number): void {
    const expected = this.stopping.delete(child) && code === 0;
    if (this.child === child) this.child = undefined;
    if (!expected) {
      console.error(`Indexing worker exited with code ${String(code)}`);
      for (const resolve of this.pending.values())
        resolve({
          ok: false,
          error: { code: 'internal', message: 'The indexing worker stopped.' },
        });
      this.pending.clear();
      this.answerText.clear();
    }
    for (const listener of this.exitListeners) listener(expected);
  }
}
