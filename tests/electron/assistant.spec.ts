import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, type ElectronApplication, expect, test } from '@playwright/test';
import type { AiFinderApi } from '../../src/shared/api';
import type { AnswerEvent } from '../../src/shared/assistant';
import { ANSWER_MODEL_FILE, EMBEDDING_MODEL_FILE } from '../../src/workers/indexing/model-files';

const embeddingModel = process.env.AIF_MODEL_PATH;
const answerModel = process.env.AIF_ANSWER_MODEL_PATH;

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

test('a question before the models are installed fails with model-not-installed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aif-e2e-ask-'));
  const app = await launch(join(dir, 'user-data'));
  try {
    const window = await app.firstWindow();
    await window.waitForLoadState('domcontentloaded');
    const results = await window.evaluate(async (folder) => {
      const api = (window as unknown as { aiFinder: AiFinderApi }).aiFinder;
      return [
        await api.assistant.ask({ rootPath: folder, attachedPaths: [], question: '질문' }),
        await api.assistant.ask({ rootPath: 'relative', attachedPaths: [], question: '질문' }),
      ];
    }, dir);
    expect(results[0]).toMatchObject({ ok: false, error: { code: 'model-not-installed' } });
    expect(results[1]).toMatchObject({ ok: false, error: { code: 'invalid-input' } });
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the prototype question is answered with its source by the real models', async () => {
  test.skip(
    !embeddingModel || !answerModel,
    'Set AIF_MODEL_PATH (KURE-v1) and AIF_ANSWER_MODEL_PATH (Qwen3.5-4B) to run this test.',
  );
  test.setTimeout(600_000);
  const dir = mkdtempSync(join(tmpdir(), 'aif-e2e-ask-'));
  const userData = join(dir, 'user-data');
  const docs = join(dir, 'docs');
  mkdirSync(join(userData, 'models'), { recursive: true });
  install(embeddingModel ?? '', join(userData, 'models', EMBEDDING_MODEL_FILE));
  install(answerModel ?? '', join(userData, 'models', ANSWER_MODEL_FILE));
  mkdirSync(join(docs, '여행'), { recursive: true });
  mkdirSync(join(docs, '업무'), { recursive: true });
  writeFileSync(
    join(docs, '여행', '제주 예약 확인서.md'),
    '# 제주 바다 숙소 예약 확인서\n\n체크인은 오후 3시부터, 체크아웃은 오전 11시까지입니다.',
  );
  writeFileSync(join(docs, '업무', '분기 회의록.md'), '다음 분기 마케팅 예산을 검토했다.');

  const app = await launch(userData);
  try {
    const window = await app.firstWindow();
    await window.waitForLoadState('domcontentloaded');
    const result = await window.evaluate(async (folder) => {
      const api = (window as unknown as { aiFinder: AiFinderApi }).aiFinder;
      await new Promise<void>((resolve) => {
        api.searchScope.onEvent((event) => {
          if (event.type === 'published') resolve();
        });
        void api.searchScope.include(folder);
      });
      const events: AnswerEvent[] = [];
      const start = performance.now();
      let sourcesMs = 0;
      const started = await api.assistant.ask({
        rootPath: folder,
        attachedPaths: [],
        question: '제주 숙소 체크인은 몇 시야?',
      });
      if (!started.ok) return { started, events, sourcesMs };
      await new Promise<void>((resolve) => {
        api.assistant.onEvent((event) => {
          if (event.requestId !== started.value.requestId) return;
          events.push(event);
          if (event.type === 'sources') sourcesMs = performance.now() - start;
          if (event.type === 'done' || event.type === 'failed') resolve();
        });
      });
      return { started, events, sourcesMs };
    }, docs);

    expect(result.started.ok).toBe(true);
    const { events } = result;
    expect(events.at(-1)?.type, JSON.stringify(events.at(-1))).toBe('done');
    const sources = events.find((e) => e.type === 'sources')?.sources ?? [];
    expect(sources[0]?.name).toBe('제주 예약 확인서.md');
    const answer = events.flatMap((e) => (e.type === 'answer-delta' ? [e.text] : [])).join('');
    expect(answer).toMatch(/3시|15시|세 시/);
    expect(answer).toContain('[1]');
    console.log(JSON.stringify({ sourcesMs: Math.round(result.sourcesMs), answer }));
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
