import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { describe, expect, it } from 'vitest';
import { IndexStore } from '../../../src/workers/indexing/index-store';

/**
 * Time to make the stored document content questions (AIF-44, MVP spec "추천
 * 질문 규칙" estimates 10 ms per folder). Runs only with AIF_SCALE=1 and prints
 * the numbers.
 */
const DIMS = 8;
const SIZES = [
  // About the evaluation corpus: 301 documents in about 110 folders.
  { files: 300, folders: 100 },
  { files: 10_000, folders: 1_000 },
];

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/** `/docs/폴더<n % 10>/하위<n % 100>/묶음<n>` for folder n: three levels below /docs. */
function folderOf(n: number): string {
  return `/docs/폴더${String(n % 10)}/하위${String(n % 100)}/묶음${String(n)}`;
}

describe.runIf(process.env.AIF_SCALE === '1')('folder question build time', () => {
  for (const size of SIZES) {
    it(`${String(size.files)} documents in ${String(size.folders)} folders`, () => {
      const dir = mkdtempSync(join(tmpdir(), 'aif-questions-scale-'));
      const filename = join(dir, 'index.db');
      try {
        let store = new IndexStore(filename, { dimensions: DIMS });
        for (let i = 0; i < size.files; i++)
          store.stageDocument('job', {
            fileKey: `k${String(i)}`,
            path: `${folderOf(i % size.folders)}/문서 ${String(i)}.md`,
            size: 1,
            modifiedMs: i * 1000,
            contentHash: `h${String(i)}`,
            chunks: [{ text: `본문 ${String(i)}`, embedding: new Float32Array(DIMS).fill(0.1) }],
          });
        store.publish('job');
        store.close();

        // Every folder at once, as for an index published before the questions were stored.
        const db = new Database(filename);
        db.loadExtension(sqliteVec.getLoadablePath());
        const folderCount = (
          db.prepare('SELECT count(DISTINCT folder) AS n FROM folder_questions').get() as {
            n: number;
          }
        ).n;
        db.close();
        const full: number[] = [];
        const plain: number[] = [];
        for (let run = 0; run < 5; run++) {
          const reset = new Database(filename);
          reset.exec(`DELETE FROM meta WHERE key = 'folder_questions_built'`);
          reset.close();
          let start = performance.now();
          store = new IndexStore(filename, { dimensions: DIMS });
          full.push(performance.now() - start);
          store.close();
          start = performance.now();
          store = new IndexStore(filename, { dimensions: DIMS });
          plain.push(performance.now() - start);
          store.close();
        }

        // One document changed: its folder and the folders above it.
        store = new IndexStore(filename, { dimensions: DIMS });
        const one: number[] = [];
        for (let run = 0; run < 20; run++) {
          store.stageUpdate(`move-${String(run)}`, {
            fileKey: 'k0',
            newPath: `${folderOf(run % 2)}/문서 0.md`,
            modifiedMs: size.files * 1000 + run,
          });
          const start = performance.now();
          store.publish(`move-${String(run)}`);
          one.push(performance.now() - start);
        }
        store.close();

        const fullMs = median(full) - median(plain);
        console.log(
          JSON.stringify({
            files: size.files,
            foldersWithQuestions: folderCount,
            allFoldersMs: Number(fullMs.toFixed(2)),
            perFolderMs: Number((fullMs / folderCount).toFixed(4)),
            publishOneChangeMs: Number(median(one).toFixed(2)),
          }),
        );
        expect(folderCount).toBeGreaterThan(size.folders);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }, 300_000);
  }
});
