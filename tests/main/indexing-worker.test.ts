import { afterEach, describe, expect, it, vi } from 'vitest';
import { IndexingWorker } from '../../src/main/indexing-worker';
import type { IndexEvent, IndexJob } from '../../src/shared/search-scope';
import { FakeProcess } from './fake-worker-process';

const job: IndexJob = {
  id: 'job-1',
  rootPath: '/docs',
  status: 'waiting',
  total: 0,
  done: 0,
  currentPath: null,
  removed: 0,
  other: 0,
  skipped: [],
};

function setup() {
  const processes: FakeProcess[] = [];
  const worker = new IndexingWorker(() => {
    const child = new FakeProcess();
    processes.push(child);
    return child;
  });
  return { worker, processes };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the main-side indexing worker client', () => {
  it('starts the worker on the first request, not before', async () => {
    const { worker, processes } = setup();
    expect(processes).toHaveLength(0);

    const reply = worker.request({ method: 'include', path: '/docs' });
    expect(processes).toHaveLength(1);
    const child = processes[0] as FakeProcess;
    expect(child.sent).toEqual([{ type: 'request', id: 1, method: 'include', path: '/docs' }]);

    child.send({ type: 'response', id: 1, result: { ok: true, value: job } });
    await expect(reply).resolves.toEqual({ ok: true, value: job });
  });

  it('passes the streamed answer text of a request to its listener until it is answered', async () => {
    const { worker, processes } = setup();
    const texts: string[] = [];
    const prompt = { system: '지침', user: '질문' };
    const reply = worker.request({ method: 'answer', prompt }, (text) => texts.push(text));
    const child = processes[0] as FakeProcess;
    const id = child.lastRequestId();
    expect(child.sent).toEqual([{ type: 'request', id, method: 'answer', prompt }]);

    child.send({ type: 'answer-text', id, text: '체크인은 ' });
    child.send({ type: 'answer-text', id: id + 1, text: '다른 요청' });
    child.send({ type: 'answer-text', id, text: '오후 3시예요.' });
    child.send({ type: 'response', id, result: { ok: true, value: '체크인은 오후 3시예요.' } });
    child.send({ type: 'answer-text', id, text: '늦게 온 글' });

    await expect(reply).resolves.toEqual({ ok: true, value: '체크인은 오후 3시예요.' });
    expect(texts).toEqual(['체크인은 ', '오후 3시예요.']);
  });

  it('matches each response to its request by id', async () => {
    const { worker, processes } = setup();
    const first = worker.request({ method: 'refresh' });
    const second = worker.request({ method: 'cancelJob', jobId: 'job-1' });
    const child = processes[0] as FakeProcess;
    expect(processes).toHaveLength(1);

    child.send({ type: 'response', id: 2, result: { ok: true, value: null } });
    child.send({ type: 'response', id: 1, result: { ok: true, value: job } });
    await expect(first).resolves.toEqual({ ok: true, value: job });
    await expect(second).resolves.toEqual({ ok: true, value: null });
  });

  it('forwards progress events to every listener', () => {
    const { worker, processes } = setup();
    const a: IndexEvent[] = [];
    const b: IndexEvent[] = [];
    worker.onEvent((event) => a.push(event));
    worker.onEvent((event) => b.push(event));
    void worker.request({ method: 'refresh' });

    const event: IndexEvent = { type: 'scan-started', jobId: 'job-1' };
    (processes[0] as FakeProcess).send({ type: 'event', event });
    expect(a).toEqual([event]);
    expect(b).toEqual([event]);
  });

  it('shuts an idle worker down and starts a new one for the next request', async () => {
    const { worker, processes } = setup();
    const exits: boolean[] = [];
    worker.onExit((expected) => exits.push(expected));
    const reply = worker.request({ method: 'refresh' });
    const first = processes[0] as FakeProcess;
    first.send({ type: 'response', id: 1, result: { ok: true, value: job } });
    await reply;

    first.send({ type: 'idle' });
    expect(first.sent.at(-1)).toEqual({ type: 'shutdown' });
    first.exit(0);
    expect(exits).toEqual([true]);

    void worker.request({ method: 'refresh' });
    expect(processes).toHaveLength(2);
    expect((processes[1] as FakeProcess).sent).toEqual([
      { type: 'request', id: 2, method: 'refresh' },
    ]);
  });

  it('keeps the worker up when a request is in flight as the idle notice arrives', () => {
    const { worker, processes } = setup();
    void worker.request({ method: 'refresh' });
    const child = processes[0] as FakeProcess;

    child.send({ type: 'idle' });
    expect(child.sent.some((message) => message.type === 'shutdown')).toBe(false);

    void worker.request({ method: 'refresh' });
    expect(processes).toHaveLength(1);
  });

  it('sends a new request to a new worker while the old one is still exiting', () => {
    const { worker, processes } = setup();
    void worker.request({ method: 'refresh' });
    const old = processes[0] as FakeProcess;
    old.send({ type: 'response', id: 1, result: { ok: true, value: job } });
    old.send({ type: 'idle' });

    void worker.request({ method: 'refresh' });
    expect(processes).toHaveLength(2);
    // The old worker's late exit does not retire the new one.
    old.exit(0);
    void worker.request({ method: 'refresh' });
    expect(processes).toHaveLength(2);
    expect((processes[1] as FakeProcess).sent).toHaveLength(2);
  });

  it('answers requests in flight with an internal error when the worker crashes', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { worker, processes } = setup();
    const exits: boolean[] = [];
    worker.onExit((expected) => exits.push(expected));
    const reply = worker.request({ method: 'include', path: '/docs' });

    (processes[0] as FakeProcess).exit(1);
    await expect(reply).resolves.toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(exits).toEqual([false]);

    // The next request starts a fresh worker.
    void worker.request({ method: 'refresh' });
    expect(processes).toHaveLength(2);
  });

  it('asks the worker to exit on quit and kills it if it does not exit in time', () => {
    vi.useFakeTimers();
    const { worker, processes } = setup();
    void worker.request({ method: 'refresh' });
    const child = processes[0] as FakeProcess;

    worker.stop();
    expect(child.sent.at(-1)).toEqual({ type: 'shutdown' });
    vi.advanceTimersByTime(1999);
    expect(child.killed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(child.killed).toBe(true);
  });

  it('does not kill a worker that exits on its own after the quit message', () => {
    vi.useFakeTimers();
    const { worker, processes } = setup();
    void worker.request({ method: 'refresh' });
    const child = processes[0] as FakeProcess;

    worker.stop();
    child.exit(0);
    vi.advanceTimersByTime(5000);
    expect(child.killed).toBe(false);
  });

  it('fails requests after quit without starting a worker', async () => {
    const { worker, processes } = setup();
    void worker.request({ method: 'refresh' });
    worker.stop();

    await expect(worker.request({ method: 'conversations' })).resolves.toMatchObject({
      ok: false,
      error: { code: 'internal' },
    });
    expect(processes).toHaveLength(1);
  });

  it('does nothing on quit when no worker is running', () => {
    const { worker, processes } = setup();
    worker.stop();
    expect(processes).toHaveLength(0);
  });
});
