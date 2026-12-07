import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IndexStore, type StagedDocument } from '../../../src/workers/indexing/index-store';

const DIMS = 8;

/** A unit vector pointing mostly along one axis, so nearest neighbours are predictable. */
function axis(i: number, dims = DIMS): Float32Array {
  const v = new Float32Array(dims).fill(0.01);
  v[i % dims] = 1;
  return v;
}

function doc(fileKey: string, path: string, texts: string[], axisIndex = 0): StagedDocument {
  return {
    fileKey,
    path,
    size: texts.join('').length,
    contentHash: `hash-${fileKey}-${texts.join('|')}`,
    chunks: texts.map((text, i) => ({ text, embedding: axis(axisIndex + i) })),
  };
}

let dir: string;
let store: IndexStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aif-index-'));
  store = new IndexStore(join(dir, 'index.db'), { dimensions: DIMS });
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('keyword search on Korean text', () => {
  beforeEach(() => {
    store.stageDocument(
      'job-1',
      doc('k1', '/docs/여행.md', ['체크인은 오후 3시, 체크아웃은 오전 11시']),
    );
    store.stageDocument('job-1', doc('k2', '/docs/숙소.txt', ['숙소 주소와 와이파이 비밀번호']));
    store.publish('job-1');
  });

  it('finds a word of three or more characters inside a sentence', () => {
    expect(store.keywordSearch(['체크인']).map((h) => h.path)).toEqual(['/docs/여행.md']);
  });

  it('finds two-character words with the LIKE fallback', () => {
    expect(store.keywordSearch(['숙소']).map((h) => h.path)).toEqual(['/docs/숙소.txt']);
  });

  it('requires every term to match', () => {
    expect(store.keywordSearch(['체크인', '와이파이'])).toEqual([]);
    expect(store.keywordSearch(['오후', '체크아웃']).map((h) => h.path)).toEqual(['/docs/여행.md']);
  });

  it('treats quotes and LIKE wildcards as plain text', () => {
    expect(store.keywordSearch(['"%_'])).toEqual([]);
    expect(store.keywordSearch(['%'])).toEqual([]);
  });
});

describe('publishing and cancelling', () => {
  it('keeps staged documents out of search until the job is published', () => {
    store.stageDocument('job-1', doc('k1', '/a/report.md', ['분기 매출 보고서']));
    expect(store.keywordSearch(['매출'])).toEqual([]);
    expect(store.indexVersion()).toBe(0);

    expect(store.publish('job-1')).toBe(1);
    expect(store.keywordSearch(['매출']).map((h) => h.path)).toEqual(['/a/report.md']);
    expect(store.counts().staged).toBe(0);
  });

  it('keeps the previous version when a job is cancelled', () => {
    store.stageDocument('job-1', doc('k1', '/a/report.md', ['분기 매출 보고서']));
    store.publish('job-1');

    // A refresh changes the text, then is cancelled.
    store.stageDocument('job-2', doc('k1', '/a/report.md', ['완전히 다른 내용']));
    store.stageRemoval('job-2', 'k1');
    store.discard('job-2');

    expect(store.indexVersion()).toBe(1);
    expect(store.keywordSearch(['매출']).map((h) => h.path)).toEqual(['/a/report.md']);
    expect(store.keywordSearch(['다른 내용'])).toEqual([]);
    expect(store.counts()).toMatchObject({ files: 1, chunks: 1, vectors: 1, staged: 0 });
  });

  it('replaces a document’s chunks when its text changes', () => {
    store.stageDocument('job-1', doc('k1', '/a/report.md', ['첫 번째 버전', '두 번째 문단']));
    store.publish('job-1');
    store.stageDocument('job-2', doc('k1', '/a/report.md', ['수정된 버전']));
    store.publish('job-2');

    expect(store.keywordSearch(['번째'])).toEqual([]);
    expect(store.keywordSearch(['수정된']).map((h) => h.path)).toEqual(['/a/report.md']);
    expect(store.counts()).toMatchObject({ files: 1, chunks: 1, vectors: 1 });
  });
});

describe('moving a file', () => {
  it('updates the path only, without rewriting chunks or vectors', () => {
    store.stageDocument('job-1', doc('k1', '/a/plan.md', ['여름 휴가 계획', '항공권 예약']));
    store.publish('job-1');
    const before = { counts: store.counts(), maxChunkId: store.maxChunkId() };
    const hash = store.liveContentHash('k1');

    store.stageMove('job-2', 'k1', '/b/plan.md');
    store.publish('job-2');

    expect(store.counts()).toEqual(before.counts);
    expect(store.maxChunkId()).toBe(before.maxChunkId);
    expect(store.liveContentHash('k1')).toBe(hash);
    expect(store.keywordSearch(['항공권']).map((h) => h.path)).toEqual(['/b/plan.md']);
    expect(store.vectorSearch(axis(0), 1).map((h) => h.path)).toEqual(['/b/plan.md']);
  });
});

