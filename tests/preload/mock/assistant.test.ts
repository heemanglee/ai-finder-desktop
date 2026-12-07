import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../../../src/preload/mock';
import type { AnswerEvent } from '../../../src/shared/assistant';
import { value } from './helpers';

const PROJECT = '/홈/ai-finder';
const TRAVEL = '/홈/여행';

function setup(options?: Parameters<typeof createMockApi>[0]) {
  const api = createMockApi(options);
  const events: AnswerEvent[] = [];
  api.assistant.onEvent((event) => events.push(event));
  return { api, events };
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

  it('writes the summary bar text from folder and document names', async () => {
    const { api } = setup();

    expect(value(await api.assistant.folderSummary(`${PROJECT}/desktop`))).toBe(
      'tests · src · main · preload · renderer · shared · workers · indexing 폴더에 걸쳐 README 자료가 있습니다.',
    );
    expect(value(await api.assistant.folderSummary(`${PROJECT}/desktop/tests`))).toBe(
      '빈 폴더입니다.',
    );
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

    expect(statuses).toEqual([{ embedding: { state: 'ready' }, answer: { state: 'ready' } }]);
    expect((await api.assistant.ask(request)).ok).toBe(true);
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
});
