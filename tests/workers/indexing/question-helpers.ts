import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { IndexEvent } from '../../../src/shared/search-scope';
import type { Embedder } from '../../../src/workers/indexing/embedder';
import { IndexingEngine } from '../../../src/workers/indexing/engine';
import { IndexStore } from '../../../src/workers/indexing/index-store';
import type { FileChange } from '../../../src/workers/indexing/protocol';

/** Words of each topic. A text's vector points at the topics whose words it has. */
const TOPICS = [
  ['체크인', '숙소', '제주', '호텔'],
  ['예산', '비용', '회의'],
  ['계약', '서명'],
];
const DIMS = 8;

/**
 * A stand-in for KURE-v1 whose vectors follow topic words, so a question is
 * near the documents about it and far from the others. Text with no topic word
 * points at a dimension of its own, far from every question.
 */
class TopicEmbedder implements Embedder {
  embed(texts: string[]): Promise<Float32Array[]> {
    return Promise.resolve(
      texts.map((text) => {
        const vector = new Float32Array(DIMS);
        TOPICS.forEach((words, topic) => {
          vector[topic] = words.filter((word) => text.includes(word)).length;
        });
        if (vector.every((value) => value === 0)) vector[DIMS - 1] = 1;
        return vector;
      }),
    );
  }
}

/** A temporary folder of documents indexed with the real engine and store. */
export class QuestionIndex {
  readonly dir = realpathSync(mkdtempSync(join(tmpdir(), 'aif-question-')));
  readonly root = join(this.dir, 'files');
  readonly embedder: Embedder;
  readonly store: IndexStore;
  private readonly engine: IndexingEngine;
  private readonly settled = new Map<string, () => void>();
  private readonly finished = new Set<string>();

  /** Uses the topic stand-in unless another embedder and its vector size are given. */
  constructor(
    options: { embedder: Embedder; dimensions: number } = {
      embedder: new TopicEmbedder(),
      dimensions: DIMS,
    },
  ) {
    mkdirSync(this.root);
    this.embedder = options.embedder;
    this.store = new IndexStore(join(this.dir, 'index.db'), {
      dimensions: options.dimensions,
      separator: process.platform === 'win32' ? '\\' : '/',
    });
    this.engine = new IndexingEngine({
      store: this.store,
      embedder: this.embedder,
      platform: process.platform === 'win32' ? 'win32' : 'darwin',
      home: this.root,
      emit: (event: IndexEvent) => {
        if (event.type === 'published' || event.type === 'failed' || event.type === 'cancelled') {
          this.finished.add(event.jobId);
          this.settled.get(event.jobId)?.();
        }
      },
    });
  }

  path(...parts: string[]): string {
    return join(this.root, ...parts);
  }

  write(relative: string, text: string): string {
    const path = this.path(relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return path;
  }

  /** Puts the item in the search scope and waits for its job to finish. */
  async include(path: string): Promise<void> {
    const job = await this.engine.include(path);
    if (this.finished.has(job.id)) return;
    await new Promise<void>((resolve) => this.settled.set(job.id, resolve));
  }

  exclude(path: string): void {
    this.engine.exclude(path);
  }

  /** Passes a change the app made to files, as main does, and waits for any job it queues. */
  async fileChanged(change: FileChange): Promise<void> {
    const job = this.engine.fileChanged(change);
    if (!job || this.finished.has(job.id)) return;
    await new Promise<void>((resolve) => this.settled.set(job.id, resolve));
  }

  /** Refreshes the search scope and waits for the job. */
  async refresh(): Promise<void> {
    const job = this.engine.refresh();
    if (this.finished.has(job.id)) return;
    await new Promise<void>((resolve) => this.settled.set(job.id, resolve));
  }

  close(): void {
    this.store.close();
    rmSync(this.dir, { recursive: true, force: true });
  }
}
