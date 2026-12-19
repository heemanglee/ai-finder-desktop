import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../../src/preload/mock';
import { progressText } from '../../src/renderer/panel/answer-turn';
import { locateFile, useAssistantStore } from '../../src/renderer/store/assistant-store';
import { useBrowserStore } from '../../src/renderer/store/browser-store';
import { useModelStore } from '../../src/renderer/store/model-store';
import type { AiFinderApi } from '../../src/shared/api';
import type { AnswerEvent } from '../../src/shared/assistant';

/** Starts the browser in the prototype's ai-finder folder and connects the panel to the API's events. */
async function start(api: AiFinderApi) {
  vi.stubGlobal('window', { aiFinder: api });
  await useBrowserStore.getState().start();
  return api.assistant.onEvent((event) => {
    useAssistantStore.getState().receive(event);
  });
}

const turns = () => useAssistantStore.getState().turns;

describe('assistant store', () => {
  let stop: (() => void) | undefined;

  beforeEach(() => {
    useBrowserStore.setState(useBrowserStore.getInitialState(), true);
    useAssistantStore.getState().newConversation();
    useAssistantStore.setState({ suggestions: [] });
  });
  afterEach(() => {
    stop?.();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('loads the suggested questions of the open folder', async () => {
    stop = await start(createMockApi());

    await useAssistantStore.getState().loadSuggestions('/홈/ai-finder');

    expect(useAssistantStore.getState().suggestions).toEqual([
      'README.md에 어떤 내용이 있어?',
      'AGENTS.md의 작업 지침은 뭐야?',
      'CLAUDE.md에 어떤 내용이 있어?',
    ]);
  });

  it('shows the scope step as soon as a question is sent, then follows the events to the answer', async () => {
    vi.useFakeTimers();
    stop = await start(createMockApi());
    useAssistantStore.getState().setDraft('  AGENTS.md의 작업 지침은 뭐야?  ');

    const asking = useAssistantStore.getState().ask();
    // Before ask returns: the question and the first step are already shown.
    expect(turns()).toHaveLength(1);
    expect(turns()[0]).toMatchObject({ question: 'AGENTS.md의 작업 지침은 뭐야?', stage: 'scope' });
    expect(useAssistantStore.getState()).toMatchObject({
      draft: '',
      busy: true,
      conversation: { rootPath: '/홈/ai-finder' },
    });
    await asking;

    await vi.advanceTimersByTimeAsync(1000);

    const [turn] = turns();
    if (!turn) throw new Error('no turn');
    expect(turn.stage).toBe('done');
    expect(progressText(turn, 'ai-finder')).toBe('검색 완료 · 파일 9개 확인 · 관련 파일 1개');
    expect(turn.sources?.map((source) => source.name)).toEqual(['AGENTS.md']);
    expect(turn.marks['/홈/ai-finder/AGENTS.md']).toEqual({ state: 'indexed' });
    expect(useAssistantStore.getState().busy).toBe(false);
    expect(useAssistantStore.getState().conversation?.id).toBe('conversation-1');
  });

  it('keeps the conversation folder and id for the next question', async () => {
    vi.useFakeTimers();
    const api = createMockApi();
    const ask = vi.spyOn(api.assistant, 'ask');
    stop = await start(api);

    await useAssistantStore.getState().ask('AGENTS.md의 작업 지침은 뭐야?');
    await vi.advanceTimersByTimeAsync(1000);
    await useBrowserStore.getState().openFolder('/홈/ai-finder/docs');
    await useAssistantStore.getState().ask('README 요약해줘');

    expect(ask).toHaveBeenLastCalledWith({
      conversationId: 'conversation-1',
      rootPath: '/홈/ai-finder',
      attachedPaths: [],
      question: 'README 요약해줘',
    });
  });

  it('does not send while an answer is on its way or the question is blank', async () => {
    vi.useFakeTimers();
    const api = createMockApi();
    const ask = vi.spyOn(api.assistant, 'ask');
    stop = await start(api);

    await useAssistantStore.getState().ask('   ');
    await useAssistantStore.getState().ask('첫 질문');
    await useAssistantStore.getState().ask('둘째 질문');

    expect(ask).toHaveBeenCalledTimes(1);
    expect(turns()).toHaveLength(1);
  });

  it('matches events that arrive before ask returns the request id', async () => {
    const api = createMockApi();
    const listeners = new Set<(event: AnswerEvent) => void>();
    const emit = (event: AnswerEvent) => {
      for (const listener of listeners) listener(event);
    };
    const early: AiFinderApi = {
      ...api,
      assistant: {
        ...api.assistant,
        onEvent: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        ask: () => {
          // Over IPC the events can come first. Another request's events must not be applied.
          emit({ type: 'stage', requestId: 'other', stage: 'match', candidateCount: 99 });
          emit({ type: 'stage', requestId: 'r1', stage: 'scope' });
          emit({ type: 'stage', requestId: 'r1', stage: 'match', candidateCount: 3 });
          emit({ type: 'sources', requestId: 'r1', sources: [] });
          emit({ type: 'answer-delta', requestId: 'r1', text: '찾지 못했어요.' });
          emit({ type: 'done', requestId: 'r1' });
          return Promise.resolve({ ok: true, value: { requestId: 'r1', conversationId: 'c1' } });
        },
      },
    };
    stop = await start(early);

    await useAssistantStore.getState().ask('질문');

    expect(turns()[0]).toMatchObject({
      requestId: 'r1',
      stage: 'done',
      candidateCount: 3,
      answer: '찾지 못했어요.',
      sources: [],
    });
    expect(useAssistantStore.getState().busy).toBe(false);
  });

  it('shows why ask failed in place of the progress', async () => {
    stop = await start(createMockApi({ models: 'missing' }));

    await useAssistantStore.getState().ask('질문');

    const [turn] = turns();
    if (!turn) throw new Error('no turn');
    expect(turn.stage).toBe('failed');
    expect(progressText(turn, 'ai-finder')).toBe('모델을 내려받은 뒤에 물어볼 수 있어요.');
    expect(turn.failureSettings).toBe(false);
    expect(useAssistantStore.getState().busy).toBe(false);
  });

  it('shows the install notice too when ask finds the models missing', async () => {
    // The states were never read, as when models.status() failed.
    useModelStore.setState({ statuses: null, installFailed: false });
    stop = await start(createMockApi({ models: 'missing' }));

    await useAssistantStore.getState().ask('질문');

    expect(useModelStore.getState().statuses).toEqual({
      embedding: { state: 'missing', totalBytes: 634_554_272 },
      answer: { state: 'missing', totalBytes: 3_032_091_584 },
    });
  });

  it.each([
    ['darwin', 'access-denied', true],
    ['win32', 'access-denied', false],
    ['darwin', 'temporarily-unavailable', false],
  ] as const)('on %s, %s gets 설정 열기 after the text: %s', async (platform, code, settings) => {
    const api = createMockApi({ platform });
    stop = await start({
      ...api,
      assistant: {
        ...api.assistant,
        ask: () => Promise.resolve({ ok: false, error: { code, message: code } }),
      },
    });
    useModelStore.setState({ statuses: null, installFailed: false });

    await useAssistantStore.getState().ask('질문');

    expect(turns()[0]?.failureSettings).toBe(settings);
    // Only model-not-installed brings the install notice.
    expect(useModelStore.getState().statuses).toBeNull();
  });

  it('names the attachment when an attached item is gone, and keeps the new conversation unsaved', async () => {
    const api = createMockApi();
    const ask = vi.spyOn(api.assistant, 'ask');
    stop = await start(api);
    const store = useAssistantStore.getState();
    store.attach({ path: '/홈/ai-finder/없는 파일.md', name: '없는 파일.md', kind: 'file' });
    store.setDraft('이 문서 요약해줘');

    await store.ask();

    const [turn] = turns();
    if (!turn) throw new Error('no turn');
    expect(progressText(turn, 'ai-finder')).toBe(
      '첨부한 항목을 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.',
    );
    // The input and the chips are cleared as when the question is sent.
    expect(useAssistantStore.getState()).toMatchObject({
      draft: '',
      attachments: [],
      busy: false,
      // No conversation was started, so its folder is not fixed.
      conversation: { id: null, rootPath: null },
    });

    // The failed question was not saved, so the next one starts a new conversation.
    await useAssistantStore.getState().ask('다시 물어볼게');
    expect(ask.mock.lastCall?.[0]).not.toHaveProperty('conversationId');
  });

  it('uses the folder wording when the conversation folder is gone', async () => {
    stop = await start(createMockApi());
    useAssistantStore.setState({ conversation: { id: null, rootPath: '/홈/없는 폴더' } });

    await useAssistantStore.getState().ask('질문');

    const [turn] = turns();
    if (!turn) throw new Error('no turn');
    expect(progressText(turn, '없는 폴더')).toBe(
      '폴더를 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.',
    );
  });

  it('lets the next question follow the open folder after the first question failed', async () => {
    vi.useFakeTimers();
    const api = createMockApi();
    const ask = vi.spyOn(api.assistant, 'ask');
    stop = await start(api);
    await useBrowserStore.getState().openFolder('/홈/ai-finder/docs');
    // The open folder is moved to the trash before the question is sent.
    await api.files.trash(['/홈/ai-finder/docs']);

    await useAssistantStore.getState().ask('명세 찾아줘');

    expect(ask.mock.lastCall?.[0]).toMatchObject({ rootPath: '/홈/ai-finder/docs' });
    const [failed] = turns();
    if (!failed) throw new Error('no turn');
    expect(progressText(failed, 'docs')).toBe(
      '폴더를 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.',
    );
    expect(useAssistantStore.getState().conversation).toEqual({ id: null, rootPath: null });

    await useBrowserStore.getState().openFolder('/홈/ai-finder');
    await useAssistantStore.getState().ask('AGENTS.md의 작업 지침은 뭐야?');
    await vi.advanceTimersByTimeAsync(1000);

    expect(ask.mock.lastCall?.[0]).toMatchObject({ rootPath: '/홈/ai-finder' });
    expect(ask.mock.lastCall?.[0]).not.toHaveProperty('conversationId');
    // The failed question and its text stay in the thread.
    expect(turns().map((turn) => turn.stage)).toEqual(['failed', 'done']);
    // Once main has started the conversation, its folder is fixed.
    expect(useAssistantStore.getState().conversation).toEqual({
      id: 'conversation-1',
      rootPath: '/홈/ai-finder',
    });
  });

  it('keeps the folder fixed at send time when the browser moves while ask is pending', async () => {
    vi.useFakeTimers();
    const api = createMockApi();
    const realAsk = api.assistant.ask.bind(api.assistant);
    let release: () => void = () => undefined;
    const ask = vi.spyOn(api.assistant, 'ask').mockImplementation(async (request) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return realAsk(request);
    });
    stop = await start(api);

    const asking = useAssistantStore.getState().ask('AGENTS.md의 작업 지침은 뭐야?');
    // The browser moves to another folder before main answers.
    await useBrowserStore.getState().openFolder('/홈/ai-finder/docs');
    expect(useAssistantStore.getState().conversation).toEqual({
      id: null,
      rootPath: '/홈/ai-finder',
    });
    release();
    await asking;
    await vi.advanceTimersByTimeAsync(1000);

    expect(ask.mock.lastCall?.[0]).toMatchObject({ rootPath: '/홈/ai-finder' });
    expect(turns().map((turn) => turn.stage)).toEqual(['done']);
    expect(useAssistantStore.getState().conversation).toEqual({
      id: 'conversation-1',
      rootPath: '/홈/ai-finder',
    });
  });

  it('follows the folder open after a pending first ask fails', async () => {
    const api = createMockApi({ models: 'missing' });
    let release: () => void = () => undefined;
    const realAsk = api.assistant.ask.bind(api.assistant);
    const ask = vi.spyOn(api.assistant, 'ask').mockImplementation(async (request) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return realAsk(request);
    });
    stop = await start(api);

    const asking = useAssistantStore.getState().ask('질문');
    await useBrowserStore.getState().openFolder('/홈/ai-finder/docs');
    release();
    await asking;

    expect(ask.mock.lastCall?.[0]).toMatchObject({ rootPath: '/홈/ai-finder' });
    expect(turns().map((turn) => turn.stage)).toEqual(['failed']);
    // No conversation was started, so the next question follows the folder now open.
    expect(useAssistantStore.getState().conversation).toEqual({ id: null, rootPath: null });

    const next = useAssistantStore.getState().ask('다시 물어볼게');
    release();
    await next;
    expect(ask.mock.lastCall?.[0]).toMatchObject({ rootPath: '/홈/ai-finder/docs' });
    expect(ask.mock.lastCall?.[0]).not.toHaveProperty('conversationId');
  });

  it('keeps the conversation when the conversation being continued is gone', async () => {
    stop = await start(createMockApi());
    useAssistantStore.setState({ conversation: { id: 'gone', rootPath: '/홈/ai-finder' } });

    await useAssistantStore.getState().ask('질문');

    const [turn] = turns();
    if (!turn) throw new Error('no turn');
    expect(progressText(turn, 'ai-finder')).toBe(
      '이전 대화를 찾을 수 없어요. 새 대화에서 다시 물어봐 주세요.',
    );
    // The panel does not switch to a new conversation by itself.
    expect(useAssistantStore.getState().conversation).toEqual({
      id: 'gone',
      rootPath: '/홈/ai-finder',
    });
  });

  it('ignores the events of the old conversation after 새 대화', async () => {
    vi.useFakeTimers();
    stop = await start(createMockApi());

    await useAssistantStore.getState().ask('AGENTS.md의 작업 지침은 뭐야?');
    useAssistantStore.getState().newConversation();
    await vi.advanceTimersByTimeAsync(1000);

    expect(useAssistantStore.getState()).toMatchObject({
      turns: [],
      conversation: null,
      busy: false,
    });
  });

  it('attaches each dragged item once and sends the attachments with the next question', async () => {
    const api = createMockApi();
    const ask = vi.spyOn(api.assistant, 'ask');
    stop = await start(api);
    const readme = { path: '/홈/ai-finder/README.md', name: 'README.md', kind: 'file' } as const;

    const store = useAssistantStore.getState();
    store.attach(readme);
    store.attach(readme);
    store.attach({ path: '/홈/ai-finder/docs', name: 'docs', kind: 'folder' });
    expect(useAssistantStore.getState().attachments.map((item) => item.name)).toEqual([
      'README.md',
      'docs',
    ]);
    store.detach('/홈/ai-finder/docs');
    await store.ask('이 문서 내용 정리해줘');

    expect(ask).toHaveBeenCalledWith(
      expect.objectContaining({ attachedPaths: ['/홈/ai-finder/README.md'] }),
    );
    expect(turns()[0]?.attachedNames).toEqual(['README.md']);
    expect(useAssistantStore.getState().attachments).toEqual([]);
  });
});

