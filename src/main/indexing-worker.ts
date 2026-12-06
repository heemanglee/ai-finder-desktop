import { utilityProcess, type UtilityProcess } from 'electron';

/**
 * Starts and stops the indexing worker. The worker runs in its own OS process,
 * so a crash during text extraction or embedding does not take down the app.
 */
export class IndexingWorker {
  private child: UtilityProcess | undefined;

  constructor(private readonly modulePath: string) {}

  start(): void {
    if (this.child) return;
    const child = utilityProcess.fork(this.modulePath, [], { serviceName: 'AI Finder indexing' });
    child.on('exit', (code) => {
      if (this.child === child) this.child = undefined;
      if (code !== 0) console.error(`Indexing worker exited with code ${String(code)}`);
    });
    this.child = child;
  }

  stop(): void {
    const child = this.child;
    if (!child) return;
    this.child = undefined;
    child.postMessage({ type: 'shutdown' });
    // Force the worker down if it does not exit on its own.
    const timer = setTimeout(() => child.kill(), 2000);
    child.once('exit', () => {
      clearTimeout(timer);
    });
  }
}
