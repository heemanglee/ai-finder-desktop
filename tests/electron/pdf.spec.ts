import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, type ElectronApplication, expect, test } from '@playwright/test';
import type { AiFinderApi } from '../../src/shared/api';
import type { AnswerEvent } from '../../src/shared/assistant';
import type { IndexEvent } from '../../src/shared/search-scope';
import { ANSWER_MODEL_FILE, EMBEDDING_MODEL_FILE } from '../../src/workers/indexing/model-files';

// The built app reads PDFs in its indexing worker, an Electron utility process (AIF-71).
// pdfjs took that process for a web page and the whole job failed on the first PDF.

const embeddingModel = process.env.AIF_MODEL_PATH;
const answerModel = process.env.AIF_ANSWER_MODEL_PATH;
const fixture = (name: string) => join(import.meta.dirname, '../fixtures/pdf', name);

function install(source: string, target: string): void {
  try {
    symlinkSync(source, target);
  } catch {
    // Windows allows symbolic links only in developer mode.
    copyFileSync(source, target);
  }
}

async function launch(userData: string): Promise<ElectronApplication> {
  return electron.launch({
    args: [join(import.meta.dirname, '../../out/main/index.js')],
    env: { ...process.env, AIF_USER_DATA_DIR: userData },
  });
}

/** Includes the folder in the window and returns the job's events up to its end. */
async function include(app: ElectronApplication, folder: string): Promise<IndexEvent[]> {
  const window = await app.firstWindow();
  await window.waitForLoadState('domcontentloaded');
  return window.evaluate(async (path) => {
    const api = (window as unknown as { aiFinder: AiFinderApi }).aiFinder;
    const events: IndexEvent[] = [];
    await new Promise<void>((resolve, reject) => {
      api.searchScope.onEvent((event) => {
        events.push(event);
        if (['published', 'failed', 'cancelled'].includes(event.type)) resolve();
      });
      void api.searchScope.include(path).then((started) => {
        if (!started.ok) reject(new Error(started.error.message));
      });
    });
    return events;
  }, folder);
}

const skippedOf = (events: IndexEvent[]) =>
  events.flatMap((e) =>
    e.type === 'document-skipped' ? [{ path: e.path, reason: e.reason }] : [],
  );

// Runs in CI on macOS and Windows: a PDF without a text layer needs no model, so a
// stand-in model file is enough. Its "no-text-layer" skip shows that pdfjs opened the
// file and read its pages; before the fix the job failed, and a document-level catch
// alone would have reported it as "unreadable".
test('the worker of the built app opens a PDF without the models', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'aif-e2e-pdf-')));
  const userData = join(dir, 'user-data');
  const docs = join(dir, 'docs');
  mkdirSync(join(userData, 'models'), { recursive: true });
  // main checks only that the file exists. The worker loads it on the first text to embed.
  writeFileSync(join(userData, 'models', EMBEDDING_MODEL_FILE), 'not a GGUF model');
  mkdirSync(docs);
  const scan = join(docs, '스캔.pdf');
  copyFileSync(fixture('image-only.pdf'), scan);

  const app = await launch(userData);
  try {
    const events = await include(app, docs);
    const last = events.at(-1);
    expect(last?.type, JSON.stringify(last)).toBe('published');
    expect(skippedOf(events)).toEqual([{ path: scan, reason: 'no-text-layer' }]);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// Runs in CI on macOS and Windows: whether the worker reads the text of a PDF,
// including one whose only font is Korean. A stand-in model file passes main's
// check, and the worker fails to load it only once a document has text to embed.
// So the job fails at the embedding step with no document skipped. Before the fix
// pdfjs threw in this process and each PDF was skipped as "unreadable".
test('the worker of the built app reads the text of PDFs up to the embedding step', async () => {
  test.setTimeout(120_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'aif-e2e-pdf-')));
  const userData = join(dir, 'user-data');
  mkdirSync(join(userData, 'models'), { recursive: true });
  writeFileSync(join(userData, 'models', EMBEDDING_MODEL_FILE), 'not a GGUF model');
  // One PDF a folder: a job stops at its first document with text.
  const pdfs = ['arial-first.pdf', 'apple-sd-gothic-neo-only.pdf'].map((name, i) => {
    const folder = join(dir, `docs-${String(i)}`);
    mkdirSync(folder);
    const path = join(folder, `자료 ${String(i)}.pdf`);
    copyFileSync(fixture(name), path);
    return { folder, path };
  });

  const app = await launch(userData);
  try {
    for (const { folder, path } of pdfs) {
      const events = await include(app, folder);
      expect(skippedOf(events), path).toEqual([]);
      expect(events.filter((e) => e.type === 'document-started')).toMatchObject([{ path }]);
      // The stand-in model is what failed: node-llama-cpp read its header.
      expect(events.at(-1)).toMatchObject({
        type: 'failed',
        message: expect.stringContaining('GGUF'),
      });
    }
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a folder with PDFs is published and a PDF is a body source of a question', async () => {
  test.skip(
    !embeddingModel || !answerModel,
    'Set AIF_MODEL_PATH (KURE-v1) and AIF_ANSWER_MODEL_PATH (Qwen3.5-4B) to run this test.',
  );
  test.setTimeout(600_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'aif-e2e-pdf-')));
  const userData = join(dir, 'user-data');
  const docs = join(dir, 'docs');
  mkdirSync(join(userData, 'models'), { recursive: true });
  install(embeddingModel ?? '', join(userData, 'models', EMBEDDING_MODEL_FILE));
  install(answerModel ?? '', join(userData, 'models', ANSWER_MODEL_FILE));
  mkdirSync(join(docs, '업무'), { recursive: true });
  // File names share no word with the question, so a PDF source can only come from its text.
  const report = join(docs, '업무', '자료 1.pdf');
  copyFileSync(fixture('arial-first.pdf'), report);
  copyFileSync(fixture('apple-sd-gothic-neo-only.pdf'), join(docs, '자료 2.pdf'));
  copyFileSync(fixture('image-only.pdf'), join(docs, '스캔.pdf'));
  writeFileSync(join(docs, '메모.md'), '# 장보기\n\n우유, 달걀, 사과를 산다.');

  const app = await launch(userData);
  try {
    const indexEvents = await include(app, docs);
    const last = indexEvents.at(-1);
    expect(last?.type, JSON.stringify(last)).toBe('published');
    expect(skippedOf(indexEvents)).toEqual([
      { path: join(docs, '스캔.pdf'), reason: 'no-text-layer' },
    ]);
    expect(indexEvents.filter((e) => e.type === 'document-finished')).toHaveLength(3);

    const window = await app.firstWindow();
    const answerEvents = await window.evaluate(async (folder) => {
      const api = (window as unknown as { aiFinder: AiFinderApi }).aiFinder;
      const started = await api.assistant.ask({
        rootPath: folder,
        attachedPaths: [],
        question: '마케팅 비용은 얼마로 확정했어?',
      });
      if (!started.ok) throw new Error(started.error.message);
      const events: AnswerEvent[] = [];
      await new Promise<void>((resolve) => {
        api.assistant.onEvent((event) => {
          if (event.requestId !== started.value.requestId) return;
          events.push(event);
          if (event.type === 'done' || event.type === 'failed') resolve();
        });
      });
      return events;
    }, docs);

    const sources = answerEvents.find((e) => e.type === 'sources')?.sources ?? [];
    expect(sources.find((s) => s.path === report)).toMatchObject({ matchedIn: 'body' });
    console.log(JSON.stringify(sources.map((s) => [s.name, s.matchedIn])));
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
