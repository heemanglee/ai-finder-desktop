import { mkdtempSync, renameSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { IndexStore, type StagedDocument } from '../../../src/workers/indexing/index-store';
import { Harness } from './engine-helpers';

// Document content questions stored with the published index (MVP spec
// "추천 질문 규칙", rank 1, AIF-44).

const DIMS = 8;

function doc(fileKey: string, path: string, modifiedMs: number): StagedDocument {
  return {
    fileKey,
    path,
    size: 1,
    modifiedMs,
    contentHash: `hash-${fileKey}-${String(modifiedMs)}`,
    chunks: [{ text: `본문 ${fileKey}`, embedding: new Float32Array(DIMS).fill(0.1) }],
  };
}

const ask = (name: string) => `${name}에 어떤 내용이 있어?`;

describe('the stored questions of a folder', () => {
  let dir: string;
  let store: IndexStore;

  function open(separator: '/' | '\\' = '/'): IndexStore {
    dir = mkdtempSync(join(tmpdir(), 'aif-questions-'));
    store = new IndexStore(join(dir, 'index.db'), { dimensions: DIMS, separator });
    return store;
  }

  function publish(...docs: StagedDocument[]): number {
    for (const item of docs) store.stageDocument('job', item);
    return store.publish('job');
  }

  const questions = (folder: string) => store.folderQuestions(folder).map((q) => q.question);

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('takes documents of the folder and its subfolders, latest first, at most three', () => {
    open();
    publish(
      doc('k1', '/docs/여행/제주 숙소.md', 10),
      doc('k2', '/docs/여행/2025/오사카 일정.md', 40),
      doc('k3', '/docs/업무/회의록.md', 30),
      doc('k4', '/docs/업무/견적서.pdf', 20),
      doc('k5', '/docs/메모.txt', 5),
    );

    expect(questions('/docs')).toEqual([
      ask('오사카 일정.md'),
      ask('회의록.md'),
      ask('견적서.pdf'),
    ]);
    expect(questions('/docs/여행')).toEqual([ask('오사카 일정.md'), ask('제주 숙소.md')]);
    expect(questions('/docs/여행/2025')).toEqual([ask('오사카 일정.md')]);
    // Every folder above holds them too, up to the drive root.
    expect(questions('/')).toEqual(questions('/docs'));
    expect(store.folderQuestions('/docs/업무')).toEqual([
      { path: '/docs/업무/회의록.md', question: ask('회의록.md') },
      { path: '/docs/업무/견적서.pdf', question: ask('견적서.pdf') },
    ]);
  });

  it('orders files changed at the same time by path, numbers by value, not by when they were stored', () => {
    open();
    publish(
      doc('k1', '/docs/폴더10/나.md', 7),
      doc('k2', '/docs/폴더9/다.md', 7),
      doc('k3', '/docs/폴더9/가.md', 7),
    );

    // Byte order would put 폴더10 before 폴더9.
    expect(store.folderQuestions('/docs').map((q) => q.path)).toEqual([
      '/docs/폴더9/가.md',
      '/docs/폴더9/다.md',
      '/docs/폴더10/나.md',
    ]);
  });

  it('is empty for a folder without published documents, and the stored path ignores a trailing separator', () => {
    open();
    publish(doc('k1', '/docs/a/보고서.md', 1));

    expect(store.folderQuestions('/docs/b')).toEqual([]);
    expect(store.folderQuestions('/elsewhere')).toEqual([]);
    expect(questions('/docs/a/')).toEqual([ask('보고서.md')]);
  });

  it('leaves out names no question word finds, and asks about one name once', () => {
    open();
    publish(
      doc('k1', '/docs/가', 50),
      doc('k2', '/docs/1/회의록.md', 40),
      doc('k3', '/docs/2/회의록.md', 30),
      doc('k4', '/docs/x', 20),
      doc('k5', '/docs/예산.txt', 10),
    );

    expect(store.folderQuestions('/docs')).toEqual([
      { path: '/docs/1/회의록.md', question: ask('회의록.md') },
      { path: '/docs/예산.txt', question: ask('예산.txt') },
    ]);
  });

  it('keeps a moved file in the old folder until the move is published, then only in the new one', () => {
    open();
    publish(doc('k1', '/docs/old/계획.md', 1), doc('k2', '/docs/stay/일정.md', 2));
    store.stageMove('job-2', 'k1', '/docs/new/계획.md');

    expect(questions('/docs/old')).toEqual([ask('계획.md')]);
    expect(questions('/docs/new')).toEqual([]);

    store.publish('job-2');

    expect(questions('/docs/old')).toEqual([]);
    expect(questions('/docs/new')).toEqual([ask('계획.md')]);
    expect(questions('/docs')).toEqual([ask('일정.md'), ask('계획.md')]);
  });

  it('follows a removal and a newer modification time', () => {
    open();
    publish(doc('k1', '/docs/a.md', 1), doc('k2', '/docs/b.md', 2));
    store.stageRemoval('job-2', 'k2');
    store.stageDocument('job-2', doc('k1', '/docs/a.md', 9));
    store.stageDocument('job-2', doc('k3', '/docs/sub/c.md', 5));
    store.publish('job-2');

    expect(questions('/docs')).toEqual([ask('a.md'), ask('c.md')]);
  });

  it('records the index version the questions were made for', () => {
    open();
    const version = publish(doc('k1', '/docs/a.md', 1));
    const db = new Database(join(dir, 'index.db'), { readonly: true });
    try {
      expect(db.prepare('SELECT DISTINCT index_version AS v FROM folder_questions').all()).toEqual([
        { v: version },
      ]);
    } finally {
      db.close();
    }
  });

  it('makes the questions of an index published before they were stored', () => {
    open();
    publish(doc('k1', '/docs/a/보고서.md', 1), doc('k2', '/docs/b/계약서.md', 2));
    store.close();
    const db = new Database(join(dir, 'index.db'));
    db.loadExtension(sqliteVec.getLoadablePath());
    db.exec(`DROP TABLE folder_questions; DELETE FROM meta WHERE key = 'folder_questions_built';`);
    db.close();

    store = new IndexStore(join(dir, 'index.db'), { dimensions: DIMS });

    expect(questions('/docs')).toEqual([ask('계약서.md'), ask('보고서.md')]);
  });

  it('works with Windows paths up to the drive root', () => {
    open('\\');
    publish(doc('k1', 'D:\\문서\\여행\\일정.md', 2), doc('k2', 'D:\\문서\\예산.xlsx', 1));

    expect(questions('D:\\문서')).toEqual([ask('일정.md'), ask('예산.xlsx')]);
    expect(questions('D:\\문서\\여행')).toEqual([ask('일정.md')]);
    expect(questions('D:\\')).toEqual([ask('일정.md'), ask('예산.xlsx')]);
  });
});

describe('questions and search scope jobs', () => {
  let harness: Harness;

  // The first pdfjs import is slow on Windows CI runners; see engine.test.ts.
  beforeAll(async () => {
    await import('pdfjs-dist/legacy/build/pdf.mjs');
  }, 60_000);

  afterEach(async () => {
    await harness.close();
  });

  const questions = (...parts: string[]) =>
    harness.store.folderQuestions(harness.path(...parts)).map((q) => q.question);

  /** Sets a file's modification time to `seconds` after 2026-01-01, so the order is known. */
  function age(relative: string, seconds: number): void {
    const time = new Date(Date.UTC(2026, 0, 1) + seconds * 1000);
    utimesSync(harness.path(relative), time, time);
  }

  async function run(job: { id: string }) {
    return harness.settled(job.id);
  }

  it('shows no new question before the job publishes, and all of them after', async () => {
    harness = new Harness();
    harness.write('여행/제주 숙소.md', '체크인 오후 3시');
    harness.write('업무/회의록.md', '예산 회의');
    age('여행/제주 숙소.md', 1);
    age('업무/회의록.md', 2);

    const seen: string[][] = [];
    harness.on((event) => {
      if (event.type === 'document-finished') seen.push(questions());
    });
    const job = await harness.engine.include(harness.root);
    expect(await run(job)).toMatchObject({ type: 'published' });

    expect(seen).toEqual([[], []]);
    expect(questions()).toEqual([ask('회의록.md'), ask('제주 숙소.md')]);
  });

  it('keeps the previous questions while a refresh runs and when it is cancelled', async () => {
    harness = new Harness();
    harness.write('a/계획.md', '첫 계획');
    age('a/계획.md', 1);
    await run(await harness.engine.include(harness.root));

    harness.write('a/새 문서.md', '새 내용');
    harness.write('a/또 다른 문서.md', '또 다른 내용');
    age('a/새 문서.md', 5);
    age('a/또 다른 문서.md', 6);
    const seen: string[][] = [];
    harness.on((event) => {
      if (event.type === 'document-finished') {
        seen.push(questions('a'));
        harness.engine.cancel(event.jobId);
      }
    });
    const job = harness.engine.refresh();

    expect(await run(job)).toMatchObject({ type: 'cancelled' });
    expect(seen).toEqual([[ask('계획.md')]]);
    expect(questions('a')).toEqual([ask('계획.md')]);
  });

  it('updates the old and new folders of a move when the job publishes', async () => {
    harness = new Harness();
    harness.write('old/계획.md', '계획');
    harness.write('keep/일정.md', '일정');
    age('old/계획.md', 2);
    age('keep/일정.md', 1);
    await run(await harness.engine.include(harness.root));
    harness.mkdir('new');
    renameSync(harness.path('old/계획.md'), harness.path('new/계획.md'));

    const job = harness.engine.fileChanged({
      type: 'moved',
      moves: [{ fromPath: harness.path('old/계획.md'), toPath: harness.path('new/계획.md') }],
    });
    if (job === null) throw new Error('The move should queue a job.');
    expect(await run(job)).toMatchObject({ type: 'published' });

    expect(questions('old')).toEqual([]);
    expect(questions('new')).toEqual([ask('계획.md')]);
    expect(questions()).toEqual([ask('계획.md'), ask('일정.md')]);
  });

  it('drops the questions of files taken out of the search scope', async () => {
    harness = new Harness();
    harness.write('a/계획.md', '계획');
    harness.write('b/일정.md', '일정');
    await run(await harness.engine.include(harness.root));

    harness.engine.exclude(harness.path('a'));

    expect(questions('a')).toEqual([]);
    expect(questions()).toEqual([ask('일정.md')]);
  });
});
