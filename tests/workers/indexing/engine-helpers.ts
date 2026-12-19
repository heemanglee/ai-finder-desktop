import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { IndexEvent, JobStatus } from '../../../src/shared/search-scope';
import type { Embedder } from '../../../src/workers/indexing/embedder';
import { IndexingEngine } from '../../../src/workers/indexing/engine';
import { nodeFileSystem, type FileSystem } from '../../../src/workers/indexing/file-system';
import { IndexStore } from '../../../src/workers/indexing/index-store';

const DIMS = 8;

/** A deterministic stand-in for KURE-v1 that counts the texts it embeds. */
class CountingEmbedder implements Embedder {
  texts: string[] = [];

  embed(texts: string[]): Promise<Float32Array[]> {
    this.texts.push(...texts);
    return Promise.resolve(
      texts.map((text) => {
        const digest = createHash('sha256').update(text).digest();
        const vector = new Float32Array(DIMS);
        for (let i = 0; i < DIMS; i++) vector[i] = (digest[i] ?? 0) / 255 + 0.01;
        return vector;
      }),
    );
  }
}

type Listener = (event: IndexEvent) => void;

const ENDED = new Set<JobStatus>(['done', 'cancelled', 'failed']);

/** A temporary folder, an index store, and an engine wired to record events. */
export class Harness {
  readonly dir = mkdtempSync(join(tmpdir(), 'aif-engine-'));
  readonly root = join(this.dir, 'files');
  readonly embedder = new CountingEmbedder();
  events: IndexEvent[] = [];
  store: IndexStore;
  engine: IndexingEngine;
  private listeners: Listener[] = [];

  constructor(
    private readonly options: {
      fs?: FileSystem;
      confirmationThreshold?: number;
      log?: (message: string) => void;
    } = {},
  ) {
    mkdirSync(this.root);
    this.store = this.openStore();
    this.engine = this.createEngine();
  }

  path(...parts: string[]): string {
    return join(this.root, ...parts);
  }

  mkdir(...parts: string[]): string {
    const path = this.path(...parts);
    mkdirSync(path, { recursive: true });
    return path;
  }

  write(relative: string, text: string | Uint8Array): string {
    const path = this.path(relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return path;
  }

  /** Closes the engine's store and starts a new engine on the same database, as after an app restart. */
  restart(): void {
    this.store.close();
    this.store = this.openStore();
    this.engine = this.createEngine();
  }

  on(listener: Listener): void {
    this.listeners.push(listener);
  }

  /** Resolves with the first event, from now on, that matches. */
  next<T extends IndexEvent['type']>(
    type: T,
    jobId?: string,
  ): Promise<Extract<IndexEvent, { type: T }>> {
    return new Promise((resolve) => {
      const listener: Listener = (event) => {
        if (event.type !== type) return;
        if (jobId !== undefined && 'jobId' in event && event.jobId !== jobId) return;
        this.listeners = this.listeners.filter((l) => l !== listener);
        resolve(event as Extract<IndexEvent, { type: T }>);
      };
      this.listeners.push(listener);
    });
  }

  /** Resolves when the job publishes, is cancelled, or fails. */
  async settled(jobId: string): Promise<IndexEvent> {
    const done = this.events.find(
      (e) =>
        'jobId' in e && e.jobId === jobId && ['published', 'cancelled', 'failed'].includes(e.type),
    );
    if (done) return done;
    return Promise.race([
      this.next('published', jobId),
      this.next('cancelled', jobId),
      this.next('failed', jobId),
    ]);
  }

  eventsOf(jobId: string): IndexEvent[] {
    return this.events.filter((e) =>
      e.type === 'job-queued' ? e.job.id === jobId : 'jobId' in e && e.jobId === jobId,
    );
  }

  /** Paths of files whose text contains the term, from the published index. */
  found(term: string): string[] {
    return this.store
      .keywordSearch([term])
      .map((hit) => hit.path)
      .sort();
  }

  /**
   * Cancels the engine's unfinished jobs and waits until each has ended, then
   * closes the store and removes the folder. A test that timed out leaves its
   * job running; closing the store under it made the job fail later with "The
   * database connection is not open", an unhandled error that showed up next
   * to the timeout and hid it (AIF-60).
   */
  async close(): Promise<void> {
    const unfinished = this.engine.jobs().filter((job) => !ENDED.has(job.status));
    for (const job of unfinished) this.engine.cancel(job.id);
    await Promise.all(unfinished.map((job) => this.settled(job.id)));
    this.store.close();
    // Windows can hold a file that was just closed for a moment (virus scan), so removal retries.
    rmSync(this.dir, { recursive: true, force: true, maxRetries: 5 });
  }

  private openStore(): IndexStore {
    return new IndexStore(join(this.dir, 'index.db'), {
      dimensions: DIMS,
      separator: process.platform === 'win32' ? '\\' : '/',
    });
  }

  private createEngine(): IndexingEngine {
    return new IndexingEngine({
      store: this.store,
      embedder: this.embedder,
      fs: this.options.fs ?? nodeFileSystem,
      // The app runs on macOS and Windows only, and treats any other OS (such as
      // the Linux CI runner) as macOS. The temporary folder stands in for the
      // home folder, so `.Trash` in it is the macOS trash.
      platform: process.platform === 'win32' ? 'win32' : 'darwin',
      home: this.root,
      ...(this.options.confirmationThreshold === undefined
        ? {}
        : { confirmationThreshold: this.options.confirmationThreshold }),
      ...(this.options.log ? { log: this.options.log } : {}),
      emit: (event) => {
        this.events.push(event);
        for (const listener of [...this.listeners]) listener(event);
      },
    });
  }
}