describe('opening a source', () => {
  beforeEach(() => {
    useBrowserStore.setState(useBrowserStore.getInitialState(), true);
    useAssistantStore.getState().newConversation();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('finds the file in its folder listing', async () => {
    vi.stubGlobal('window', { aiFinder: createMockApi() });

    const found = await locateFile('/홈/ai-finder/AGENTS.md');

    expect(found).toMatchObject({
      ok: true,
      folder: '/홈/ai-finder',
      entry: { name: 'AGENTS.md' },
    });
  });

  it('reports not-found for a file that left its folder', async () => {
    const api = createMockApi();
    vi.stubGlobal('window', { aiFinder: api });
    await api.files.trash(['/홈/ai-finder/AGENTS.md']);

    expect(await locateFile('/홈/ai-finder/AGENTS.md')).toEqual({ ok: false, code: 'not-found' });
  });

  it('shows the reason on the card when 열기 or 폴더에서 보기 fails, and keeps the folder shown', async () => {
    vi.useFakeTimers();
    const api = createMockApi();
    const denied: AiFinderApi = {
      ...api,
      files: {
        ...api.files,
        listFolder: (path) =>
          path === '/홈/ai-finder/docs/superpowers/specs'
            ? Promise.resolve({
                ok: false,
                error: { code: 'access-denied', message: 'EACCES', path },
              } as const)
            : api.files.listFolder(path),
      },
    };
    const stop = await start(denied);
    await useAssistantStore.getState().ask('MVP 명세의 프로젝트 목표를 찾아줘');
    await vi.advanceTimersByTimeAsync(1000);
    const [turn] = turns();
    const spec = turn?.sources?.[0];
    if (!turn || !spec) throw new Error('no source');
    expect(spec.name).toBe('2026-12-06-ai-finder-mvp-design.md');

    await useAssistantStore.getState().revealSource(turn.key, spec.path);
    // On macOS (the mock's platform) 설정 열기 follows the text.
    expect(useAssistantStore.getState().sourceErrors).toEqual({
      [`${String(turn.key)}-1`]: { text: '이 파일을 열 수 있는 권한이 없어요.', settings: true },
    });
    expect(useBrowserStore.getState().view?.folder.path).toBe('/홈/ai-finder');

    await useAssistantStore.getState().openSource(turn.key, spec.path);
    expect(Object.values(useAssistantStore.getState().sourceErrors)).toEqual([
      { text: '이 파일을 열 수 있는 권한이 없어요.', settings: true },
    ]);
    stop();
  });
});
