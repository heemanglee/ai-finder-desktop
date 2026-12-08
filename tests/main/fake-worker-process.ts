import type { WorkerProcess } from '../../src/main/indexing-worker';
import type { FromWorker, ToWorker } from '../../src/workers/indexing/protocol';

/** Stands in for Electron's UtilityProcess: records messages and lets the test answer. */
export class FakeProcess implements WorkerProcess {
  sent: ToWorker[] = [];
  killed = false;
  private messageListeners: ((message: FromWorker) => void)[] = [];
  private exitListeners: ((code: number) => void)[] = [];

  postMessage(message: ToWorker): void {
    this.sent.push(message);
  }

  on(event: 'message', listener: (message: FromWorker) => void): this;
  on(event: 'exit', listener: (code: number) => void): this;
  on(event: string, listener: (value: never) => void): this {
    if (event === 'message') this.messageListeners.push(listener as (message: FromWorker) => void);
    else this.exitListeners.push(listener as (code: number) => void);
    return this;
  }

  kill(): boolean {
    this.killed = true;
    return true;
  }

  send(message: FromWorker): void {
    for (const listener of this.messageListeners) listener(message);
  }

  exit(code: number): void {
    for (const listener of this.exitListeners) listener(code);
  }

  /** The id of the last request sent to this process. */
  lastRequestId(): number {
    const request = this.sent.findLast((message) => message.type === 'request');
    if (!request) throw new Error('No request was sent.');
    return request.id;
  }
}
