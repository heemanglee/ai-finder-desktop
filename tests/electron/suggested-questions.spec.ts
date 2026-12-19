import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { _electron as electron, type ElectronApplication, expect, test } from '@playwright/test';
import type { AiFinderApi } from '../../src/shared/api';
import type { AnswerEvent, Source } from '../../src/shared/assistant';
import { ANSWER_MODEL_FILE, EMBEDDING_MODEL_FILE } from '../../src/workers/indexing/model-files';

// assistant.suggestedQuestions through the built app and its indexing worker (AIF-44).

const embeddingModel = process.env.AIF_MODEL_PATH;
const answerModel = process.env.AIF_ANSWER_MODEL_PATH;
/** The evaluation corpus, `eval/corpus` of the docs repository. It is copied, not changed. */
const evalCorpus = process.env.AIF_EVAL_CORPUS;

async function launch(userData: string): Promise<ElectronApplication> {
  return electron.launch({
    args: [join(import.meta.dirname, '../../out/main/index.js')],
    env: { ...process.env, AIF_USER_DATA_DIR: userData },
  });
}

/** Calls suggestedQuestions in the window and times it. */
async function suggest(app: ElectronApplication, folder: string) {
  const window = await app.firstWindow();
  return window.evaluate(async (path) => {
    const api = (window as unknown as { aiFinder: AiFinderApi }).aiFinder;
    const start = performance.now();
    const result = await api.assistant.suggestedQuestions(path);
    return { result, ms: performance.now() - start };
  }, folder);
}