describe('search scope entries', () => {
  beforeEach(() => {
    store.includeScope('/work');
    store.includeScope('/work-old');
    store.includeScope('/home/d.md');
    store.stageDocument('job-1', doc('k1', '/work/a.md', ['회의록 첫째 날']));
    store.stageDocument('job-1', doc('k2', '/work/sub/b.md', ['회의록 둘째 날']));
    store.stageDocument('job-1', doc('k3', '/work-old/c.md', ['회의록 지난 해']));
    store.stageDocument('job-1', doc('k4', '/home/d.md', ['회의록 집']));
    store.publish('job-1');
  });

  const found = () =>
    store
      .keywordSearch(['회의록'])
      .map((h) => h.path)
      .sort();

  it('removes a folder and everything under it, and keeps a sibling folder with the same prefix', () => {
    expect(store.excludeScope('/work')).toBe(2);
    expect(found()).toEqual(['/home/d.md', '/work-old/c.md']);
    expect(store.counts()).toMatchObject({ files: 2, chunks: 2, vectors: 2 });
    expect(store.scopeEntries().map((e) => e.path)).toEqual(['/home/d.md', '/work-old']);
  });

  it('removes a single file', () => {
    expect(store.excludeScope('/home/d.md')).toBe(1);
    expect(store.counts().files).toBe(3);
  });

  it('keeps files that an include entry under the removed folder still covers', () => {
    store.includeScope('/work/sub', { direct: true });
    expect(store.excludeScope('/work')).toBe(1);
    expect(found()).toEqual(['/home/d.md', '/work-old/c.md', '/work/sub/b.md']);
  });

  it('adds no include entry for an item an included folder already covers', () => {
    store.includeScope('/work/sub');
    expect(store.scopeEntries()).not.toContainEqual({ path: '/work/sub', kind: 'include' });
  });

  it('removes a subfolder of an included folder and records the exclusion', () => {
    expect(store.excludeScope('/work/sub/')).toBe(1);
    expect(store.inScope('/work/a.md')).toBe(true);
    expect(store.inScope('/work/sub/new.md')).toBe(false);
    expect(store.scopeEntries()).toContainEqual({ path: '/work/sub', kind: 'exclude' });
  });

  it('keeps exclusions under a folder that is included again', () => {
    store.excludeScope('/work/sub');
    store.includeScope('/work');
    expect(store.inScope('/work/sub/b.md')).toBe(false);
    expect(store.scopeEntries()).toContainEqual({ path: '/work/sub', kind: 'exclude' });
  });

  it('drops the exclusion of the item that is included', () => {
    store.excludeScope('/work/sub');
    store.includeScope('/work/sub');
    expect(store.inScope('/work/sub/b.md')).toBe(true);
    expect(store.scopeEntries().filter((e) => e.path === '/work/sub')).toEqual([]);
  });

  it('keeps exclusions and includes under a folder that is taken out', () => {
    store.includeScope('/a/b');
    store.includeScope('/a');
    store.excludeScope('/a/b/c');
    store.excludeScope('/a');
    expect(store.scopeEntries().filter((e) => e.path.startsWith('/a/'))).toEqual([
      { path: '/a/b', kind: 'include' },
      { path: '/a/b/c', kind: 'exclude' },
    ]);
    expect(store.inScope('/a/b/c/secret.md')).toBe(false);
  });

  it('undoes a pending include after reopening and puts its own exclusion back', () => {
    store.excludeScope('/work/sub');
    store.includeScope('/a/b');
    store.excludeScope('/a/b/c');
    const before = store.scopeEntries();
    store.includePending('/work/sub');
    store.includePending('/a');
    expect(store.inScope('/work/sub/b.md')).toBe(true);
    expect(store.inScope('/a/b/c/secret.md')).toBe(false);

    store.close();
    store = new IndexStore(join(dir, 'index.db'), { dimensions: DIMS });
    expect(store.pendingIncludes()).toEqual(['/a', '/work/sub']);
    store.undoPendingInclude('/a');
    store.undoPendingInclude('/work/sub');

    expect(store.scopeEntries()).toEqual(before);
    expect(store.pendingIncludes()).toEqual([]);
  });

  it('keeps a settled include when it is undone later', () => {
    store.includePending('/a');
    store.settlePendingInclude('/a');
    expect(store.undoPendingInclude('/a')).toBe(0);

    expect(store.pendingIncludes()).toEqual([]);
    expect(store.scopeEntries()).toContainEqual({ path: '/a', kind: 'include' });
  });

  it('matches Windows paths with a backslash separator', () => {
    store.close();
    store = new IndexStore(join(dir, 'win.db'), { dimensions: DIMS, separator: '\\' });
    store.includeScope('C:\\Work');
    store.includeScope('C:\\Work Old');
    store.stageDocument('job-1', doc('w1', 'C:\\Work\\a.md', ['회의록']));
    store.stageDocument('job-1', doc('w2', 'C:\\Work Old\\b.md', ['회의록']));
    store.publish('job-1');

    expect(store.excludeScope('C:\\Work')).toBe(1);
    expect(found()).toEqual(['C:\\Work Old\\b.md']);
  });
});

describe('vector and hybrid search', () => {
  beforeEach(() => {
    store.stageDocument('job-1', doc('k1', '/a/budget.xlsx.txt', ['예산 집행 현황'], 0));
    store.stageDocument('job-1', doc('k2', '/a/trip.md', ['제주 여행 일정'], 3));
    store.stageDocument('job-1', doc('k3', '/a/notes.md', ['예산 회의 메모'], 5));
    store.publish('job-1');
  });

  it('returns the nearest file first', () => {
    expect(store.vectorSearch(axis(3), 3)[0]?.path).toBe('/a/trip.md');
  });

  it('ranks a file found by both keyword and vector search above one found by either', () => {
    const hits = store.hybridSearch(['예산'], axis(5), 3);
    expect(hits[0]?.path).toBe('/a/notes.md');
    expect(hits.map((h) => h.path)).toContain('/a/budget.xlsx.txt');
  });

  it('rejects an embedding of the wrong size', () => {
    expect(() => store.vectorSearch(new Float32Array(4))).toThrow(/8-dimension/);
  });
});
