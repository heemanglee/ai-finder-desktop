import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi, type MockApiOptions } from '../../../src/preload/mock';
import type { IndexEvent } from '../../../src/shared/search-scope';
import { value } from './helpers';

const PROJECT = '/홈/ai-finder';
const TRAVEL = '/홈/여행';

function setup(options?: MockApiOptions) {
  const api = createMockApi(options);
  const events: IndexEvent[] = [];
  api.searchScope.onEvent((event) => events.push(event));
  const states = async (paths: string[]) => value(await api.searchScope.itemStates(paths));
  return { api, events, states };
}

describe('mock preload search scope', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-06T10:00:00+09:00') });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts with ai-finder included and its documents and folders marked', async () => {
    const { api, states } = setup();

    expect(value(await api.searchScope.includedItems())).toEqual([
      { path: PROJECT, excludedPaths: [] },
    ]);
    expect(
      await states([
        `${PROJECT}/desktop`,
        `${PROJECT}/docs`,
        `${PROJECT}/AGENTS.md`,
        `${PROJECT}/CLAUDE.md`,
        `${PROJECT}/README.md`,
        TRAVEL,
        `${PROJECT}/docs/prototypes/finder/finder.js`,
      ]),
    ).toEqual({
      [`${PROJECT}/desktop`]: { state: 'indexed' },
      [`${PROJECT}/docs`]: { state: 'indexed' },
      [`${PROJECT}/AGENTS.md`]: { state: 'indexed' },
      [`${PROJECT}/CLAUDE.md`]: { state: 'indexed' },
      [`${PROJECT}/README.md`]: { state: 'indexed' },
      [TRAVEL]: null,
      [`${PROJECT}/docs/prototypes/finder/finder.js`]: null,
    });
    expect(value(await api.searchScope.jobs())).toEqual([]);
  });

  it('includes the travel folder with the prototype timings: scan 400 ms, then 600 ms per document', async () => {
    const { api, events, states } = setup();
    const docs = ['숙소 주변 맛집.md', '여행 준비물.txt', '제주 숙소 예약 확인서.pdf'].map(
      (name) => `${TRAVEL}/${name}`,
    );
    const scanned = `${TRAVEL}/항공권 영수증.pdf`;

    const job = value(await api.searchScope.include(TRAVEL));
    expect(job).toMatchObject({ rootPath: TRAVEL, status: 'scanning' });
    expect(value(await api.searchScope.includedItems()).map((item) => item.path)).toEqual([
      PROJECT,
      TRAVEL,
    ]);
    expect(await states([TRAVEL])).toEqual({ [TRAVEL]: { state: 'busy' } });

    // After one second the first document is done and the second is being read, as in 25-indexing.png.
    await vi.advanceTimersByTimeAsync(1000);
    const [running] = value(await api.searchScope.jobs());
    expect(running).toMatchObject({
      status: 'running',
      total: 3,
      done: 1,
      currentPath: docs[1],
      other: 1,
      skipped: [{ path: scanned, reason: 'no-text-layer' }],
    });
    expect(await states([...docs, scanned])).toEqual({
      [docs[0] as string]: { state: 'processed' },
      [docs[1] as string]: { state: 'busy' },
      [docs[2] as string]: { state: 'queued' },
      [scanned]: { state: 'failed', reason: 'no-text-layer' },
    });

    await vi.advanceTimersByTimeAsync(2000);
    expect(events.map((event) => event.type)).toEqual([
      'job-queued',
      'scan-started',
      'scan-finished',
      'document-started',
      'document-finished',
      'document-started',
      'document-finished',
      'document-started',
      'document-finished',
      'published',
    ]);
    expect(events.filter((event) => event.type === 'document-started').map((e) => e.path)).toEqual(
      docs,
    );
    expect(value(await api.searchScope.jobs())[0]).toMatchObject({ status: 'done', done: 3 });
    expect(await states([TRAVEL, ...docs, scanned])).toEqual({
      [TRAVEL]: { state: 'indexed' },
      [docs[0] as string]: { state: 'indexed' },
      [docs[1] as string]: { state: 'indexed' },
      [docs[2] as string]: { state: 'indexed' },
      [scanned]: { state: 'failed', reason: 'no-text-layer' },
    });
  });

  it('processes nothing again when the included folder has not changed', async () => {
    const { api } = setup();
    value(await api.searchScope.include(TRAVEL));
    await vi.advanceTimersByTimeAsync(3000);

    value(await api.searchScope.include(TRAVEL));
    await vi.advanceTimersByTimeAsync(400);

    expect(value(await api.searchScope.jobs())[0]).toMatchObject({ status: 'done', total: 0 });
  });

  it('runs jobs one at a time in the order they were requested', async () => {
    const { api } = setup();

    const first = value(await api.searchScope.include(TRAVEL));
    const second = value(await api.searchScope.refresh());

    expect(second).toMatchObject({ status: 'waiting', rootPath: null });
    // The first job publishes at 400 + 3 × 600 ms, and only then does the refresh start scanning.
    await vi.advanceTimersByTimeAsync(2199);
    expect(value(await api.searchScope.jobs()).map((job) => job.status)).toEqual([
      'waiting',
      'running',
    ]);
    await vi.advanceTimersByTimeAsync(1);
    expect(value(await api.searchScope.jobs()).map((job) => [job.id, job.status])).toEqual([
      [second.id, 'scanning'],
      [first.id, 'done'],
    ]);
  });

  it('keeps the previous index when a job is cancelled', async () => {
    const { api, events, states } = setup();
    const job = value(await api.searchScope.include(TRAVEL));
    await vi.advanceTimersByTimeAsync(1000);

    value(await api.searchScope.cancelJob(job.id));
    await vi.advanceTimersByTimeAsync(5000);

    expect(events.at(-1)).toEqual({ type: 'cancelled', jobId: job.id });
    expect(events.some((event) => event.type === 'published')).toBe(false);
    expect(await states([`${TRAVEL}/여행 준비물.txt`])).toEqual({
      [`${TRAVEL}/여행 준비물.txt`]: null,
    });
  });

  it('waits for confirmation above the threshold, then processes after confirmJob', async () => {
    const { api, events } = setup({ confirmationThreshold: 2 });
    const job = value(await api.searchScope.include(TRAVEL));
    const later = value(await api.searchScope.refresh());

    await vi.advanceTimersByTimeAsync(400);
    expect(events.at(-1)).toEqual({ type: 'confirmation-required', jobId: job.id, total: 3 });
    expect(value(await api.searchScope.jobs()).map((j) => j.status)).toEqual([
      'waiting',
      'awaiting-confirmation',
    ]);
    // Nothing moves while the job waits, and the later job does not start.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(value(await api.searchScope.jobs())[0]).toMatchObject({
      id: later.id,
      status: 'waiting',
    });

    expect(value(await api.searchScope.confirmJob(job.id))).toMatchObject({ status: 'running' });
    await vi.advanceTimersByTimeAsync(1800);
    expect(events.filter((event) => event.type === 'published')).toEqual([
      { type: 'published', jobId: job.id, indexVersion: 2 },
    ]);
  });

  it('removes the newly included item when the confirmation is cancelled', async () => {
    const { api } = setup({ confirmationThreshold: 2 });
    const job = value(await api.searchScope.include(TRAVEL));
    await vi.advanceTimersByTimeAsync(400);

    value(await api.searchScope.cancelJob(job.id));

    expect(value(await api.searchScope.includedItems()).map((item) => item.path)).toEqual([
      PROJECT,
    ]);
    expect(await api.searchScope.confirmJob(job.id)).toMatchObject({
      ok: false,
      error: { code: 'cancelled' },
    });
    expect(await api.searchScope.confirmJob('job-404')).toMatchObject({
      ok: false,
      error: { code: 'not-found' },
    });
  });

  it('does not ask for confirmation when refreshing the existing search scope', async () => {
    const { api, events } = setup({ confirmationThreshold: 0 });

    value(
      await api.files.writeText({
        ...value(await api.files.readText(`${PROJECT}/AGENTS.md`)),
        text: '바뀐 지침',
      }),
    );
    value(await api.searchScope.refresh());
    await vi.advanceTimersByTimeAsync(400);

    expect(events.some((event) => event.type === 'confirmation-required')).toBe(false);
    expect(value(await api.searchScope.jobs())[0]?.status).not.toBe('awaiting-confirmation');
  });

  it('skips a document that cannot be read now and keeps its published text', async () => {
    const unavailable = `${PROJECT}/README.md`;
    const { api, events, states } = setup({ temporarilyUnavailable: [unavailable] });

    value(await api.searchScope.refresh());
    await vi.advanceTimersByTimeAsync(1000);

    // The scan skips it, as the prototype does, so nothing is processed again.
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'scan-finished',
        total: 0,
        skipped: expect.arrayContaining([
          expect.objectContaining({ path: unavailable, reason: 'temporarily-unavailable' }),
        ]) as unknown,
      }),
    );
    expect(value(await api.searchScope.jobs())[0]).toMatchObject({
      status: 'done',
      skipped: expect.arrayContaining([
        expect.objectContaining({ path: unavailable, reason: 'temporarily-unavailable' }),
      ]) as unknown,
    });
    expect(await states([unavailable])).toEqual({
      [unavailable]: { state: 'failed', reason: 'temporarily-unavailable' },
    });
    const ask = value(
      await api.assistant.ask({ rootPath: PROJECT, attachedPaths: [], question: 'ARM64 지원해?' }),
    );
    const answers: string[] = [];
    api.assistant.onEvent((event) => {
      if (event.type === 'sources' && event.requestId === ask.requestId) {
        answers.push(...event.sources.map((source) => source.name));
      }
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(answers).toEqual(['README.md']);
  });

  it('skips AGENTS.md as locked when refreshed and keeps it searchable, as in 32-temporary-skip.png', async () => {
    const { api, states } = setup();
    const agents = `${PROJECT}/AGENTS.md`;

    value(await api.searchScope.refresh());
    await vi.advanceTimersByTimeAsync(1000);

    expect(value(await api.searchScope.jobs())[0]).toMatchObject({
      status: 'done',
      total: 0,
      other: 4,
      skipped: [expect.objectContaining({ path: agents, reason: 'temporarily-unavailable' })],
    });
    expect(await states([agents])).toEqual({
      [agents]: { state: 'failed', reason: 'temporarily-unavailable' },
    });
  });

  it('asks to confirm 2,400 documents for 자료 보관함 and processes only its one sample document', async () => {
    const { api, events } = setup();
    const archive = '/홈/자료 보관함';

    const job = value(await api.searchScope.include(archive));
    await vi.advanceTimersByTimeAsync(400);

    expect(events.at(-1)).toEqual({ type: 'confirmation-required', jobId: job.id, total: 2400 });
    expect(value(await api.searchScope.jobs())[0]).toMatchObject({
      status: 'awaiting-confirmation',
      total: 2400,
    });
    expect(value(await api.searchScope.confirmJob(job.id))).toMatchObject({
      status: 'running',
      total: 1,
    });
    await vi.advanceTimersByTimeAsync(600);
    expect(value(await api.searchScope.jobs())[0]).toMatchObject({ status: 'done', total: 1 });

    // A refresh later counts only what it processes and asks nothing.
    value(await api.searchScope.refresh());
    await vi.advanceTimersByTimeAsync(400);
    expect(value(await api.searchScope.jobs())[0]).toMatchObject({ status: 'done', total: 0 });
  });

  it('excludes a file inside an included folder and lists it under that folder', async () => {
    const { api, states } = setup();

    value(await api.searchScope.exclude(`${PROJECT}/CLAUDE.md`));

    expect(value(await api.searchScope.includedItems())).toEqual([
      { path: PROJECT, excludedPaths: [`${PROJECT}/CLAUDE.md`] },
    ]);
    expect(await states([`${PROJECT}/CLAUDE.md`, `${PROJECT}/AGENTS.md`])).toEqual({
      [`${PROJECT}/CLAUDE.md`]: null,
      [`${PROJECT}/AGENTS.md`]: { state: 'indexed' },
    });

    value(await api.searchScope.exclude(PROJECT));
    expect(value(await api.searchScope.includedItems())).toEqual([]);
  });

  it('refuses to include the trash or an item in it as invalid-input', async () => {
    const { api, events } = setup();
    value(await api.files.trash([`${PROJECT}/CLAUDE.md`]));

    for (const path of ['/휴지통', '/휴지통/CLAUDE.md']) {
      expect(await api.searchScope.include(path)).toMatchObject({
        ok: false,
        error: { code: 'invalid-input', path },
      });
    }
    await vi.advanceTimersByTimeAsync(1000);
    expect(events.filter((event) => event.type === 'scan-started')).toEqual([]);
    expect(value(await api.searchScope.includedItems())).toEqual([
      { path: PROJECT, excludedPaths: [] },
    ]);
  });
});
