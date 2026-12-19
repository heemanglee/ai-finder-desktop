import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../../../src/preload/mock';
import type { AnswerEvent, AskRequest, Conversation, Source } from '../../../src/shared/assistant';
import type { Result } from '../../../src/shared/result';
import { value } from './helpers';

const PROJECT = '/홈/ai-finder';
const TRAVEL = '/홈/여행';

function setup(options?: Parameters<typeof createMockApi>[0]) {
  const api = createMockApi(options);
  const events: AnswerEvent[] = [];
  api.assistant.onEvent((event) => events.push(event));
  return { api, events };
}

type MockApi = ReturnType<typeof createMockApi>;

/** Asks, lets the answer finish, and returns the sources sent with it. */
async function askAndFinish(api: MockApi, events: AnswerEvent[], request: AskRequest) {
  const started = value(await api.assistant.ask(request));
  await vi.advanceTimersByTimeAsync(480);
  const sent = events.find(
    (event) => event.type === 'sources' && event.requestId === started.requestId,
  );
  if (sent?.type !== 'sources') throw new Error('No sources were sent.');
  return { ...started, sources: sent.sources };
}

const AGENTS_QUESTION: AskRequest = {
  rootPath: PROJECT,
  attachedPaths: [],
  question: 'AGENTS.md의 작업 지침은 뭐야?',
};

function sourceNamed(conversation: Conversation, name: string) {
  const turn = conversation.turns[0];
  if (turn?.status !== 'answered') throw new Error('The first turn is not answered.');
  return turn.sources.find((source) => source.name === name);
}

function sentNamed(sources: Source[], name: string): Source {
  const source = sources.find((item) => item.name === name);
  if (!source) throw new Error(`No source named ${name}.`);
  return source;
}

