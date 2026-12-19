import type { WorkerProcess } from '../../src/main/indexing-worker';
import type { AnswerModel } from '../../src/workers/indexing/answer-model';
import type { Embedder } from '../../src/workers/indexing/embedder';
import type { FileSystem } from '../../src/workers/indexing/file-system';
import { startHost } from '../../src/workers/indexing/host';
import type { IndexStore } from '../../src/workers/indexing/index-store';
import type { FromWorker, ToWorker } from '../../src/workers/indexing/protocol';

const noAnswers: AnswerModel = {
  prepare: () => Promise.reject(new Error('No answer model in this test.')),
  write: () => Promise.reject(new Error('No answer model in this test.')),
  dispose: () => Promise.resolve(),
};

/**
 * The real worker host in this process, behind the WorkerProcess interface
 * main uses for Electron's UtilityProcess. Messages cross on the next turn of
 * the event loop, as they would between processes, so main's handlers and the
 * worker's engine run together without Electron.
 */
export class InProcessWorker implements WorkerProcess {
  private toWorker: ((message: unknown) => void) | undefined;
  private readonly messageListeners: ((message: FromWorker) => void)[] = [];
  private readonly exitListeners: ((code: number) => void)[] = [];

  constructor(options: { store: IndexStore; embedder: Embedder; fs?: FileSystem }) {
    startHost({
      port: {
        post: (message) => {
          setImmediate(() => {
            for (const listener of this.messageListeners) listener(message);
          });
        },
        onMessage: (listener) => {
          this.toWorker = listener;
        },
      },
      store: options.store,
      embedder: options.embedder,
      answerModel: noAnswers,
      ...(options.fs ? { fs: options.fs } : {}),
      exit: () => {
        setImmediate(() => {
          for (const listener of this.exitListeners) listener(0);
        });
      },
    });
  }

  postMessage(message: ToWorker): void {
    setImmediate(() => this.toWorker?.(message));
  }

  on(event: 'message', listener: (message: FromWorker) => void): this;
  on(event: 'exit', listener: (code: number) => void): this;
  on(event: string, listener: (value: never) => void): this {
    if (event === 'message') this.messageListeners.push(listener as (message: FromWorker) => void);
    else this.exitListeners.push(listener as (code: number) => void);
    return this;
  }

  kill(): boolean {
    return true;
  }
}
