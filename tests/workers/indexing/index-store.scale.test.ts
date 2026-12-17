import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EMBEDDING_DIMENSIONS, IndexStore } from '../../../src/workers/indexing/index-store';

/**
 * Search time at MVP scale: 2,000 documents of 10 chunks with 1024-dimension vectors.
 * Slow (about a minute), so it runs only with AIF_SCALE=1.
 */
const DOCS = 2000;
const CHUNKS_PER_DOC = 10;
const WORDS = [
  '계약서',
  '회의록',
  '예산',
  '체크인',
  '보고서',
  '일정',
  '견적',
  '프로젝트',
  '휴가',
  '매출',
];

function randomUnitVector(seed: number): Float32Array {
  const v = new Float32Array(EMBEDDING_DIMENSIONS);
  let x = seed * 2654435761;
  let norm = 0;
  for (let i = 0; i < v.length; i++) {
    x = (x * 1103515245 + 12345) % 2147483648;
    const value = x / 2147483648 - 0.5;
    v[i] = value;
    norm += value * value;
  }
  const scale = 1 / Math.sqrt(norm);
  for (let i = 0; i < v.length; i++) v[i] = (v[i] ?? 0) * scale;
  return v;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function time(run: () => unknown, times = 20): number {
  const samples: number[] = [];
  for (let i = 0; i < times; i++) {
    const start = performance.now();
    run();
    samples.push(performance.now() - start);
  }
  return median(samples);
}

describe.runIf(process.env.AIF_SCALE === '1')('search at MVP scale', () => {
  it('keeps keyword, vector, and hybrid search well under the response budget', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aif-scale-'));
    const store = new IndexStore(join(dir, 'index.db'));
    try {
      store.includeScope('/docs');
      let start = performance.now();
      for (let d = 0; d < DOCS; d++) {
        store.stageDocument('job-1', {
          fileKey: `k${String(d)}`,
          path: `/docs/folder-${String(d % 50)}/file-${String(d)}.md`,
          size: 4000,
          contentHash: `h${String(d)}`,
          chunks: Array.from({ length: CHUNKS_PER_DOC }, (_, c) => ({
            text: `${WORDS[(d + c) % WORDS.length] ?? ''} 문서 ${String(d)}의 ${String(c)}번째 문단입니다. ${'내용 '.repeat(60)}`,
            embedding: randomUnitVector(d * CHUNKS_PER_DOC + c + 1),
          })),
        });
      }
      const stageMs = performance.now() - start;
      start = performance.now();
      store.publish('job-1');
      const publishMs = performance.now() - start;

      const query = randomUnitVector(424242);
      const keywordMs = time(() => store.keywordSearch(['체크인', '문단']));
      const shortKeywordMs = time(() => store.keywordSearch(['예산']));
      const vectorMs = time(() => store.vectorSearch(query, 20));
      const hybridMs = time(() => store.hybridSearch(['체크인'], query, 10));
      // A question asked from the top folder compares every chunk; one asked
      // from a subfolder compares only the chunks below it.
      const scopedAllMs = time(() =>
        store.scopedSearch(['체크인', '예산', '문단'], query, ['/docs'], { limit: 10 }),
      );
      const scopedFolderMs = time(() =>
        store.scopedSearch(['체크인', '예산', '문단'], query, ['/docs/folder-1'], { limit: 10 }),
      );
      start = performance.now();
      store.stageMove('job-2', 'k7', '/docs/moved/file-7.md');
      store.publish('job-2');
      const moveMs = performance.now() - start;
      start = performance.now();
      const removed = store.excludeScope('/docs/folder-3');
      const removeMs = performance.now() - start;

      const report = {
        runtime: process.versions.electron ? `electron ${process.versions.electron}` : 'node',
        node: process.versions.node,
        chunks: DOCS * CHUNKS_PER_DOC,
        stageMs: Math.round(stageMs),
        publishMs: Math.round(publishMs),
        keywordMs: +keywordMs.toFixed(2),
        shortKeywordMs: +shortKeywordMs.toFixed(2),
        vectorMs: +vectorMs.toFixed(2),
        hybridMs: +hybridMs.toFixed(2),
        scopedAllMs: +scopedAllMs.toFixed(2),
        scopedFolderMs: +scopedFolderMs.toFixed(2),
        moveMs: +moveMs.toFixed(2),
        removeFolderMs: +removeMs.toFixed(2),
        removedFiles: removed,
      };
      console.log(JSON.stringify(report));

      expect(store.counts().vectors).toBe((DOCS - removed) * CHUNKS_PER_DOC);
      expect(hybridMs).toBeLessThan(500);
      expect(scopedAllMs).toBeLessThan(500);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 300_000);
});
