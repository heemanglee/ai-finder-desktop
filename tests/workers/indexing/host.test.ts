import { afterEach, describe, expect, it } from 'vitest';
import type { Result } from '../../../src/shared/result';
import type { IndexEvent, IndexJob } from '../../../src/shared/search-scope';
import type { Embedder } from '../../../src/workers/indexing/embedder';
import { startHost } from '../../../src/workers/indexing/host';
import type { FromWorker, ToWorker, WorkerCall } from '../../../src/workers/indexing/protocol';
import { Harness } from './engine-helpers';

/** Main's end of the channel: records what the worker posts. */
class FakeMain {
  received: FromWorker[] = [];
  exits = 0;
  private toWorker: ((message: unknown) => void) | undefined;
  private waiters: { match: (message: FromWorker) => boolean; resolve: () => void }[] = [];
  private nextId = 1;

  readonly port = {
    post: (message: FromWorker) => {
      this.received.push(message);
      for (const waiter of [...this.waiters])
        if (waiter.match(message)) {
          this.waiters = this.waiters.filter((w) => w !== waiter);
          waiter.resolve();
        }
    },
    onMessage: (listener: (message: unknown) => void) => {
      this.toWorker = listener;
    },
  };

  send(message: ToWorker): void {
    this.toWorker?.(message);
  }

  /** Sends a request and resolves with the worker's reply to it. */
  async call(call: WorkerCall) {
    const id = this.nextId++;
    const replied = this.waitFor((m) => m.type === 'response' && m.id === id);
    this.send({ type: 'request', id, ...call });
    await replied;
    const response = this.received.find((m) => m.type === 'response' && m.id === id);
    return (response as { result: Result<unknown> }).result;
  }

  waitFor(match: (message: FromWorker) => boolean): Promise<void> {
    if (this.received.some(match)) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push({ match, resolve }));
  }

  events(): IndexEvent[] {
    return this.received.flatMap((m) => (m.type === 'event' ? [m.event] : []));
  }

  idleNotices(): number {
    return this.received.filter((m) => m.type === 'idle').length;
  }
}

/** An embedder that holds every call until `release()`. */
class GatedEmbedder implements Embedder {
  private open = false;
  private waiting: (() => void)[] = [];

  constructor(private readonly inner: Embedder) {}

  async embed(texts: string[]): Promise<Float32Array[]> {
    if (!this.open) await new Promise<void>((resolve) => this.waiting.push(resolve));
    return this.inner.embed(texts);
  }

  release(): void {
    this.open = true;
    for (const resolve of this.waiting) resolve();
  }
}

const IDLE_MS = 100;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let harness: Harness;
let main: FakeMain;

function start(embedder: Embedder = harness.embedder) {
  main = new FakeMain();
  startHost({
    port: main.port,
    store: harness.store,
    embedder,
    idleMs: IDLE_MS,
    exit: () => {
      main.exits += 1;
    },
  });
}

afterEach(async () => {
  // Let a job that is still running finish before the store closes.
  main.send({ type: 'shutdown' });
  await sleep(IDLE_MS);
  harness.close();
});

