import { chmodSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, test } from '@playwright/test';

// The model and access calls in the built app, through the preload API (AIF-37).
// No model is installed in the temporary data folder, and nothing is downloaded:
// install is not called here (the downloader is tested against a local server in
// tests/main/models). `system.openAccessSettings` is not called either, because
// it would open System Settings in front of the person at the computer.

let app: ElectronApplication;
let dir: string;

test.beforeAll(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'aif-models-e2e-')));
  app = await electron.launch({
    args: [join(import.meta.dirname, '../../out/main/index.js')],
    env: { ...process.env, AIF_USER_DATA_DIR: join(dir, 'data') },
  });
});

test.afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

test('reports both models missing with their sizes, and refuses include and refresh without a job', async () => {
  const page = await app.firstWindow();
  const docs = join(dir, 'docs');
  mkdirSync(docs);

  const result = await page.evaluate(async (path) => {
    const api = window.aiFinder;
    return {
      status: await api.models.status(),
      include: await api.searchScope.include(path),
      refresh: await api.searchScope.refresh(),
      jobs: await api.searchScope.jobs(),
      hasOpenAccessSettings: typeof api.system.openAccessSettings === 'function',
    };
  }, docs);

  expect(result.status).toEqual({
    ok: true,
    value: {
      embedding: { state: 'missing', totalBytes: 634_554_272 },
      answer: { state: 'missing', totalBytes: 3_032_091_584 },
    },
  });
  expect(result.include).toMatchObject({ ok: false, error: { code: 'model-not-installed' } });
  expect(result.refresh).toMatchObject({ ok: false, error: { code: 'model-not-installed' } });
  expect(result.jobs).toEqual({ ok: true, value: [] });
  expect(result.hasOpenAccessSettings).toBe(true);
});

test('shows the install notice in the panel and blocks the question box without the models (AIF-45)', async () => {
  const page = await app.firstWindow();
  // "모델 내려받기" is not pressed: it would start the real download.
  await page.getByRole('button', { name: '문서 검색 패널' }).click();
  const panel = page.getByRole('complementary', { name: '파일 도우미' });
  await expect(panel.locator('#index-notice')).toContainText(
    '검색 모델을 내려받으면 질문할 수 있어요',
  );
  await expect(panel.locator('#index-notice')).toContainText('모델 2개(약 3.7GB)');
  await expect(panel.getByRole('button', { name: '모델 내려받기' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: '폴더에 대한 질문' })).toBeDisabled();
});

test('reports a folder the OS refuses to list as access-denied', async () => {
  test.skip(process.platform === 'win32', 'chmod does not deny listing on Windows.');
  const denied = join(dir, 'denied');
  mkdirSync(denied);
  chmodSync(denied, 0o000);
  try {
    let refused = false;
    try {
      readdirSync(denied);
    } catch {
      refused = true;
    }
    test.skip(!refused, 'This user can list the folder anyway (root).');
    const page = await app.firstWindow();
    const listed = await page.evaluate((path) => window.aiFinder.files.listFolder(path), denied);
    expect(listed).toMatchObject({ ok: false, error: { code: 'access-denied', path: denied } });
  } finally {
    chmodSync(denied, 0o755);
  }
});