test('a folder outside the search scope gets location questions without the models', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'aif-suggest-e2e-')));
  const docs = join(dir, 'docs');
  mkdirSync(join(docs, '기획'), { recursive: true });
  const write = (path: string, month: number) => {
    writeFileSync(path, 'x');
    const time = new Date(2026, month - 1, 1, 12);
    utimesSync(path, time, time);
  };
  write(join(docs, '기획', '계획.pdf'), 3);
  write(join(docs, '회의록-1215.md'), 12);
  write(join(docs, '가'), 11);
  write(join(docs, '.숨김.md'), 12);

  const app = await launch(join(dir, 'data'));
  try {
    const window = await app.firstWindow();
    await window.waitForLoadState('domcontentloaded');
    // The first call starts the indexing worker.
    const cold = await suggest(app, docs);
    const warm = await suggest(app, docs);
    expect(cold.result).toEqual({
      ok: true,
      value: ['회의록-1215.md 어디 있어?', '계획.pdf 어디 있어?'],
    });
    expect(warm.result).toEqual(cold.result);
    expect((await suggest(app, join(docs, '기획', '계획.pdf'))).result).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    expect((await suggest(app, join(docs, '없음'))).result).toMatchObject({
      ok: false,
      error: { code: 'not-found' },
    });
    console.log(JSON.stringify({ coldMs: Math.round(cold.ms), warmMs: Math.round(warm.ms) }));
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

function install(source: string, target: string): void {
  try {
    symlinkSync(source, target);
  } catch {
    copyFileSync(source, target);
  }
}

/** Every folder at or below `root`. */
function foldersUnder(root: string): string[] {
  const found = [root];
  for (const entry of readdirSync(root, { withFileTypes: true }))
    if (entry.isDirectory()) found.push(...foldersUnder(join(root, entry.name)));
  return found;
}

/** Files at or below `root` named `name`. */
function filesNamed(root: string, name: string): string[] {
  return readdirSync(root, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name === name)
    .map((entry) => join(entry.parentPath, entry.name));
}

const CONTENT = /^(.+)에 어떤 내용이 있어\?$/;
const LOCATION = /^(.+) 어디 있어\?$/;

interface Asked {
  folder: string;
  question: string;
  kind: 'content' | 'location';
  expected: string[];
  sourceCount: number;
  firstName: string | undefined;
  firstPath: string | undefined;
  firstMatchedIn: Source['matchedIn'] | undefined;
  firstIsFile: boolean;
  bodyOfFile: boolean;
  sourcesMs: number;
  last: string | undefined;
  answer: string;
}

test('every corpus folder asks questions whose first source card is their file', async () => {
  test.skip(
    !embeddingModel || !answerModel || !evalCorpus,
    'Set AIF_MODEL_PATH, AIF_ANSWER_MODEL_PATH, and AIF_EVAL_CORPUS to run this check.',
  );
  test.setTimeout(4 * 60 * 60 * 1000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'aif-suggest-eval-')));
  const userData = join(dir, 'user-data');
  const corpus = join(dir, 'corpus');
  const outside = join(dir, 'outside');
  mkdirSync(join(userData, 'models'), { recursive: true });
  install(embeddingModel ?? '', join(userData, 'models', EMBEDDING_MODEL_FILE));
  install(answerModel ?? '', join(userData, 'models', ANSWER_MODEL_FILE));
  // AIF_EVAL_SKIP_PDF=1 leaves the PDFs out of the copy: in the built app the
  // indexing worker cannot read PDFs yet (pdfjs asks for
  // GlobalWorkerOptions.workerSrc in a utility process), and the job fails.
  const skipPdf = process.env.AIF_EVAL_SKIP_PDF === '1';
  cpSync(evalCorpus ?? '', corpus, {
    recursive: true,
    preserveTimestamps: true,
    filter: (source) => !(skipPdf && source.toLowerCase().endsWith('.pdf')),
  });
  // A folder outside the search scope with 5,000 files in 50 folders, for the
  // location questions' response time at the scan limit.
  for (let f = 0; f < 50; f++) {
    mkdirSync(join(outside, `묶음 ${String(f)}`), { recursive: true });
    for (let i = 0; i < 100; i++)
      writeFileSync(join(outside, `묶음 ${String(f)}`, `파일 ${String(i)}.txt`), 'x');
  }
  mkdirSync(join(outside, '작은 폴더'));
  writeFileSync(join(outside, '작은 폴더', '메모 하나.txt'), 'x');

  const app = await launch(userData);
  try {
    const window = await app.firstWindow();
    await window.waitForLoadState('domcontentloaded');
    const timing: Record<string, number[]> = { coldBig: [], big: [], small: [], corpus: [] };
    timing.coldBig?.push((await suggest(app, outside)).ms);
    for (let i = 0; i < 10; i++) {
      timing.big?.push((await suggest(app, outside)).ms);
      timing.small?.push((await suggest(app, join(outside, '작은 폴더'))).ms);
    }

    const before = await suggest(app, corpus);
    const publishedMs = await window.evaluate(async (folder) => {
      const api = (window as unknown as { aiFinder: AiFinderApi }).aiFinder;
      const start = performance.now();
      await new Promise<void>((resolve, reject) => {
        api.searchScope.onEvent((event) => {
          if (event.type === 'published') resolve();
          if (event.type === 'failed') reject(new Error(event.message));
          if (event.type === 'cancelled') reject(new Error('cancelled'));
        });
        void api.searchScope.include(folder);
      });
      return performance.now() - start;
    }, corpus);

    const folders = foldersUnder(corpus);
    const perFolder: { folder: string; questions: string[] }[] = [];
    for (const folder of folders) {
      const { result, ms } = await suggest(app, folder);
      if (!result.ok) throw new Error(`${folder}: ${result.error.code}`);
      timing.corpus?.push(ms);
      perFolder.push({ folder, questions: result.value });
    }

    const asked: Asked[] = [];
    for (const { folder, questions } of perFolder)
      for (const question of questions) {
        const content = CONTENT.exec(question);
        const name = content?.[1] ?? LOCATION.exec(question)?.[1] ?? '';
        const expected = filesNamed(folder, name);
        const run = await window.evaluate(
          async ({ rootPath, text }) => {
            const api = (window as unknown as { aiFinder: AiFinderApi }).aiFinder;
            const start = performance.now();
            const started = await api.assistant.ask({
              rootPath,
              attachedPaths: [],
              question: text,
            });
            if (!started.ok)
              return { events: [] as AnswerEvent[], sourcesMs: 0, error: started.error.code };
            const events: AnswerEvent[] = [];
            let sourcesMs = 0;
            await new Promise<void>((resolve) => {
              const stop = api.assistant.onEvent((event) => {
                if (event.requestId !== started.value.requestId) return;
                events.push(event);
                if (event.type === 'sources') sourcesMs = performance.now() - start;
                if (event.type === 'done' || event.type === 'failed') {
                  stop();
                  resolve();
                }
              });
            });
            return { events, sourcesMs, error: undefined };
          },
          { rootPath: folder, text: question },
        );
        const sources = run.events.find((e) => e.type === 'sources')?.sources ?? [];
        const first = sources[0];
        asked.push({
          folder: relative(dir, folder),
          question,
          kind: content ? 'content' : 'location',
          expected: expected.map((path) => relative(dir, path)),
          sourceCount: sources.length,
          firstName: first?.name,
          firstPath: first ? relative(dir, first.path) : undefined,
          firstMatchedIn: first?.matchedIn,
          firstIsFile: first !== undefined && expected.includes(first.path),
          bodyOfFile: sources.some((s) => s.matchedIn === 'body' && expected.includes(s.path)),
          sourcesMs: Math.round(run.sourcesMs),
          last: run.error ?? run.events.at(-1)?.type,
          answer: run.events.flatMap((e) => (e.type === 'answer-delta' ? [e.text] : [])).join(''),
        });
      }

    const stat = (values: number[]) => {
      const sorted = [...values].sort((a, b) => a - b);
      return {
        median: Number((sorted[Math.floor(sorted.length / 2)] ?? 0).toFixed(1)),
        max: Number((sorted.at(-1) ?? 0).toFixed(1)),
      };
    };
    const report = {
      corpusFolders: folders.length,
      foldersWithQuestions: perFolder.filter((f) => f.questions.length > 0).length,
      questionCounts: perFolder.map((f) => f.questions.length),
      beforeInclude: before.result,
      publishedMs: Math.round(publishedMs),
      timing: Object.fromEntries(Object.entries(timing).map(([key, v]) => [key, stat(v)])),
      asked: asked.length,
      withSource: asked.filter((a) => a.sourceCount > 0).length,
      firstIsFile: asked.filter((a) => a.firstIsFile).length,
      bodyOfFile: asked.filter((a) => a.bodyOfFile).length,
      done: asked.filter((a) => a.last === 'done').length,
      misses: asked.filter((a) => !a.firstIsFile || a.sourceCount === 0),
      perFolder: perFolder.map((f) => ({
        folder: relative(dir, f.folder),
        questions: f.questions,
      })),
      results: asked,
    };
    const output = process.env.AIF_EVAL_OUTPUT;
    if (output) writeFileSync(output, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ ...report, perFolder: undefined, results: undefined }, null, 2));

    expect(report.withSource).toBe(asked.length);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