describe('mock preload assistant', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-06T10:00:00+09:00') });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('suggests the prototype questions for ai-finder and file questions for a folder outside the scope', async () => {
    const { api } = setup();

    expect(value(await api.assistant.suggestedQuestions(PROJECT))).toEqual([
      'README.md에 어떤 내용이 있어?',
      'AGENTS.md의 작업 지침은 뭐야?',
      'CLAUDE.md에 어떤 내용이 있어?',
    ]);
    expect(value(await api.assistant.suggestedQuestions(TRAVEL))).toEqual([
      '제주 숙소 예약 확인서.pdf 파일은 어디 있어?',
      '이 폴더에 어떤 파일이 있어?',
      '하위 폴더에도 파일이 있어?',
    ]);
  });

  it('suggests the check-in question once the travel folder is published', async () => {
    const { api } = setup();
    value(await api.searchScope.include(TRAVEL));
    await vi.advanceTimersByTimeAsync(3000);

    expect(value(await api.assistant.suggestedQuestions(TRAVEL))[0]).toBe(
      '제주 숙소 체크인은 몇 시야?',
    );
  });

  it('writes the summary bar sentence by the rules main uses, as the prototype since AIF-64', async () => {
    const { api } = setup();
    const sentence = async (path: string) => value(await api.assistant.folderSummary(path));

    // Folders and files (01). desktop and docs hold the same number of items, so name order.
    expect(await sentence(PROJECT)).toBe(
      'desktop · docs 폴더에 Markdown, 이미지 파일이 있어요. 가장 최근에 바뀐 파일: AGENTS.md (2026년 12월 6일)',
    );
    // More than three named kinds get "등의". Equal counts keep the table's order.
    expect(await sentence('/홈')).toBe(
      'ai-finder · 여행 · 자료 보관함 폴더에 Markdown, PDF, 이미지 등의 파일이 있어요. 가장 최근에 바뀐 파일: AGENTS.md (2026년 12월 6일)',
    );
    expect(await sentence(TRAVEL)).toBe(
      '사진 폴더에 PDF, Markdown, 텍스트 등의 파일이 있어요. 가장 최근에 바뀐 파일: 숙소 주변 맛집.md (2026년 11월 28일)',
    );
    // An empty folder (15), folders without files (41), and files only (42).
    expect(await sentence(`${PROJECT}/desktop/tests`)).toBe('빈 폴더예요.');
    expect(await sentence(`${PROJECT}/desktop/src`)).toBe(
      'workers · main · preload 등의 폴더가 있어요. 안에 파일은 없어요.',
    );
    expect(await sentence(`${TRAVEL}/사진`)).toBe(
      '이미지 파일이 있어요. 가장 최근에 바뀐 파일: 성산일출봉.png (2026년 11월 28일)',
    );
  });

  it('names the file changed last, by time and not by the order files were added', async () => {
    const { api } = setup();
    value(
      await api.files.writeText({
        path: `${TRAVEL}/여행 준비물.txt`,
        text: '선크림',
        modifiedAt: '2026-11-28T03:00:00.000Z',
      }),
    );

    // Saved now (2026-12-06), so it comes before 숙소 주변 맛집.md, which wins the tie of 11월 28일.
    expect(value(await api.assistant.folderSummary(TRAVEL))).toMatch(
      /가장 최근에 바뀐 파일: 여행 준비물\.txt \(2026년 12월 6일\)$/,
    );
  });

  it('answers the summary after summaryDelayMs, and a newer request cancels the one waiting', async () => {
    const { api } = setup({ summaryDelayMs: 3000 });

    const first = api.assistant.folderSummary(PROJECT);
    await vi.advanceTimersByTimeAsync(1000);
    const second = api.assistant.folderSummary(TRAVEL);

    expect(await first).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    let answered: Result<string | null> | undefined;
    void second.then((result) => (answered = result));
    await vi.advanceTimersByTimeAsync(2999);
    expect(answered).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(answered?.ok && answered.value).toMatch(/^사진 폴더에/);
  });

  it('answers the summary without a timer by default', async () => {
    const { api } = setup();
    let answered: Result<string | null> | undefined;
    void api.assistant.folderSummary(PROJECT).then((result) => (answered = result));
    await Promise.resolve();
    await Promise.resolve();

    expect(answered).toMatchObject({ ok: true });
  });

  it('answers in stages with the prototype pauses, and sends the sources before the answer', async () => {
    const { api, events } = setup();

    const started = value(
      await api.assistant.ask({
        rootPath: PROJECT,
        attachedPaths: [],
        question: 'AGENTS.md의 작업 지침은 뭐야?',
      }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(events).toEqual([{ type: 'stage', requestId: started.requestId, stage: 'scope' }]);
    await vi.advanceTimersByTimeAsync(240);
    expect(events.at(-1)).toEqual({
      type: 'stage',
      requestId: started.requestId,
      stage: 'match',
      candidateCount: 9,
    });
    await vi.advanceTimersByTimeAsync(240);

    expect(events.map((event) => event.type)).toEqual([
      'stage',
      'stage',
      'stage',
      'sources',
      'answer-delta',
      'done',
    ]);
    const sources = events.find((event) => event.type === 'sources');
    expect(sources?.type === 'sources' && sources.sources[0]).toMatchObject({
      number: 1,
      name: 'AGENTS.md',
      path: `${PROJECT}/AGENTS.md`,
      relativeFolder: [],
      matchedIn: 'body',
      attached: false,
    });
    expect(events.find((event) => event.type === 'answer-delta')).toMatchObject({
      text: '‘AGENTS.md’에서 찾았어요. 문서에는 “이 파일이 있는 디렉토리를 프로젝트 작업 루트로 사용한다. 아래 경로는 모두 이 파일을 기준으로 한다.”라고 적혀 있어요 [1].',
    });
  });

  it('counts every file below the folder and the attached items once, of any format and without folders', async () => {
    const { api, events } = setup();
    const candidateCount = async (attachedPaths: string[]) => {
      const { requestId } = value(
        await api.assistant.ask({ rootPath: PROJECT, attachedPaths, question: '정리해줘' }),
      );
      await vi.advanceTimersByTimeAsync(480);
      const match = events.find(
        (event) =>
          event.type === 'stage' && event.stage === 'match' && event.requestId === requestId,
      );
      return match?.type === 'stage' && match.stage === 'match' ? match.candidateCount : undefined;
    };

    // README.md, AGENTS.md, CLAUDE.md, desktop/README.md, the MVP spec, and the four prototype files.
    expect(await candidateCount([])).toBe(9);
    // Items already below the folder are not counted twice.
    expect(await candidateCount([`${PROJECT}/README.md`, `${PROJECT}/docs`])).toBe(9);
    // An attached folder outside adds its files at every depth: four documents and a photo.
    expect(await candidateCount([TRAVEL])).toBe(14);
    expect(await candidateCount([TRAVEL, `${TRAVEL}/여행 준비물.txt`])).toBe(14);
  });

  it('answers that nothing matched for a document outside the search scope', async () => {
    const { api, events } = setup();

    value(
      await api.assistant.ask({
        rootPath: PROJECT,
        attachedPaths: [],
        question: '제주 숙소 체크인은 몇 시야?',
      }),
    );
    await vi.advanceTimersByTimeAsync(480);

    expect(events.find((event) => event.type === 'sources')).toMatchObject({ sources: [] });
    expect(events.find((event) => event.type === 'answer-delta')).toMatchObject({
      text: '이 폴더와 하위 폴더에서는 질문에 맞는 파일을 찾지 못했어요. 다른 폴더로 이동하거나 표현을 바꿔서 다시 물어봐 주세요.',
    });
  });

  it('answers from an attached file first and marks it as attached', async () => {
    const { api, events } = setup();

    value(
      await api.assistant.ask({
        rootPath: PROJECT,
        attachedPaths: [`${PROJECT}/README.md`],
        question: '이 문서 내용 정리해줘',
      }),
    );
    await vi.advanceTimersByTimeAsync(480);

    const sources = events.find((event) => event.type === 'sources');
    // The attached file comes first. Other documents that share words follow, as in the prototype.
    expect(sources?.type === 'sources' && sources.sources[0]).toMatchObject({
      number: 1,
      name: 'README.md',
      matchedIn: 'attachment',
      matchedTerms: [],
      attached: true,
      excerpt: expect.stringContaining('AI Finder is a local file browser') as unknown,
    });
  });

  it('keeps conversations with the fixed clock time, newest first', async () => {
    const { api } = setup();
    const first = value(
      await api.assistant.ask({ rootPath: PROJECT, attachedPaths: [], question: '첫 질문?' }),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    const second = value(
      await api.assistant.ask({ rootPath: TRAVEL, attachedPaths: [], question: '두 번째 질문' }),
    );
    await vi.advanceTimersByTimeAsync(480);

    expect(value(await api.assistant.conversations())).toEqual([
      {
        id: second.conversationId,
        title: '두 번째 질문',
        rootPath: TRAVEL,
        lastAskedAt: '2026-12-06T01:01:00.000Z',
      },
      {
        id: first.conversationId,
        title: '첫 질문',
        rootPath: PROJECT,
        lastAskedAt: '2026-12-06T01:00:00.000Z',
      },
    ]);
    const conversation = value(await api.assistant.conversation(first.conversationId));
    expect(conversation.turns).toEqual([
      expect.objectContaining({ question: '첫 질문?', askedAt: '2026-12-06T01:00:00.000Z' }),
    ]);
  });

  it('refuses to answer before the models are installed, and answers after install', async () => {
    const { api } = setup({ models: 'missing' });
    const statuses: unknown[] = [];
    api.models.onStatus((status) => statuses.push(status));
    const request = { rootPath: PROJECT, attachedPaths: [], question: '질문' };

    expect(await api.assistant.ask(request)).toMatchObject({
      ok: false,
      error: { code: 'model-not-installed' },
    });
    value(await api.models.install());
    // The download simulation ends after 10 seconds.
    await vi.advanceTimersByTimeAsync(10_000);

    expect(statuses.at(-1)).toEqual({
      embedding: { state: 'ready', totalBytes: 634_554_272 },
      answer: { state: 'ready', totalBytes: 3_032_091_584 },
    });
    expect((await api.assistant.ask(request)).ok).toBe(true);
  });

  it('reports both models missing with their file sizes, which add up to the 3.7 GB the notice shows', async () => {
    const { api } = setup({ models: 'missing' });
    const status = value(await api.models.status());
    expect(status).toEqual({
      embedding: { state: 'missing', totalBytes: 634_554_272 },
      answer: { state: 'missing', totalBytes: 3_032_091_584 },
    });
    expect(status.embedding.totalBytes + status.answer.totalBytes).toBe(3_666_645_856);
  });

  it('refuses include and refresh before the embedding model is installed, without making a job', async () => {
    const { api } = setup({ models: 'missing' });
    for (const result of [
      await api.searchScope.include(`${PROJECT}/CLAUDE.md`),
      await api.searchScope.refresh(),
    ])
      expect(result).toMatchObject({ ok: false, error: { code: 'model-not-installed' } });
    expect(value(await api.searchScope.jobs())).toEqual([]);
    // Removing an item needs no model.
    expect((await api.searchScope.exclude(PROJECT)).ok).toBe(true);

    value(await api.models.install());
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await api.searchScope.refresh()).ok).toBe(true);
  });

  it('opens the access settings on macOS and refuses on Windows', async () => {
    expect(await setup().api.system.openAccessSettings()).toEqual({ ok: true, value: null });
    expect(await setup({ platform: 'win32' }).api.system.openAccessSettings()).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
  });

  it('finds an edited file at once, as the prototype re-reads a saved document', async () => {
    const { api, events } = setup();
    const file = value(await api.files.readText(`${PROJECT}/CLAUDE.md`));
    value(await api.files.writeText({ ...file, text: '제주 숙소 체크인은 오후 3시다.' }));

    value(
      await api.assistant.ask({
        rootPath: PROJECT,
        attachedPaths: [],
        question: '제주 숙소 체크인은 몇 시야?',
      }),
    );
    await vi.advanceTimersByTimeAsync(480);

    const sources = events.find((event) => event.type === 'sources');
    expect(sources?.type === 'sources' && sources.sources[0]?.name).toBe('CLAUDE.md');
  });

  describe('conversation history', () => {
    it('saves the question as incomplete when it is asked, and as answered with sources before done', async () => {
      const { api, events } = setup();
      // What a renderer would see if it opened the conversation on `done`.
      const atDone: Promise<Result<Conversation>>[] = [];
      api.assistant.onEvent((event) => {
        if (event.type === 'done') atDone.push(api.assistant.conversation(started.conversationId));
      });

      const started = value(
        await api.assistant.ask({ ...AGENTS_QUESTION, attachedPaths: [`${PROJECT}/README.md`] }),
      );

      const asked = value(await api.assistant.conversation(started.conversationId));
      expect(asked.lastAskedAt).toBe('2026-12-06T01:00:00.000Z');
      expect(asked.turns).toEqual([
        {
          question: 'AGENTS.md의 작업 지침은 뭐야?',
          askedAt: '2026-12-06T01:00:00.000Z',
          attachedNames: ['README.md'],
          status: 'incomplete',
        },
      ]);

      await vi.advanceTimersByTimeAsync(480);
      const sent = events.find((event) => event.type === 'sources');
      const answerText = events.find((event) => event.type === 'answer-delta');
      if (sent?.type !== 'sources' || answerText?.type !== 'answer-delta') {
        throw new Error('The answer was not sent.');
      }
      const answered = {
        question: 'AGENTS.md의 작업 지침은 뭐야?',
        askedAt: '2026-12-06T01:00:00.000Z',
        attachedNames: ['README.md'],
        status: 'answered',
        answer: answerText.text,
        sources: sent.sources.map((source) => ({ ...source, fileState: 'available' })),
      };
      expect(sent.sources.length).toBeGreaterThan(0);
      // The conversation is already answered when `done` arrives.
      expect((await Promise.all(atDone)).map((result) => value(result).turns)).toEqual([
        [answered],
      ]);
      expect(value(await api.assistant.conversation(started.conversationId)).turns).toEqual([
        answered,
      ]);
    });

    it('saves an answer without sources as answered with no sources', async () => {
      const { api, events } = setup();
      const { conversationId } = await askAndFinish(api, events, {
        rootPath: PROJECT,
        attachedPaths: [],
        question: '제주 숙소 체크인은 몇 시야?',
      });

      expect(value(await api.assistant.conversation(conversationId)).turns).toEqual([
        expect.objectContaining({ status: 'answered', sources: [] }),
      ]);
    });

    it('shows a renamed or moved source file at its current path as available', async () => {
      const { api, events } = setup();
      const { conversationId, sources } = await askAndFinish(api, events, AGENTS_QUESTION);
      const saved = sentNamed(sources, 'AGENTS.md');

      value(await api.files.rename(`${PROJECT}/AGENTS.md`, '작업 지침.md'));
      value(
        await api.files.move({
          sources: [`${PROJECT}/작업 지침.md`],
          destinationFolder: `${PROJECT}/docs`,
        }),
      );

      const conversation = value(await api.assistant.conversation(conversationId));
      expect(sourceNamed(conversation, '작업 지침.md')).toEqual({
        ...saved,
        path: `${PROJECT}/docs/작업 지침.md`,
        name: '작업 지침.md',
        relativeFolder: ['docs'],
        fileState: 'available',
      });
    });

    it('counts the folder from the conversation root for a source moved outside it', async () => {
      const { api, events } = setup();
      const { conversationId, sources } = await askAndFinish(api, events, AGENTS_QUESTION);
      const saved = sentNamed(sources, 'AGENTS.md');

      value(await api.files.move({ sources: [`${PROJECT}/AGENTS.md`], destinationFolder: TRAVEL }));

      const conversation = value(await api.assistant.conversation(conversationId));
      expect(sourceNamed(conversation, 'AGENTS.md')).toEqual({
        ...saved,
        path: `${TRAVEL}/AGENTS.md`,
        relativeFolder: ['..', '여행'],
        fileState: 'available',
      });
    });

    it('shows a source file sent to the trash as missing with the values saved with the answer', async () => {
      const { api, events } = setup();
      const { conversationId, sources } = await askAndFinish(api, events, AGENTS_QUESTION);
      const saved = sentNamed(sources, 'AGENTS.md');

      value(await api.files.trash([`${PROJECT}/AGENTS.md`]));

      const conversation = value(await api.assistant.conversation(conversationId));
      expect(sourceNamed(conversation, 'AGENTS.md')).toEqual({ ...saved, fileState: 'missing' });
    });

    it('checks the source files again each time, without changing what was saved', async () => {
      const { api, events } = setup();
      const { conversationId, sources } = await askAndFinish(api, events, AGENTS_QUESTION);
      const saved = sentNamed(sources, 'AGENTS.md');

      value(await api.files.trash([`${PROJECT}/AGENTS.md`]));
      expect(
        sourceNamed(value(await api.assistant.conversation(conversationId)), 'AGENTS.md'),
      ).toMatchObject({ fileState: 'missing' });
      // Brought back from the trash, the file is found by its FileId again.
      value(await api.files.move({ sources: ['/휴지통/AGENTS.md'], destinationFolder: PROJECT }));

      expect(
        sourceNamed(value(await api.assistant.conversation(conversationId)), 'AGENTS.md'),
      ).toEqual({ ...saved, fileState: 'available' });
    });

    it('returns a copy, so changing it does not change the saved conversation', async () => {
      const { api, events } = setup();
      const { conversationId } = await askAndFinish(api, events, AGENTS_QUESTION);
      const before = value(await api.assistant.conversation(conversationId));

      const copy = value(await api.assistant.conversation(conversationId));
      copy.title = '바뀐 제목';
      copy.turns.pop();

      expect(value(await api.assistant.conversation(conversationId))).toEqual(before);
    });

    it('keeps the list order when an answer finishes or a conversation is opened', async () => {
      const { api, events } = setup();
      const first = await askAndFinish(api, events, AGENTS_QUESTION);
      await vi.advanceTimersByTimeAsync(60_000);
      const second = value(
        await api.assistant.ask({ rootPath: TRAVEL, attachedPaths: [], question: '준비물' }),
      );
      const listed = value(await api.assistant.conversations());
      expect(listed.map((summary) => summary.id)).toEqual([
        second.conversationId,
        first.conversationId,
      ]);

      await vi.advanceTimersByTimeAsync(480);
      value(await api.assistant.conversation(first.conversationId));
      await vi.advanceTimersByTimeAsync(60_000);
      value(await api.assistant.conversation(first.conversationId));

      expect(value(await api.assistant.conversations())).toEqual(listed);
    });

    it('moves a conversation to the top when a question is asked in it', async () => {
      const { api, events } = setup();
      const first = await askAndFinish(api, events, AGENTS_QUESTION);
      await vi.advanceTimersByTimeAsync(60_000);
      const second = await askAndFinish(api, events, { ...AGENTS_QUESTION, rootPath: TRAVEL });
      await vi.advanceTimersByTimeAsync(60_000);

      value(
        await api.assistant.ask({
          ...AGENTS_QUESTION,
          conversationId: first.conversationId,
          question: '더 알려줘',
        }),
      );

      expect(value(await api.assistant.conversations())).toMatchObject([
        { id: first.conversationId, lastAskedAt: '2026-12-06T01:02:00.960Z' },
        { id: second.conversationId },
      ]);
      expect(value(await api.assistant.conversation(first.conversationId)).turns).toMatchObject([
        { status: 'answered' },
        { question: '더 알려줘', status: 'incomplete' },
      ]);
    });

    it('returns not-found for a conversation that does not exist, in conversation and ask', async () => {
      const { api } = setup();

      expect(await api.assistant.conversation('conversation-404')).toMatchObject({
        ok: false,
        error: { code: 'not-found' },
      });
      expect(
        await api.assistant.ask({ ...AGENTS_QUESTION, conversationId: 'conversation-404' }),
      ).toMatchObject({ ok: false, error: { code: 'not-found' } });
      expect(value(await api.assistant.conversations())).toEqual([]);
    });

    it('saves nothing when ask fails', async () => {
      const { api, events } = setup();
      const missingItem = { ...AGENTS_QUESTION, attachedPaths: [`${PROJECT}/없는 파일.md`] };

      expect((await api.assistant.ask(missingItem)).ok).toBe(false);
      expect((await api.assistant.ask({ ...AGENTS_QUESTION, rootPath: '/홈/없는 폴더' })).ok).toBe(
        false,
      );
      expect(value(await api.assistant.conversations())).toEqual([]);

      const { conversationId } = await askAndFinish(api, events, AGENTS_QUESTION);
      const before = value(await api.assistant.conversation(conversationId));
      await vi.advanceTimersByTimeAsync(60_000);
      expect((await api.assistant.ask({ ...missingItem, conversationId })).ok).toBe(false);

      expect(value(await api.assistant.conversation(conversationId))).toEqual(before);
      expect(value(await api.assistant.conversations())).toEqual([
        expect.objectContaining({ id: conversationId, lastAskedAt: before.lastAskedAt }),
      ]);
    });

    it('returns the failed path with no event: the folder, the fixed folder, or the attached item', async () => {
      const { api, events } = setup();
      const missing = `${PROJECT}/없는 파일.md`;

      expect(await api.assistant.ask({ ...AGENTS_QUESTION, rootPath: '/홈/없는 폴더' })).toEqual({
        ok: false,
        error: { code: 'not-found', message: 'No folder at /홈/없는 폴더.', path: '/홈/없는 폴더' },
      });
      expect(
        await api.assistant.ask({
          ...AGENTS_QUESTION,
          attachedPaths: [`${PROJECT}/AGENTS.md`, missing],
        }),
      ).toMatchObject({ ok: false, error: { code: 'not-found', path: missing } });

      // A follow-up checks the folder fixed by the first question, not the one it is asked from.
      const { conversationId } = await askAndFinish(api, events, AGENTS_QUESTION);
      const before = events.length;
      expect(
        await api.assistant.ask({
          ...AGENTS_QUESTION,
          conversationId,
          rootPath: '/홈/없는 폴더',
          attachedPaths: [missing],
        }),
      ).toMatchObject({ ok: false, error: { code: 'not-found', path: missing } });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(events).toHaveLength(before);
    });

    it('checks the conversation before the models', async () => {
      const { api } = setup({ models: 'missing' });

      expect(
        await api.assistant.ask({ ...AGENTS_QUESTION, conversationId: 'conversation-404' }),
      ).toEqual({
        ok: false,
        error: { code: 'not-found', message: 'No conversation conversation-404.' },
      });
    });

    it('saves nothing when the models are not installed', async () => {
      const { api } = setup({ models: 'missing' });

      expect(await api.assistant.ask(AGENTS_QUESTION)).toMatchObject({
        ok: false,
        error: { code: 'model-not-installed' },
      });
      expect(value(await api.assistant.conversations())).toEqual([]);
    });
  });
});
