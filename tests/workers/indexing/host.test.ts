import { afterEach, describe, expect, it } from 'vitest';
import type { Source } from '../../../src/shared/assistant';
import type { FileId } from '../../../src/shared/files';
import type { Result } from '../../../src/shared/result';
import type { IndexEvent, IndexJob } from '../../../src/shared/search-scope';
import type { AnswerModel } from '../../../src/workers/indexing/answer-model';
import type { Embedder } from '../../../src/workers/indexing/embedder';
import { startHost } from '../../../src/workers/indexing/host';
import { ModelNotInstalledError } from '../../../src/workers/indexing/llama-embedder';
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

/** Writes a fixed answer in two pieces, or fails as a missing model when `missing` is set. */
class FakeAnswerModel implements AnswerModel {
  missing = false;
  prepared = 0;

  prepare(): Promise<void> {
    this.prepared += 1;
    if (this.missing) return Promise.reject(new ModelNotInstalledError('/models/answer.gguf'));
    return Promise.resolve();
  }

  write(_prompt: unknown, onText: (text: string) => void): Promise<string> {
    if (this.missing) return Promise.reject(new ModelNotInstalledError('/models/answer.gguf'));
    onText('체크인은 ');
    onText('오후 3시예요.');
    return Promise.resolve('체크인은 오후 3시예요.');
  }

  dispose(): Promise<void> {
    return Promise.resolve();
  }
}

const IDLE_MS = 100;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let harness: Harness;
let main: FakeMain;
let answerModel: FakeAnswerModel;

function start(embedder: Embedder = harness.embedder) {
  main = new FakeMain();
  answerModel = new FakeAnswerModel();
  startHost({
    port: main.port,
    store: harness.store,
    embedder,
    answerModel,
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
  await harness.close();
});

describe('the indexing worker host', () => {
  it('searches published documents below the given folders for a question', async () => {
    harness = new Harness();
    const memo = harness.write('여행/메모.md', '제주 숙소 체크인은 오후 세 시부터다.');
    harness.write('업무/회의.md', '예산 회의');
    start();
    await main.call({ method: 'include', path: harness.root });
    await main.waitFor((m) => m.type === 'event' && m.event.type === 'published');

    const result = await main.call({
      method: 'search',
      question: '제주 숙소 체크인은 몇 시야?',
      terms: ['제주', '숙소', '체크인'],
      within: [harness.path('여행')],
      attachedFiles: [],
    });

    expect(result).toMatchObject({
      ok: true,
      value: { hits: [{ path: memo }], attachedLeads: [] },
    });
  });

  it('streams the answer text with the request id, then answers with the whole text', async () => {
    harness = new Harness();
    start();

    const result = await main.call({ method: 'answer', prompt: { system: '지침', user: '질문' } });

    expect(result).toEqual({ ok: true, value: '체크인은 오후 3시예요.' });
    const response = main.received.find((m) => m.type === 'response');
    const texts = main.received.filter((m) => m.type === 'answer-text');
    expect(texts).toEqual([
      { type: 'answer-text', id: (response as { id: number }).id, text: '체크인은 ' },
      { type: 'answer-text', id: (response as { id: number }).id, text: '오후 3시예요.' },
    ]);
    expect(main.received.indexOf(response as FromWorker)).toBeGreaterThan(
      main.received.indexOf(texts[1] as FromWorker),
    );
  });

  it('reports a missing model as model-not-installed', async () => {
    harness = new Harness();
    start();
    answerModel.missing = true;

    const result = await main.call({ method: 'answer', prompt: { system: '', user: '' } });

    expect(result).toMatchObject({ ok: false, error: { code: 'model-not-installed' } });
  });

  it('loads the answer model on prepareAnswer, and reports a missing one', async () => {
    harness = new Harness();
    start();

    expect(await main.call({ method: 'prepareAnswer' })).toEqual({ ok: true, value: null });
    expect(answerModel.prepared).toBe(1);

    answerModel.missing = true;
    expect(await main.call({ method: 'prepareAnswer' })).toMatchObject({
      ok: false,
      error: { code: 'model-not-installed' },
    });
  });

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
      answerModel: new FakeAnswerModel(),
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

  it('saves and reads conversations in the index database, following FileId changes (AIF-39)', async () => {
    harness = new Harness();
    start();
    const source: Source = {
      number: 1,
      fileId: 'old-id' as FileId,
      path: '/문서/메모.md',
      name: '메모.md',
      relativeFolder: [],
      matchedIn: 'name',
      matchedTerms: ['메모'],
      attached: false,
    };
    harness.store.recordFileIdChange('old-id', 'new-id');

    const saved = await main.call({
      method: 'saveQuestion',
      record: {
        question: '메모 어디 있어?',
        askedAt: '2026-12-17T09:00:00.000Z',
        attachedNames: [],
        title: '메모 어디 있어',
        rootPath: '/문서',
      },
    });
    if (!saved.ok) throw new Error('saveQuestion failed');
    const { conversationId, turnId } = saved.value as { conversationId: string; turnId: number };
    await expect(
      main.call({ method: 'saveAnswer', turnId, answer: '여기 있어요 [1].', sources: [source] }),
    ).resolves.toEqual({ ok: true, value: null });

    await expect(main.call({ method: 'conversationRoot', conversationId })).resolves.toEqual({
      ok: true,
      value: '/문서',
    });
    await expect(main.call({ method: 'conversations' })).resolves.toMatchObject({
      ok: true,
      value: [{ id: conversationId, title: '메모 어디 있어' }],
    });
    await expect(main.call({ method: 'conversation', conversationId })).resolves.toMatchObject({
      ok: true,
      value: {
        turns: [
          {
            status: 'answered',
            sources: [{ saved: source, currentFileId: 'new-id', indexedPath: undefined }],
          },
        ],
      },
    });
    await expect(
      main.call({ method: 'conversation', conversationId: 'no-such-conversation' }),
    ).resolves.toMatchObject({ ok: false, error: { code: 'not-found' } });
    await expect(
      main.call({
        method: 'saveQuestion',
        record: {
          question: 'x',
          askedAt: '2026-12-17T09:00:00.000Z',
          attachedNames: [],
          conversationId: 'no-such-conversation',
        },
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: 'not-found' } });
    // A turn is answered once: saving it again changes nothing.
    await expect(
      main.call({ method: 'saveAnswer', turnId, answer: '다른 답', sources: [] }),
    ).resolves.toMatchObject({ ok: false, error: { code: 'not-found' } });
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
