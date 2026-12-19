import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../../../src/preload/mock';
import type { ModelName, ModelStatus } from '../../../src/shared/assistant';
import { value } from './helpers';

// The mock preload's scenario queries `models=missing` and `download=fail` (preload
// API "mock preload와 시나리오 쿼리", AIF-45): the download simulation the reference
// images 33~36 are taken with, and the order of the checks of `include`.

const EMBEDDING = 634_554_272;
const ANSWER = 3_032_091_584;
const TOTAL = EMBEDDING + ANSWER;
const TICK = Math.ceil(TOTAL / 100);
const PROJECT = '/홈/ai-finder';
const TRAVEL = '/홈/여행';

function setup(options: Parameters<typeof createMockApi>[0]) {
  const api = createMockApi(options);
  const sent: Record<ModelName, ModelStatus>[] = [];
  api.models.onStatus((status) => sent.push(status));
  return { api, sent };
}

describe('mock preload models', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-06T10:00:00+09:00') });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts ready with the sample search scope when no query is given', async () => {
    const api = createMockApi();
    expect(value(await api.models.status())).toEqual({
      embedding: { state: 'ready', totalBytes: EMBEDDING },
      answer: { state: 'ready', totalBytes: ANSWER },
    });
    expect(value(await api.searchScope.includedItems()).map((item) => item.path)).toEqual([
      PROJECT,
    ]);
  });

  it('starts with nothing in the search scope before the models are downloaded', async () => {
    const api = createMockApi({ models: 'missing' });
    expect(value(await api.searchScope.includedItems())).toEqual([]);
    expect(value(await api.searchScope.itemStates([PROJECT, `${PROJECT}/AGENTS.md`]))).toEqual({
      [PROJECT]: null,
      [`${PROJECT}/AGENTS.md`]: null,
    });
  });

  it('downloads 1% of both files every 100 ms, the embedding model first', async () => {
    const { api, sent } = setup({ models: 'missing' });
    value(await api.models.install());
    // The download starts at once.
    expect(sent.at(-1)).toEqual({
      embedding: { state: 'downloading', receivedBytes: 0, totalBytes: EMBEDDING },
      answer: { state: 'missing', totalBytes: ANSWER },
    });

    await vi.advanceTimersByTimeAsync(1000);
    expect(sent.at(-1)).toEqual({
      embedding: { state: 'downloading', receivedBytes: 10 * TICK, totalBytes: EMBEDDING },
      answer: { state: 'missing', totalBytes: ANSWER },
    });

    // Reference image 34: 30% three seconds after the button.
    await vi.advanceTimersByTimeAsync(2000);
    expect(value(await api.models.status())).toEqual({
      embedding: { state: 'ready', totalBytes: EMBEDDING },
      answer: { state: 'downloading', receivedBytes: 30 * TICK - EMBEDDING, totalBytes: ANSWER },
    });

    await vi.advanceTimersByTimeAsync(7000);
    expect(sent.at(-1)).toEqual({
      embedding: { state: 'ready', totalBytes: EMBEDDING },
      answer: { state: 'ready', totalBytes: ANSWER },
    });
    // Nothing is left running.
    const count = sent.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toHaveLength(count);
  });

  it('lets include work once the embedding model is ready, before the answer model', async () => {
    const { api } = setup({ models: 'missing' });
    value(await api.models.install());
    await vi.advanceTimersByTimeAsync(1700);
    expect(await api.searchScope.include(TRAVEL)).toMatchObject({
      ok: false,
      error: { code: 'model-not-installed' },
    });
    await vi.advanceTimersByTimeAsync(100);
    expect((await api.searchScope.include(TRAVEL)).ok).toBe(true);
    expect(
      await api.assistant.ask({ rootPath: PROJECT, attachedPaths: [], question: '질문' }),
    ).toMatchObject({ ok: false, error: { code: 'model-not-installed' } });
  });

  it('ignores install while downloading and once ready', async () => {
    const { api, sent } = setup({ models: 'missing' });
    value(await api.models.install());
    value(await api.models.install());
    await vi.advanceTimersByTimeAsync(100);
    // A second install would have doubled the progress.
    expect(sent.at(-1)?.embedding).toEqual({
      state: 'downloading',
      receivedBytes: TICK,
      totalBytes: EMBEDDING,
    });
    await vi.advanceTimersByTimeAsync(10_000);
    const count = sent.length;
    value(await api.models.install());
    expect(sent).toHaveLength(count);
  });

  it('stops once at 40% with download=fail, and resumes from there', async () => {
    const { api, sent } = setup({ models: 'missing', downloadFails: true });
    value(await api.models.install());
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent.at(-1)).toEqual({
      embedding: { state: 'ready', totalBytes: EMBEDDING },
      answer: { state: 'interrupted', receivedBytes: 40 * TICK - EMBEDDING, totalBytes: ANSWER },
    });

    value(await api.models.install());
    await vi.advanceTimersByTimeAsync(100);
    expect(sent.at(-1)?.answer).toEqual({
      state: 'downloading',
      receivedBytes: 41 * TICK - EMBEDDING,
      totalBytes: ANSWER,
    });
    // It does not stop again.
    await vi.advanceTimersByTimeAsync(6000);
    expect(sent.at(-1)?.answer).toEqual({ state: 'ready', totalBytes: ANSWER });
  });

  it('checks the input before the model, and the model before the item', async () => {
    const api = createMockApi({ models: 'missing', denied: ['여행'] });
    // An item in the trash is invalid input, whatever the models.
    expect(await api.searchScope.include('/휴지통/옛 메모.txt')).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    // A blocked item reports the missing model first, as main does.
    expect(await api.searchScope.include(TRAVEL)).toMatchObject({
      ok: false,
      error: { code: 'model-not-installed' },
    });
    expect(await api.searchScope.include('/홈/없는 폴더')).toMatchObject({
      ok: false,
      error: { code: 'model-not-installed' },
    });
  });
});
