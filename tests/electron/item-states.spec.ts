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
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import type { AiFinderApi } from '../../src/shared/api';

// `searchScope.itemStates` in the built app (AIF-65): main's handler and the
// indexing worker answer the marks next to names.

const modelPath = process.env.AIF_MODEL_PATH;

async function launch(userData: string): Promise<ElectronApplication> {
  return electron.launch({
    args: [join(import.meta.dirname, '../../out/main/index.js')],
    env: { ...process.env, AIF_USER_DATA_DIR: userData },
  });
}

/** Calls `searchScope.itemStates` in the window. */
async function itemStates(app: ElectronApplication, paths: unknown) {
  const window = await app.firstWindow();
  await window.waitForLoadState('domcontentloaded');
  return window.evaluate(
    (input) =>
      (window as unknown as { aiFinder: AiFinderApi }).aiFinder.searchScope.itemStates(
        input as string[],
      ),
    paths,
  );
}

test('answers ok with no marks outside the search scope, and rejects a relative path', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'aif-item-states-e2e-')));
  mkdirSync(join(dir, 'docs'));
  writeFileSync(join(dir, 'docs', 'memo.md'), '메모');
  const app = await launch(join(dir, 'user-data'));
  try {
    const paths = [join(dir, 'docs'), join(dir, 'docs', 'memo.md'), join(dir, 'nope.md')];
    expect(await itemStates(app, paths)).toEqual({
      ok: true,
      value: Object.fromEntries(paths.map((path) => [path, null])),
    });
    expect(await itemStates(app, ['docs/memo.md'])).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('marks a folder indexed for a published document two folders down, and a document it could not read as failed', async () => {
  test.skip(!modelPath, 'Set AIF_MODEL_PATH to the KURE-v1 GGUF file.');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'aif-item-states-e2e-')));
  const userData = join(dir, 'user-data');
  mkdirSync(join(userData, 'models'), { recursive: true });
  const installed = join(userData, 'models', 'KURE-v1-Q8_0.gguf');
  try {
    symlinkSync(modelPath ?? '', installed);
  } catch {
    // Windows allows symbolic links only in developer mode.
    copyFileSync(modelPath ?? '', installed);
  }
  const docs = join(dir, 'docs');
  mkdirSync(join(docs, 'a', 'b'), { recursive: true });
  mkdirSync(join(docs, 'nothing'));
  writeFileSync(join(docs, 'a', 'b', 'deep.md'), '제주 숙소 체크인은 오후 세 시부터다.');
  writeFileSync(join(docs, 'empty.md'), '');

  const app = await launch(userData);
  try {
    const window = await app.firstWindow();
    await window.waitForLoadState('domcontentloaded');
    const ended = await window.evaluate(async (path) => {
      const api = (window as unknown as { aiFinder: AiFinderApi }).aiFinder;
      const end = new Promise<string>((resolve) => {
        api.searchScope.onEvent((event) => {
          if (['published', 'cancelled', 'failed'].includes(event.type)) resolve(event.type);
        });
      });
      const started = await api.searchScope.include(path);
      if (!started.ok) throw new Error(started.error.message);
      return end;
    }, docs);
    expect(ended).toBe('published');

    const paths = [
      docs,
      join(docs, 'a'),
      join(docs, 'a', 'b'),
      join(docs, 'a', 'b', 'deep.md'),
      join(docs, 'nothing'),
      join(docs, 'empty.md'),
    ];
    expect(await itemStates(app, paths)).toEqual({
      ok: true,
      value: {
        [docs]: { state: 'indexed' },
        [join(docs, 'a')]: { state: 'indexed' },
        [join(docs, 'a', 'b')]: { state: 'indexed' },
        [join(docs, 'a', 'b', 'deep.md')]: { state: 'indexed' },
        [join(docs, 'nothing')]: null,
        [join(docs, 'empty.md')]: { state: 'failed', reason: 'empty' },
      },
    });
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
