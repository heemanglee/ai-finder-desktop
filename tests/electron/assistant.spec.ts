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

test('conversations are saved with the real models, kept across restarts, and follow an edited source', async () => {
  test.skip(
    !embeddingModel || !answerModel,
    'Set AIF_MODEL_PATH (KURE-v1) and AIF_ANSWER_MODEL_PATH (Qwen3.5-4B) to run this test.',
  );
  test.setTimeout(900_000);
  const dir = mkdtempSync(join(tmpdir(), 'aif-e2e-history-'));
  const userData = join(dir, 'user-data');
  const docs = join(dir, 'docs');
  mkdirSync(join(userData, 'models'), { recursive: true });
  install(embeddingModel ?? '', join(userData, 'models', EMBEDDING_MODEL_FILE));
  install(answerModel ?? '', join(userData, 'models', ANSWER_MODEL_FILE));
  mkdirSync(join(docs, '여행'), { recursive: true });
  const booking = join(docs, '여행', '제주 예약 확인서.md');
  writeFileSync(
    booking,
    [
      '# 제주 바다 숙소 예약 확인서',
      '체크인은 오후 3시부터, 체크아웃은 오전 11시까지입니다.',
      '조식은 오전 7시부터 9시 30분까지 1층 식당에서 제공합니다.',
      '수영장은 오전 9시부터 오후 8시까지 이용할 수 있습니다.',
      '공항 셔틀은 매일 오전 10시와 오후 2시에 출발합니다.',
      '반려동물은 동반할 수 없습니다.',
    ].join('\n\n'),
  );

  let app = await launch(userData);
  try {
    let window = await app.firstWindow();
    await window.waitForLoadState('domcontentloaded');
    // 1. A question answered by the real models is saved before done.
    const first = await window.evaluate(async (folder) => {
      const api = (window as unknown as { aiFinder: AiFinderApi }).aiFinder;
      await new Promise<void>((resolve) => {
        api.searchScope.onEvent((event) => {
          if (event.type === 'published') resolve();
        });
        void api.searchScope.include(folder);
      });
      const started = await api.assistant.ask({
        rootPath: folder,
        attachedPaths: [],
        question: '제주 숙소 체크인은 몇 시야?',
      });
      if (!started.ok) throw new Error(started.error.code);
      const events: AnswerEvent[] = [];
      await new Promise<void>((resolve) => {
        api.assistant.onEvent((event) => {
          if (event.requestId !== started.value.requestId) return;
          events.push(event);
          if (event.type === 'done' || event.type === 'failed') resolve();
        });
      });
      const streamed = events.flatMap((e) => (e.type === 'answer-delta' ? [e.text] : [])).join('');
      return {
        conversationId: started.value.conversationId,
        last: events.at(-1)?.type,
        streamed,
        saved: await api.assistant.conversation(started.value.conversationId),
      };
    }, docs);
    expect(first.last).toBe('done');
    expect(first.saved).toMatchObject({
      ok: true,
      value: {
        title: '제주 숙소 체크인은 몇 시야',
        rootPath: docs,
        turns: [
          {
            status: 'answered',
            answer: first.streamed,
            sources: [{ path: booking, fileState: 'available' }],
          },
        ],
      },
    });
    const savedSource = first.saved.ok ? first.saved.value.turns[0] : undefined;
    const savedFileId =
      savedSource?.status === 'answered' ? savedSource.sources[0]?.fileId : undefined;

    // 2. The source is saved in the editor, which gives it a new FileId.
    const edited = await window.evaluate(
      async ({ path, conversationId }) => {
        const api = (window as unknown as { aiFinder: AiFinderApi }).aiFinder;
        const read = await api.files.readText(path);
        if (!read.ok) throw new Error(read.error.code);
        const written = await api.files.writeText({
          ...read.value,
          text: `${read.value.text}\n\n주차는 숙소 앞 마당에 할 수 있습니다.`,
        });
        if (!written.ok) throw new Error(written.error.code);
        return {
          newId: written.value.id,
          saved: await api.assistant.conversation(conversationId),
        };
      },
      { path: booking, conversationId: first.conversationId },
    );
    expect(edited.newId).not.toBe(savedFileId);
    expect(edited.saved).toMatchObject({
      ok: true,
      value: {
        turns: [{ sources: [{ fileId: savedFileId, path: booking, fileState: 'available' }] }],
      },
    });

    // 3. The app quits while a follow-up is being answered: its sources were
    // sent and the answer model is writing. The model answers in one
    // sentence, which streams together with done, so the quit does not wait
    // for text. That streamed text is not saved is checked with the real
    // database in tests/main/assistant/conversations.test.ts.
    const quitWhile = await window.evaluate(async (conversationId) => {
      const api = (window as unknown as { aiFinder: AiFinderApi }).aiFinder;
      const started = await api.assistant.ask({
        conversationId,
        rootPath: '/',
        attachedPaths: [],
        question:
          '제주 숙소 예약 확인서의 체크인, 조식, 수영장, 셔틀, 반려동물 안내를 하나씩 자세히 알려줘',
      });
      if (!started.ok) throw new Error(started.error.code);
      return new Promise<string>((resolve) => {
        api.assistant.onEvent((event) => {
          if (event.requestId !== started.value.requestId) return;
          if (event.type === 'sources' || event.type === 'done' || event.type === 'failed')
            resolve(event.type);
        });
      });
    }, first.conversationId);
    await app.close();
    expect(quitWhile).toBe('sources');

    // 4. The next run lists the conversation with both turns.
    app = await launch(userData);
    window = await app.firstWindow();
    await window.waitForLoadState('domcontentloaded');
    const after = await window.evaluate(async (conversationId) => {
      const api = (window as unknown as { aiFinder: AiFinderApi }).aiFinder;
      return {
        list: await api.assistant.conversations(),
        conversation: await api.assistant.conversation(conversationId),
      };
    }, first.conversationId);
    expect(after.list).toMatchObject({
      ok: true,
      value: [{ id: first.conversationId, title: '제주 숙소 체크인은 몇 시야' }],
    });
    expect(after.conversation).toMatchObject({
      ok: true,
      value: {
        turns: [
          {
            status: 'answered',
            answer: first.streamed,
            sources: [{ fileId: savedFileId, path: booking, fileState: 'available' }],
          },
          { status: 'incomplete' },
        ],
      },
    });
    const incomplete = after.conversation.ok ? after.conversation.value.turns[1] : undefined;
    expect(incomplete).not.toHaveProperty('answer');
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