describe('the indexing worker host', () => {
  it('answers an include with the queued job and forwards the job events', async () => {
    harness = new Harness();
    harness.write('메모.md', '제주 숙소 체크인은 오후 세 시부터다.');
    start();

    const result = await main.call({ method: 'include', path: harness.root });
    expect(result).toMatchObject({ ok: true, value: { rootPath: harness.root } });
    const jobId = (result as { value: IndexJob }).value.id;

    await main.waitFor((m) => m.type === 'event' && m.event.type === 'published');
    expect(main.events().map((e) => e.type)).toEqual([
      'job-queued',
      'scan-started',
      'scan-finished',
      'document-started',
      'document-finished',
      'published',
    ]);
    expect(
      main.events().every((e) => e.type === 'job-queued' || ('jobId' in e && e.jobId === jobId)),
    ).toBe(true);
    expect(harness.found('체크인')).toEqual([harness.path('메모.md')]);
  });

  it('turns engine errors into error results with their code', async () => {
    harness = new Harness();
    start();

    await expect(
      main.call({ method: 'include', path: harness.path('없는 폴더') }),
    ).resolves.toMatchObject({ ok: false, error: { code: 'not-found' } });
    await expect(main.call({ method: 'confirmJob', jobId: 'nope' })).resolves.toMatchObject({
      ok: false,
      error: { code: 'not-found' },
    });
    await expect(main.call({ method: 'cancelJob', jobId: 'nope' })).resolves.toMatchObject({
      ok: false,
      error: { code: 'not-found' },
    });
  });

  it('answers exclude, includedItems, and fileChanged (AIF-34)', async () => {
    harness = new Harness();
    harness.write('A/a.md', '첫 문서');
    harness.write('A/B/b.md', '둘째 문서');
    start();
    await main.call({ method: 'include', path: harness.path('A') });
    await main.waitFor((m) => m.type === 'event' && m.event.type === 'published');

    await expect(main.call({ method: 'exclude', path: harness.path('A', 'B') })).resolves.toEqual({
      ok: true,
      value: null,
    });
    await expect(main.call({ method: 'includedItems' })).resolves.toEqual({
      ok: true,
      value: [{ path: harness.path('A'), excludedPaths: [harness.path('A', 'B')] }],
    });
    await expect(
      main.call({
        method: 'fileChanged',
        change: { type: 'created', paths: [harness.path('elsewhere.md')] },
      }),
    ).resolves.toEqual({ ok: true, value: null });
    await expect(
      main.call({
        method: 'fileChanged',
        change: { type: 'changed', paths: [harness.path('A', 'a.md')] },
      }),
    ).resolves.toMatchObject({ ok: true, value: { rootPath: harness.path('A', 'a.md') } });
  });

  it('offers to exit after the idle time when no job runs', async () => {
    harness = new Harness();
    start();
    expect(main.idleNotices()).toBe(0);
    await main.waitFor((m) => m.type === 'idle');
    expect(main.idleNotices()).toBe(1);
  });

  it('does not offer to exit while a job runs, and does once it ends', async () => {
    harness = new Harness();
    harness.write('메모.md', '분기 예산 회의 메모');
    const embedder = new GatedEmbedder(harness.embedder);
    start(embedder);

    await main.call({ method: 'include', path: harness.root });
    await main.waitFor((m) => m.type === 'event' && m.event.type === 'document-started');
    // The job is held in embedding for several idle periods.
    await sleep(IDLE_MS * 4);
    expect(main.idleNotices()).toBe(0);

    embedder.release();
    await main.waitFor((m) => m.type === 'event' && m.event.type === 'published');
    expect(main.idleNotices()).toBe(0);
    await main.waitFor((m) => m.type === 'idle');
  });

  it('does not offer to exit while a job waits for the large folder confirmation', async () => {
    harness = new Harness();
    for (let i = 0; i < 3; i++) harness.write(`큰 폴더/${String(i)}.md`, `문서 ${String(i)}`);
    main = new FakeMain();
    startHost({
      port: main.port,
      store: harness.store,
      embedder: harness.embedder,
      idleMs: IDLE_MS,
      exit: () => {
        main.exits += 1;
      },
      confirmationThreshold: 2,
    });

    const result = await main.call({ method: 'include', path: harness.path('큰 폴더') });
    const jobId = (result as { value: IndexJob }).value.id;
    await main.waitFor((m) => m.type === 'event' && m.event.type === 'confirmation-required');
    await sleep(IDLE_MS * 3);
    expect(main.idleNotices()).toBe(0);

    await expect(main.call({ method: 'confirmJob', jobId })).resolves.toMatchObject({
      ok: true,
      value: { id: jobId, status: 'running' },
    });
    await main.waitFor((m) => m.type === 'event' && m.event.type === 'published');
  });

  it('exits when main sends shutdown and stops offering to exit', async () => {
    harness = new Harness();
    start();
    main.send({ type: 'shutdown' });
    expect(main.exits).toBe(1);
    await sleep(IDLE_MS * 2);
    expect(main.idleNotices()).toBe(0);
  });
});
