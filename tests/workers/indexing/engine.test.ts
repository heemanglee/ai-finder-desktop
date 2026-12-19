import { chmodSync, copyFileSync, readFileSync, renameSync, rmSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { IndexEvent } from '../../../src/shared/search-scope';
import { CONFIRMATION_THRESHOLD, EngineError } from '../../../src/workers/indexing/engine';
import { nodeFileSystem, type FileSystem } from '../../../src/workers/indexing/file-system';
import { Harness } from './engine-helpers';
import { REAL_FILES_TIMEOUT_MS } from '../../real-files-timeout';

vi.setConfig({ testTimeout: REAL_FILES_TIMEOUT_MS, hookTimeout: REAL_FILES_TIMEOUT_MS });

const scannedPdf = readFileSync(join(import.meta.dirname, '../../fixtures/pdf/image-only.pdf'));

let harness: Harness;

// The first pdfjs import takes about 7 s on Windows CI runners, longer than a
// test's 5 s limit. Load it once here; the engine's own import reuses it.
beforeAll(async () => {
  await import('pdfjs-dist/legacy/build/pdf.mjs');
}, 60_000);

afterEach(async () => {
  await harness.close();
});

const types = (events: IndexEvent[]) => events.map((e) => e.type);

async function includeAndWait(path: string) {
  const job = await harness.engine.include(path);
  return { job, end: await harness.settled(job.id) };
}

async function refreshAndWait() {
  const job = harness.engine.refresh();
  return { job, end: await harness.settled(job.id) };
}

function scanFinished(jobId: string) {
  return harness
    .eventsOf(jobId)
    .find((e): e is Extract<IndexEvent, { type: 'scan-finished' }> => e.type === 'scan-finished');
}

describe('the prototype scenario: include, progress, done, request again, cancel', () => {
  it('includes a folder, reports each document, and publishes one version at the end', async () => {
    harness = new Harness();
    harness.write(
      '여행/제주 예약 확인서.md',
      '# 예약 확인\n\n체크인은 오후 3시, 체크아웃은 오전 11시입니다.',
    );
    harness.write('여행/준비물.txt', '여권, 충전기, 우산');
    harness.write('업무/2025/회의록.md', '분기 예산 회의록: 마케팅 비용 확정');
    harness.write('업무/스캔.pdf', scannedPdf);
    harness.write('사진.png', 'not text');
    harness.write('.git/HEAD.md', '숨김 폴더는 건너뛴다');

    const versions: number[] = [];
    harness.on((event) => {
      if (event.type === 'document-finished') versions.push(harness.store.indexVersion());
    });
    const { job, end } = await includeAndWait(harness.root);

    expect(['waiting', 'scanning']).toContain(job.status);
    expect(end).toMatchObject({ type: 'published', indexVersion: 1 });
    expect(types(harness.eventsOf(job.id))).toEqual([
      'job-queued',
      'scan-started',
      'scan-finished',
      // Documents in path order: 업무/2025/회의록.md, 업무/스캔.pdf, then the two under 여행.
      'document-started',
      'document-finished',
      'document-started',
      'document-skipped',
      'document-started',
      'document-finished',
      'document-started',
      'document-finished',
      'published',
    ]);
    expect(scanFinished(job.id)).toMatchObject({ total: 4, removed: 0, other: 1, skipped: [] });
    const skipped = harness.eventsOf(job.id).find((e) => e.type === 'document-skipped');
    expect(skipped).toMatchObject({ path: harness.path('업무/스캔.pdf'), reason: 'no-text-layer' });

    // Nothing was searchable while the job ran; everything appeared at once.
    expect(versions).toEqual([0, 0, 0]);
    expect(harness.found('체크인')).toEqual([harness.path('여행/제주 예약 확인서.md')]);
    expect(harness.found('건너뛴다')).toEqual([]);
    expect(harness.engine.jobs()[0]).toMatchObject({
      id: job.id,
      status: 'done',
      total: 4,
      done: 4,
      currentPath: null,
      other: 1,
      skipped: [{ path: harness.path('업무/스캔.pdf'), reason: 'no-text-layer' }],
    });
  });

  it('finds no changed documents when the same folder is requested again', async () => {
    harness = new Harness();
    harness.write('a.md', '첫 번째 문서');
    harness.write('b.txt', '두 번째 문서');
    harness.write('scan.pdf', scannedPdf);
    await includeAndWait(harness.root);
    const embedded = harness.embedder.texts.length;

    const { job, end } = await includeAndWait(harness.root);

    expect(types(harness.eventsOf(job.id))).toEqual([
      'job-queued',
      'scan-started',
      'scan-finished',
      'published',
    ]);
    // The scanned PDF is reported again without opening it.
    expect(scanFinished(job.id)).toMatchObject({
      total: 0,
      removed: 0,
      skipped: [{ path: harness.path('scan.pdf'), reason: 'no-text-layer' }],
    });
    expect(harness.embedder.texts.length).toBe(embedded);
    expect(end).toMatchObject({ type: 'published', indexVersion: 1 });
  });

  it('keeps the previous version when a job is cancelled midway', async () => {
    harness = new Harness();
    harness.write('a.md', '예전 내용 하나');
    harness.write('b.md', '예전 내용 둘');
    await includeAndWait(harness.root);

    harness.write('a.md', '새로운 내용 하나');
    harness.write('b.md', '새로운 내용 둘');
    harness.write('c.md', '새로 추가한 문서');
    harness.on((event) => {
      if (event.type === 'document-finished') harness.engine.cancel(event.jobId);
    });
    const { job, end } = await refreshAndWait();

    expect(end.type).toBe('cancelled');
    expect(harness.engine.jobs()[0]).toMatchObject({ id: job.id, status: 'cancelled', done: 1 });
    expect(harness.store.indexVersion()).toBe(1);
    expect(harness.found('예전 내용')).toEqual([harness.path('a.md'), harness.path('b.md')]);
    expect(harness.found('새로운')).toEqual([]);
    expect(harness.found('추가한')).toEqual([]);
    expect(harness.store.counts().staged).toBe(0);
  });
});

describe('refreshing after changes', () => {
  it('processes only added and changed documents and removes deleted ones', async () => {
    harness = new Harness();
    harness.write('keep.md', '그대로 둔 문서');
    harness.write('edit.md', '고치기 전 문장');
    harness.write('delete.md', '지울 문서');
    await includeAndWait(harness.root);
    harness.embedder.texts = [];

    harness.write('edit.md', '고친 뒤의 문장');
    harness.write('new.md', '새로 만든 문서');
    unlinkSync(harness.path('delete.md'));
    const { job } = await refreshAndWait();

    expect(scanFinished(job.id)).toMatchObject({ total: 2, removed: 1 });
    expect(harness.embedder.texts).toEqual(['고친 뒤의 문장', '새로 만든 문서']);
    expect(harness.found('문장')).toEqual([harness.path('edit.md')]);
    expect(harness.found('고치기')).toEqual([]);
    expect(harness.found('문서')).toEqual([harness.path('keep.md'), harness.path('new.md')]);
  });

  it('does not process a file saved again with the same text', async () => {
    harness = new Harness();
    harness.write('a.md', '같은 내용');
    await includeAndWait(harness.root);
    harness.embedder.texts = [];

    // A new modification time with the same bytes.
    const later = new Date(Date.now() + 5000);
    const { utimesSync } = await import('node:fs');
    utimesSync(harness.path('a.md'), later, later);
    const first = await refreshAndWait();
    const second = await refreshAndWait();

    expect(scanFinished(first.job.id)).toMatchObject({ total: 0 });
    expect(scanFinished(second.job.id)).toMatchObject({ total: 0 });
    expect(harness.embedder.texts).toEqual([]);
  });

  it('skips paths excluded inside an included folder', async () => {
    harness = new Harness();
    harness.write('a.md', '포함된 메모');
    harness.write('private/b.md', '제외한 메모');
    harness.store.includeScope(harness.root);
    harness.store.excludeScope(harness.path('private'));
    await refreshAndWait();

    expect(harness.found('메모')).toEqual([harness.path('a.md')]);
  });
});

describe('the large folder confirmation', () => {
  function writeDocuments(folder: string, count: number) {
    for (let i = 0; i < count; i++)
      harness.write(`${folder}/doc-${String(i)}.txt`, `문서 ${String(i)}`);
  }

  it(`waits for confirmation when a new item has more than ${String(CONFIRMATION_THRESHOLD)} documents, then processes it`, async () => {
    harness = new Harness();
    writeDocuments('big', CONFIRMATION_THRESHOLD + 1);
    const big = harness.path('big');

    const job = await harness.engine.include(big);
    const asked = await harness.next('confirmation-required', job.id);
    expect(asked).toEqual({
      type: 'confirmation-required',
      jobId: job.id,
      total: CONFIRMATION_THRESHOLD + 1,
    });
    expect(harness.engine.jobs()[0]?.status).toBe('awaiting-confirmation');
    expect(harness.eventsOf(job.id).some((e) => e.type === 'document-started')).toBe(false);

    const confirmed = harness.engine.confirm(job.id);
    expect(confirmed.status).toBe('running');
    expect(await harness.settled(job.id)).toMatchObject({ type: 'published' });
    expect(harness.store.counts().files).toBe(CONFIRMATION_THRESHOLD + 1);
    expect(harness.store.scopeEntries()).toEqual([{ path: big, kind: 'include' }]);
  }, 60_000);

  it('cancelling the confirmation cancels the job and takes the item out of the search scope', async () => {
    harness = new Harness();
    writeDocuments('big', CONFIRMATION_THRESHOLD + 1);
    harness.write('small/a.md', '작은 폴더 문서');
    harness.store.includeScope(harness.path('small'));

    const job = await harness.engine.include(harness.path('big'));
    await harness.next('confirmation-required', job.id);
    // A later request waits behind the job awaiting confirmation.
    const later = harness.engine.refresh();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(harness.engine.jobs().find((j) => j.id === later.id)?.status).toBe('waiting');

    harness.engine.cancel(job.id);
    expect(await harness.settled(job.id)).toMatchObject({ type: 'cancelled' });
    expect(harness.store.scopeEntries()).toEqual([
      { path: harness.path('small'), kind: 'include' },
    ]);
    expect(() => harness.engine.confirm(job.id)).toThrow(EngineError);

    await harness.settled(later.id);
    expect(harness.found('문서')).toEqual([harness.path('small/a.md')]);
    expect(harness.store.counts().files).toBe(1);
  });

  it(`does not ask for ${String(CONFIRMATION_THRESHOLD)} documents or fewer`, async () => {
    harness = new Harness();
    writeDocuments('edge', CONFIRMATION_THRESHOLD);
    const { job, end } = await includeAndWait(harness.path('edge'));
    expect(end.type).toBe('published');
    expect(types(harness.eventsOf(job.id))).not.toContain('confirmation-required');
  }, 60_000);

  it('does not ask when refreshing items already in the search scope', async () => {
    harness = new Harness({ confirmationThreshold: 2 });
    writeDocuments('docs', 3);
    const first = await harness.engine.include(harness.path('docs'));
    await harness.next('confirmation-required', first.id);
    harness.engine.confirm(first.id);
    await harness.settled(first.id);

    writeDocuments('docs/more', 3);
    const again = await includeAndWait(harness.path('docs'));
    const refreshed = await refreshAndWait();
    for (const { job } of [again, refreshed])
      expect(types(harness.eventsOf(job.id))).not.toContain('confirmation-required');
    expect(harness.store.counts().files).toBe(6);
  });

  it('reports a missing job and a job that is not awaiting confirmation', async () => {
    harness = new Harness();
    harness.write('a.md', '문서');
    const { job } = await includeAndWait(harness.root);
    expect(() => harness.engine.confirm('no-such-job')).toThrow(
      expect.objectContaining({ code: 'not-found' }),
    );
    expect(() => harness.engine.confirm(job.id)).toThrow(
      expect.objectContaining({ code: 'cancelled' }),
    );
  });

  it('leaves the item out of the search scope when the app stops during confirmation', async () => {
    harness = new Harness({ confirmationThreshold: 1 });
    writeDocuments('docs', 2);
    const job = await harness.engine.include(harness.path('docs'));
    await harness.next('confirmation-required', job.id);

    harness.restart();

    expect(harness.store.scopeEntries()).toEqual([]);
    expect(harness.store.pendingIncludes()).toEqual([]);
  });
});

describe('including a parent folder keeps the exclusions under it', () => {
  /**
   * `A/B` is in the search scope with `A/B/C` excluded. Including the parent
   * `A` drops no exclusion under it, whether the job passes the confirmation
   * step, is cancelled, fails, or the app restarts (MVP spec, "포함과 제외가
   * 겹칠 때").
   */
  async function setUp() {
    harness = new Harness({ confirmationThreshold: 1 });
    // Two new documents in `A`, so including it asks for confirmation.
    harness.write('A/next.md', '다음 문서');
    harness.write('A/top.md', '상위 문서');
    harness.write('A/B/open.md', '공개 문서');
    harness.write('A/B/C/secret.md', '비밀 문서');
    harness.store.includeScope(harness.path('A', 'B'));
    harness.store.excludeScope(harness.path('A', 'B', 'C'));
    await refreshAndWait();
    const before = harness.store.scopeEntries();
    expect(before).toEqual([
      { path: harness.path('A', 'B'), kind: 'include' },
      { path: harness.path('A', 'B', 'C'), kind: 'exclude' },
    ]);
    expect(harness.found('문서')).toEqual([harness.path('A', 'B', 'open.md')]);
    return before;
  }

  /** `A/B/C` is still excluded, also after a refresh, and its document is not searchable. */
  async function expectExclusionKept() {
    expect(harness.store.scopeEntries()).toContainEqual({
      path: harness.path('A', 'B', 'C'),
      kind: 'exclude',
    });
    expect(harness.store.pendingIncludes()).toEqual([]);
    const { end } = await refreshAndWait();
    expect(end.type).toBe('published');
    expect(harness.found('비밀')).toEqual([]);
  }

  /** The include of `A` is gone and the scope is what it was before. */
  function expectIncludeUndone(before: ReturnType<typeof harness.store.scopeEntries>) {
    expect(harness.store.scopeEntries()).toEqual(before);
    expect(harness.found('문서')).toEqual([harness.path('A', 'B', 'open.md')]);
  }

  it('keeps the exclusion when the user confirms, also after a restart', async () => {
    await setUp();
    const job = await harness.engine.include(harness.path('A'));
    await harness.next('confirmation-required', job.id);

    harness.engine.confirm(job.id);
    expect(await harness.settled(job.id)).toMatchObject({ type: 'published' });
    expect(harness.found('비밀')).toEqual([]);
    harness.restart();

    expect(harness.store.scopeEntries()).toEqual([
      { path: harness.path('A'), kind: 'include' },
      { path: harness.path('A', 'B'), kind: 'include' },
      { path: harness.path('A', 'B', 'C'), kind: 'exclude' },
    ]);
    await expectExclusionKept();
    expect(harness.found('문서')).toEqual([
      harness.path('A', 'B', 'open.md'),
      harness.path('A', 'next.md'),
      harness.path('A', 'top.md'),
    ]);
  });

  it('keeps the exclusion and takes the include back when the confirmation is cancelled', async () => {
    const before = await setUp();
    const job = await harness.engine.include(harness.path('A'));
    await harness.next('confirmation-required', job.id);

    harness.engine.cancel(job.id);

    expect(await harness.settled(job.id)).toMatchObject({ type: 'cancelled' });
    await expectExclusionKept();
    expectIncludeUndone(before);
  });

  it('keeps the exclusion and takes the include back when the job is cancelled while waiting', async () => {
    const before = await setUp();
    harness.write('X/one.md', '하나');
    harness.write('X/two.md', '둘');
    const ahead = await harness.engine.include(harness.path('X'));
    await harness.next('confirmation-required', ahead.id);
    const waiting = await harness.engine.include(harness.path('A'));
    expect(harness.engine.jobs().find((j) => j.id === waiting.id)?.status).toBe('waiting');

    harness.engine.cancel(waiting.id);
    harness.engine.cancel(ahead.id);
    await harness.settled(ahead.id);

    expect(harness.engine.jobs().find((j) => j.id === waiting.id)?.status).toBe('cancelled');
    await expectExclusionKept();
    expectIncludeUndone(before);
  });

  it('keeps the exclusion and takes the include back when the job fails before the confirmation step', async () => {
    const before = await setUp();
    vi.spyOn(harness.store, 'liveFilesUnder').mockImplementationOnce(() => {
      throw new Error('database is locked');
    });

    const job = await harness.engine.include(harness.path('A'));

    expect(await harness.settled(job.id)).toMatchObject({
      type: 'failed',
      message: 'database is locked',
    });
    await expectExclusionKept();
    expectIncludeUndone(before);
  });

  it('keeps the exclusion and takes the include back when the app stops during the confirmation', async () => {
    const before = await setUp();
    const job = await harness.engine.include(harness.path('A'));
    await harness.next('confirmation-required', job.id);

    harness.restart();

    await expectExclusionKept();
    expectIncludeUndone(before);
  });
});

describe('including an item the user excluded', () => {
  /** `A` is in the search scope and the user excluded `A/X` inside it. */
  async function setUp() {
    harness = new Harness({ confirmationThreshold: 1 });
    harness.write('A/open.md', '공개 문서');
    harness.write('A/X/one.md', '숨긴 문서 하나');
    harness.write('A/X/two.md', '숨긴 문서 둘');
    harness.store.includeScope(harness.path('A'));
    harness.store.excludeScope(harness.path('A', 'X'));
    await refreshAndWait();
    const before = harness.store.scopeEntries();
    expect(before).toEqual([
      { path: harness.path('A'), kind: 'include' },
      { path: harness.path('A', 'X'), kind: 'exclude' },
    ]);
    return before;
  }

  async function expectExclusionBack(before: ReturnType<typeof harness.store.scopeEntries>) {
    expect(harness.store.scopeEntries()).toEqual(before);
    expect(harness.store.pendingIncludes()).toEqual([]);
    await refreshAndWait();
    expect(harness.found('문서')).toEqual([harness.path('A', 'open.md')]);
  }

  it('drops only its own exclusion once confirmed, without a separate include entry', async () => {
    await setUp();
    const job = await harness.engine.include(harness.path('A', 'X'));
    await harness.next('confirmation-required', job.id);
    harness.engine.confirm(job.id);
    await harness.settled(job.id);
    harness.restart();

    expect(harness.store.scopeEntries()).toEqual([{ path: harness.path('A'), kind: 'include' }]);
    await refreshAndWait();
    expect(harness.found('문서')).toEqual([
      harness.path('A', 'X', 'one.md'),
      harness.path('A', 'X', 'two.md'),
      harness.path('A', 'open.md'),
    ]);
  });

  it('puts the exclusion back when the confirmation is cancelled', async () => {
    const before = await setUp();
    const job = await harness.engine.include(harness.path('A', 'X'));
    await harness.next('confirmation-required', job.id);

    harness.engine.cancel(job.id);

    expect(await harness.settled(job.id)).toMatchObject({ type: 'cancelled' });
    await expectExclusionBack(before);
  });

  it('puts the exclusion back when the app stops during the confirmation', async () => {
    const before = await setUp();
    const job = await harness.engine.include(harness.path('A', 'X'));
    await harness.next('confirmation-required', job.id);

    harness.restart();

    await expectExclusionBack(before);
  });
});

describe('taking a folder out of the search scope', () => {
  it('keeps the exclusions and includes recorded under it', async () => {
    harness = new Harness();
    harness.write('A/top.md', '상위 문서');
    harness.write('A/B/open.md', '공개 문서');
    harness.write('A/B/C/secret.md', '비밀 문서');
    await includeAndWait(harness.path('A', 'B'));
    await includeAndWait(harness.path('A'));
    harness.store.excludeScope(harness.path('A', 'B', 'C'));
    expect(harness.found('비밀')).toEqual([]);

    harness.store.excludeScope(harness.path('A'));

    expect(harness.store.scopeEntries()).toEqual([
      { path: harness.path('A', 'B'), kind: 'include' },
      { path: harness.path('A', 'B', 'C'), kind: 'exclude' },
    ]);
    expect(harness.found('문서')).toEqual([harness.path('A', 'B', 'open.md')]);
    await refreshAndWait();
    expect(harness.found('비밀')).toEqual([]);
    expect(harness.found('문서')).toEqual([harness.path('A', 'B', 'open.md')]);
  });
});

describe('hidden items', () => {
  it('skips hidden items inside an included folder', async () => {
    harness = new Harness();
    harness.write('f/a.md', '보이는 메모');
    harness.write('f/.h/note.md', '숨긴 메모');
    harness.write('f/.secret.md', '숨긴 파일 메모');
    await includeAndWait(harness.path('f'));

    expect(harness.found('메모')).toEqual([harness.path('f', 'a.md')]);
  });

  it('keeps a hidden item the user included directly after the folder above is refreshed', async () => {
    harness = new Harness();
    harness.write('f/a.md', '보이는 메모');
    harness.write('f/.h/note.md', '숨긴 메모');
    harness.write('f/.h/.deeper/x.md', '더 숨긴 메모');
    await includeAndWait(harness.path('f'));
    await includeAndWait(harness.path('f', '.h'));
    const expected = [harness.path('f', '.h', 'note.md'), harness.path('f', 'a.md')];
    expect(harness.found('메모')).toEqual(expected);

    await includeAndWait(harness.path('f'));
    expect(harness.found('메모')).toEqual(expected);
    await refreshAndWait();
    expect(harness.found('메모')).toEqual(expected);
    harness.restart();
    await refreshAndWait();
    expect(harness.found('메모')).toEqual(expected);
  });

  it('keeps a hidden item included before its parent folder', async () => {
    harness = new Harness();
    harness.write('g/a.md', '보이는 메모');
    harness.write('g/.h/note.md', '숨긴 메모');
    await includeAndWait(harness.path('g', '.h'));
    await includeAndWait(harness.path('g'));
    await refreshAndWait();

    expect(harness.found('메모')).toEqual([
      harness.path('g', '.h', 'note.md'),
      harness.path('g', 'a.md'),
    ]);
  });

  it('keeps a file included directly inside a hidden folder of an included folder', async () => {
    harness = new Harness();
    harness.write('f/a.md', '보이는 메모');
    harness.write('f/.h/note.md', '숨긴 메모');
    harness.write('f/.h/other.md', '다른 숨긴 메모');
    await includeAndWait(harness.path('f'));
    await includeAndWait(harness.path('f', '.h', 'note.md'));
    await refreshAndWait();

    expect(harness.found('메모')).toEqual([
      harness.path('f', '.h', 'note.md'),
      harness.path('f', 'a.md'),
    ]);
  });
});

describe('documents that cannot be read right now', () => {
  /** A file system whose reads of the given paths fail like a file locked by another program. */
  function lockedFileSystem(locked: Set<string>): FileSystem {
    return {
      ...nodeFileSystem,
      readFile: (path) =>
        locked.has(path)
          ? Promise.reject(Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' }))
          : nodeFileSystem.readFile(path),
    };
  }

  it('keeps the published text of a locked document after a refresh', async () => {
    const locked = new Set<string>();
    harness = new Harness({ fs: lockedFileSystem(locked) });
    const report = harness.write('report.md', '잠기기 전 보고서');
    harness.write('other.md', '다른 메모');
    await includeAndWait(harness.root);

    harness.write('report.md', '잠긴 뒤 고친 보고서 내용');
    locked.add(report);
    const { job, end } = await refreshAndWait();

    expect(end.type).toBe('published');
    expect(scanFinished(job.id)?.skipped).toEqual([
      expect.objectContaining({ path: report, reason: 'temporarily-unavailable' }),
    ]);
    expect(harness.found('보고서')).toEqual([report]);
    expect(harness.found('잠기기')).toEqual([report]);

    // The next refresh retries it.
    locked.clear();
    await refreshAndWait();
    expect(harness.found('잠긴 뒤')).toEqual([report]);
  });

  it('keeps the index of a folder whose drive is disconnected', async () => {
    harness = new Harness();
    harness.write('mnt/drive/a.md', '외장 드라이브 문서 하나');
    harness.write('mnt/drive/sub/b.md', '외장 드라이브 문서 둘');
    const drive = harness.path('mnt', 'drive');
    await includeAndWait(drive);

    // The drive disappears with the folder above it, as when it is unplugged.
    // (A folder whose parent is still there counts as deleted, AIF-34.)
    renameSync(harness.path('mnt'), harness.path('unplugged'));
    const { job } = await refreshAndWait();

    expect(scanFinished(job.id)).toMatchObject({ removed: 0 });
    expect(
      scanFinished(job.id)
        ?.skipped.map((s) => [s.path, s.reason])
        .sort(),
    ).toEqual([
      [join(drive, 'a.md'), 'temporarily-unavailable'],
      [join(drive, 'sub', 'b.md'), 'temporarily-unavailable'],
    ]);
    expect(harness.found('드라이브')).toEqual([join(drive, 'a.md'), join(drive, 'sub', 'b.md')]);

    renameSync(harness.path('unplugged'), harness.path('mnt'));
    const back = await refreshAndWait();
    expect(scanFinished(back.job.id)).toMatchObject({ total: 0, removed: 0, skipped: [] });
  });

  it('keeps a document whose folder cannot be listed for now', async () => {
    const failing = new Set<string>();
    const fs: FileSystem = {
      ...nodeFileSystem,
      readdir: (path) =>
        failing.has(path)
          ? Promise.reject(Object.assign(new Error('EIO'), { code: 'EIO' }))
          : nodeFileSystem.readdir(path),
    };
    harness = new Harness({ fs });
    harness.write('a/doc.md', '폴더 안 문서');
    await includeAndWait(harness.root);

    failing.add(harness.path('a'));
    await refreshAndWait();
    expect(harness.found('문서')).toEqual([harness.path('a/doc.md')]);
  });

  /**
   * A file system that fails the given operations on the given paths with a
   * permission error, as after the user turns off Full Disk Access on macOS or
   * an administrator changes a folder's permissions on Windows.
   */
  function deniedFileSystem(denied: {
    read: Map<string, string>;
    list: Map<string, string>;
    check: Map<string, string>;
  }): FileSystem {
    const fail = (code: string, path: string) =>
      Promise.reject(Object.assign(new Error(`${code}: permission denied, ${path}`), { code }));
    return {
      lstat: (path) => {
        const code = denied.check.get(path);
        return code ? fail(code, path) : nodeFileSystem.lstat(path);
      },
      readdir: (path) => {
        const code = denied.list.get(path);
        return code ? fail(code, path) : nodeFileSystem.readdir(path);
      },
      readFile: (path) => {
        const code = denied.read.get(path);
        return code ? fail(code, path) : nodeFileSystem.readFile(path);
      },
    };
  }

  /**
   * Each case denies access to part of an included folder after its documents
   * were published, then edits a document there. The published text stays and
   * is reported as `access-denied` (MVP spec, "권한을 잃은 문서"); once access
   * is back, the next refresh picks up the edit.
   */
  it.each([
    {
      what: 'reading a changed document fails with EACCES',
      op: 'read',
      at: 'docs/sub/report.md',
      code: 'EACCES',
    },
    { what: 'listing its folder fails with EPERM', op: 'list', at: 'docs/sub', code: 'EPERM' },
    {
      what: 'checking the included folder itself fails with EPERM',
      op: 'check',
      at: 'docs',
      code: 'EPERM',
    },
  ] as const)(
    'keeps the published text of a document when $what, and reports access-denied',
    async ({ op, at, code }) => {
      const denied = {
        read: new Map<string, string>(),
        list: new Map<string, string>(),
        check: new Map<string, string>(),
      };
      harness = new Harness({ fs: deniedFileSystem(denied) });
      const report = harness.write('docs/sub/report.md', '권한 해제 전 분기 보고서');
      const memo = harness.write('docs/memo.md', '다른 메모');
      const docs = harness.path('docs');
      await includeAndWait(docs);
      const version = harness.store.indexVersion();

      harness.write('docs/sub/report.md', '권한을 되돌린 뒤 고친 분기 보고서 본문');
      denied[op].set(harness.path(at), code);
      const { job, end } = await refreshAndWait();

      expect(end.type).toBe('published');
      const skipped = scanFinished(job.id)?.skipped.map((s) => [s.path, s.reason]);
      // Only what the denied folder or file holds is reported; `memo.md` is
      // outside `docs/sub`, so it is reported only when `docs` itself is denied.
      expect(skipped?.sort()).toEqual(
        (op === 'check'
          ? [
              [memo, 'access-denied'],
              [report, 'access-denied'],
            ]
          : [[report, 'access-denied']]
        ).sort(),
      );
      expect(scanFinished(job.id)).toMatchObject({ removed: 0 });
      expect(harness.store.indexVersion()).toBe(version);
      expect(harness.found('해제')).toEqual([report]);
      expect(harness.found('되돌린')).toEqual([]);
      expect(harness.found('메모')).toEqual([memo]);
      expect(harness.store.scopeEntries()).toEqual([{ path: docs, kind: 'include' }]);

      denied[op].clear();
      const back = await refreshAndWait();
      expect(back.end.type).toBe('published');
      expect(scanFinished(back.job.id)?.skipped).toEqual([]);
      expect(harness.found('되돌린')).toEqual([report]);
      expect(harness.found('해제')).toEqual([]);
      expect(harness.found('메모')).toEqual([memo]);
    },
  );

  // Checks that a real permission error from the OS reaches the engine as
  // access-denied. Windows has no chmod-style read bit, and root ignores it.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'keeps a document the OS refuses to read and reports access-denied',
    async () => {
      harness = new Harness();
      const report = harness.write('report.md', '권한 해제 전 보고서');
      await includeAndWait(harness.root);

      harness.write('report.md', '권한을 되돌린 뒤 고친 보고서 본문');
      chmodSync(report, 0o000);
      try {
        const { job } = await refreshAndWait();
        expect(scanFinished(job.id)?.skipped).toEqual([
          expect.objectContaining({ path: report, reason: 'access-denied' }),
        ]);
        expect(harness.found('해제')).toEqual([report]);
      } finally {
        chmodSync(report, 0o644);
      }

      await refreshAndWait();
      expect(harness.found('되돌린')).toEqual([report]);
    },
  );
});

describe('a new item that passed the confirmation step', () => {
  /**
   * Once the user confirms, the item is part of the search scope. A job that
   * then fails or is cancelled keeps it there, keeps the previous version, and
   * the next refresh processes it without asking again (MVP spec, "큰 폴더
   * 확인").
   */
  it.each([
    {
      what: 'the model is missing',
      end: 'failed',
      stop: () => {
        const spy = vi
          .spyOn(harness.embedder, 'embed')
          .mockRejectedValue(new Error('model-not-installed'));
        return () => {
          spy.mockRestore();
        };
      },
    },
    {
      what: 'the job is cancelled while processing',
      end: 'cancelled',
      stop: () => {
        let stopping = true;
        harness.on((event) => {
          if (stopping && event.type === 'document-started') harness.engine.cancel(event.jobId);
        });
        return () => {
          stopping = false;
        };
      },
    },
  ] as const)('stays in the search scope when $what', async ({ end, stop }) => {
    harness = new Harness({ confirmationThreshold: 1 });
    harness.write('old/a.md', '예전부터 있던 문서');
    const old = harness.path('old');
    await includeAndWait(old);
    const version = harness.store.indexVersion();
    harness.write('new/a.md', '새 폴더 첫 문서');
    harness.write('new/b.md', '새 폴더 둘째 문서');
    const added = harness.path('new');

    const resume = stop();
    const job = await harness.engine.include(added);
    await harness.next('confirmation-required', job.id);
    harness.engine.confirm(job.id);

    expect(await harness.settled(job.id)).toMatchObject({ type: end });
    const scope = [
      { path: added, kind: 'include' },
      { path: old, kind: 'include' },
    ];
    expect(harness.store.scopeEntries()).toEqual(scope);
    expect(harness.store.pendingIncludes()).toEqual([]);
    expect(harness.store.indexVersion()).toBe(version);
    expect(harness.store.counts().staged).toBe(0);
    expect(harness.found('문서')).toEqual([harness.path('old/a.md')]);

    // It stays after a restart, and the next refresh processes it without asking.
    harness.restart();
    expect(harness.store.scopeEntries()).toEqual(scope);
    resume();
    const next = await refreshAndWait();
    expect(next.end.type).toBe('published');
    expect(types(harness.eventsOf(next.job.id))).not.toContain('confirmation-required');
    expect(harness.found('새 폴더')).toEqual([harness.path('new/a.md'), harness.path('new/b.md')]);
  });
});

describe('moving and renaming files', () => {
  it('changes the path only, without embedding, and the file is found once at the new path', async () => {
    harness = new Harness();
    harness.write('old name.md', '제주 숙소 체크인은 오후 3시');
    harness.write('other.md', '다른 문서');
    await includeAndWait(harness.root);
    const before = { counts: harness.store.counts(), maxChunkId: harness.store.maxChunkId() };
    harness.embedder.texts = [];

    harness.mkdir('여행');
    renameSync(harness.path('old name.md'), harness.path('여행', 'new name.md'));
    const { job } = await refreshAndWait();

    expect(harness.embedder.texts).toEqual([]);
    expect(scanFinished(job.id)).toMatchObject({ total: 0, removed: 0 });
    expect(harness.events).toContainEqual(
      expect.objectContaining({
        type: 'document-moved',
        fromPath: harness.path('old name.md'),
        toPath: harness.path('여행', 'new name.md'),
      }),
    );
    expect(harness.store.counts()).toEqual(before.counts);
    expect(harness.store.maxChunkId()).toBe(before.maxChunkId);
    expect(harness.store.keywordSearch(['체크인']).map((h) => h.path)).toEqual([
      harness.path('여행', 'new name.md'),
    ]);
  });

  it('fixes the path, then processes only the new text when a moved file also changed', async () => {
    harness = new Harness();
    harness.write('plan.md', '여름 휴가 계획');
    await includeAndWait(harness.root);
    harness.embedder.texts = [];

    harness.mkdir('archive');
    renameSync(harness.path('plan.md'), harness.path('archive', 'plan.md'));
    harness.write('archive/plan.md', '겨울 휴가 계획');
    await refreshAndWait();

    expect(harness.embedder.texts).toEqual(['겨울 휴가 계획']);
    expect(harness.store.keywordSearch(['휴가']).map((h) => h.path)).toEqual([
      harness.path('archive', 'plan.md'),
    ]);
    expect(harness.store.counts().files).toBe(1);
  });

  it('matches a file moved to another drive by size and content', async () => {
    harness = new Harness();
    harness.write('a/contract.md', '임대차 계약서 본문');
    await includeAndWait(harness.root);
    harness.embedder.texts = [];

    // Copying and deleting gives the file a new file number, like a move across drives.
    harness.mkdir('b');
    copyFileSync(harness.path('a/contract.md'), harness.path('b/contract.md'));
    rmSync(harness.path('a'), { recursive: true });
    const { job } = await refreshAndWait();

    expect(harness.embedder.texts).toEqual([]);
    expect(scanFinished(job.id)).toMatchObject({ total: 0, removed: 0 });
    expect(harness.store.keywordSearch(['계약서']).map((h) => h.path)).toEqual([
      harness.path('b/contract.md'),
    ]);
    expect(harness.store.counts().files).toBe(1);
  });
});

describe('the job queue', () => {
  it('runs jobs in request order and merges overlapping refresh requests', async () => {
    harness = new Harness();
    harness.write('a/one.md', '하나');
    harness.write('b/two.md', '둘');
    harness.store.includeScope(harness.path('a'));
    harness.store.includeScope(harness.path('b'));

    const first = harness.engine.refresh();
    const second = await harness.engine.include(harness.path('a'));
    const third = harness.engine.refresh();
    const fourth = await harness.engine.include(harness.path('b'));

    // The first job is already running; the later requests merge into one waiting job.
    expect(second.id).not.toBe(first.id);
    expect(third.id).toBe(second.id);
    expect(fourth.id).toBe(second.id);
    expect(harness.engine.jobs().find((j) => j.id === second.id)?.rootPath).toBeNull();

    await harness.settled(second.id);
    const order = harness.events
      .filter((e) => e.type === 'scan-started')
      .map((e) => ('jobId' in e ? e.jobId : ''));
    expect(order).toEqual([first.id, second.id]);
  });

  it('cancels a waiting job and takes the item it newly included out of the scope', async () => {
    harness = new Harness();
    harness.write('a/one.md', '하나');
    harness.write('b/two.md', '둘');
    harness.store.includeScope(harness.path('a'));
    const running = harness.engine.refresh();
    const waiting = await harness.engine.include(harness.path('b'));

    harness.engine.cancel(waiting.id);

    expect(harness.engine.jobs().find((j) => j.id === waiting.id)?.status).toBe('cancelled');
    expect(harness.store.scopeEntries()).toEqual([{ path: harness.path('a'), kind: 'include' }]);
    await harness.settled(running.id);
    expect(harness.found('둘')).toEqual([]);
  });

  it('rejects items in the trash, unsupported files, and missing paths', async () => {
    harness = new Harness();
    harness.write('표.xlsx', 'x');
    // The OS trash (`src/shared/trash.ts`): `~/.Trash` on macOS, `<drive>:\$Recycle.Bin` on Windows.
    const trashed =
      process.platform === 'win32'
        ? 'C:\\$Recycle.Bin\\S-1-5-21\\메모.md'
        : harness.write('.Trash/메모.md', '휴지통');
    await expect(harness.engine.include(harness.path('표.xlsx'))).rejects.toMatchObject({
      code: 'invalid-input',
    });
    await expect(harness.engine.include(trashed)).rejects.toMatchObject({
      code: 'invalid-input',
    });
    await expect(harness.engine.include(harness.path('없음'))).rejects.toMatchObject({
      code: 'not-found',
    });
    expect(harness.store.scopeEntries()).toEqual([]);
  });

  it('fails the job and keeps the previous version when embedding fails', async () => {
    harness = new Harness();
    harness.write('a.md', '첫 문서');
    await includeAndWait(harness.root);
    harness.write('a.md', '바뀐 문서');
    harness.embedder.embed = () => Promise.reject(new Error('model-not-installed'));

    const { end } = await refreshAndWait();

    expect(end).toMatchObject({ type: 'failed', message: 'model-not-installed' });
    expect(harness.found('첫 문서')).toEqual([harness.path('a.md')]);
    expect(harness.store.counts().staged).toBe(0);
  });
});

describe('the test harness (AIF-60)', () => {
  it('cancels a job that is still running and waits for it before closing the store', async () => {
    // A read that ends only when released, like a test that timed out in the middle of a job.
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fs: FileSystem = {
      ...nodeFileSystem,
      readFile: async (path) => {
        await held;
        return nodeFileSystem.readFile(path);
      },
    };
    harness = new Harness({ fs });
    harness.write('a.md', '읽는 중인 문서');
    const job = await harness.engine.include(harness.root);
    await harness.next('document-started', job.id);

    const closing = harness.close();
    release();
    await closing;

    // The job ended before the store closed. Had it gone on, it would have failed
    // with "The database connection is not open" as an unhandled error.
    expect(harness.eventsOf(job.id).at(-1)).toMatchObject({ type: 'cancelled' });
    expect(harness.engine.jobs()[0]?.status).toBe('cancelled');
  });
});
