import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../../src/preload/mock';
import {
  askedAtLabel,
  conversationFailure,
  conversationsFailure,
  INCOMPLETE_ANSWER,
  savedAnswer,
  sourceLine,
  summaryLine,
} from '../../src/renderer/panel/history';
import { useAssistantStore } from '../../src/renderer/store/assistant-store';
import { useBrowserStore } from '../../src/renderer/store/browser-store';
import type { AiFinderApi } from '../../src/shared/api';
import type {
  Conversation,
  ConversationSource,
  ConversationSummary,
} from '../../src/shared/assistant';
import type { FileId } from '../../src/shared/files';
import type { ApiErrorCode, Result } from '../../src/shared/result';

const LIST_FAILED = '대화 기록을 불러오지 못했어요. 다시 열어 주세요.';
const NOT_FOUND = '이 대화를 찾을 수 없어요.';
const CONVERSATION_FAILED = '대화를 불러오지 못했어요. 다시 열어 주세요.';

function source(change: Partial<ConversationSource> = {}): ConversationSource {
  return {
    number: 1,
    fileId: '1:2' as FileId,
    path: '/홈/ai-finder/docs/specs/설계.md',
    name: '설계.md',
    relativeFolder: ['docs', 'specs'],
    matchedIn: 'body',
    matchedTerms: ['설계'],
    excerpt: '설계 문서다.',
    attached: false,
    fileState: 'available',
    ...change,
  };
}

/** A name-only match has no excerpt. */
function withoutExcerpt(item: ConversationSource): ConversationSource {
  const copy = { ...item };
  delete copy.excerpt;
  return copy;
}

const summary: ConversationSummary = {
  id: 'conversation-1',
  title: '설계 문서 찾아줘',
  rootPath: '/홈/ai-finder',
  lastAskedAt: '2026-12-06T01:00:00.000Z',
};

const conversation: Conversation = {
  ...summary,
  turns: [
    {
      question: '설계 문서 찾아줘',
      askedAt: summary.lastAskedAt,
      attachedNames: [],
      status: 'answered',
      answer: '설계 문서가 있어요 [1].',
      sources: [source()],
    },
  ],
};

const failure = (code: ApiErrorCode): Result<never> => ({
  ok: false,
  error: { code, message: code },
});

describe('history wording', () => {
  it('writes a source line as [n] relative path/name · excerpt', () => {
    expect(sourceLine(source())).toBe('[1] docs/specs/설계.md · 설계 문서다.');
    expect(sourceLine(source({ relativeFolder: [], number: 2 }))).toBe(
      '[2] 설계.md · 설계 문서다.',
    );
    const noExcerpt = withoutExcerpt(source());
    expect(sourceLine(noExcerpt)).toBe('[1] docs/specs/설계.md');
  });

  it('adds "파일을 찾을 수 없어요" at the end of a source whose file is missing', () => {
    expect(sourceLine(source({ fileState: 'missing' }))).toBe(
      '[1] docs/specs/설계.md · 설계 문서다. · 파일을 찾을 수 없어요',
    );
    const noExcerpt = withoutExcerpt(source({ fileState: 'missing' }));
    expect(sourceLine(noExcerpt)).toBe('[1] docs/specs/설계.md · 파일을 찾을 수 없어요');
  });

  it('shows only the incomplete wording for an incomplete turn, without source lines', () => {
    expect(
      savedAnswer({
        question: '질문',
        askedAt: summary.lastAskedAt,
        attachedNames: [],
        status: 'incomplete',
      }),
    ).toEqual({ answer: INCOMPLETE_ANSWER, sources: [] });
    expect(INCOMPLETE_ANSWER).toBe('답변이 완료되기 전에 기록된 질문입니다.');
  });

  it('shows the answer and its source lines for an answered turn, even an empty answer', () => {
    const [turn] = conversation.turns;
    if (turn?.status !== 'answered') throw new Error('no answered turn');
    expect(savedAnswer(turn)).toEqual({
      answer: '설계 문서가 있어요 [1].',
      sources: ['[1] docs/specs/설계.md · 설계 문서다.'],
    });
    expect(savedAnswer({ ...turn, answer: '', sources: [] })).toEqual({ answer: '', sources: [] });
  });

  it('writes the list line as the local time asked and the folder from home', () => {
    const local = (hours: number, minutes: number) =>
      new Date(2026, 11, 6, hours, minutes, 5).toISOString();
    expect(summaryLine({ ...summary, lastAskedAt: local(10, 0) }, '/홈')).toBe(
      '2026. 12. 6. 오전 10:00:05 · 홈 / ai-finder',
    );
    expect(askedAtLabel(local(0, 7))).toBe('2026. 12. 6. 오전 12:07:05');
    expect(askedAtLabel(local(12, 30))).toBe('2026. 12. 6. 오후 12:30:05');
    expect(askedAtLabel(local(23, 59))).toBe('2026. 12. 6. 오후 11:59:05');
    // Outside home the folder starts at the top.
    expect(summaryLine({ ...summary, rootPath: '/Volumes/USB/사진' }, '/홈')).toMatch(
      / · Volumes \/ USB \/ 사진$/,
    );
  });

  it('words a failed conversations() by code', () => {
    for (const code of ['internal', 'invalid-input', 'not-found', 'access-denied'] as const) {
      expect(conversationsFailure(code)).toBe(LIST_FAILED);
    }
    expect(conversationsFailure('cancelled')).toBeNull();
  });

  it('words a failed conversation(id) by code', () => {
    expect(conversationFailure('not-found')).toBe(NOT_FOUND);
    for (const code of ['internal', 'invalid-input', 'temporarily-unavailable'] as const) {
      expect(conversationFailure(code)).toBe(CONVERSATION_FAILED);
    }
    expect(conversationFailure('cancelled')).toBeNull();
  });
});

/** Replies the test sends by hand, in the order it chooses. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function withAssistant(change: Partial<AiFinderApi['assistant']>): AiFinderApi {
  const api = createMockApi();
  return { ...api, assistant: { ...api.assistant, ...change } };
}

const state = () => useAssistantStore.getState();

describe('history in the assistant store', () => {
  beforeEach(() => {
    useBrowserStore.setState(useBrowserStore.getInitialState(), true);
    state().newConversation();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('lists the conversations asked, opens one, and goes back to the list', async () => {
    vi.useFakeTimers();
    const api = createMockApi();
    vi.stubGlobal('window', { aiFinder: api });
    await useBrowserStore.getState().start();
    await state().ask('AGENTS.md의 작업 지침은 뭐야?');
    await vi.advanceTimersByTimeAsync(1000);

    await state().showHistory();
    expect(state().historyOpen).toBe(true);
    const { history } = state();
    if (history.view !== 'list' || !history.conversations) throw new Error('no list');
    expect(history.conversations.map((item) => item.title)).toEqual([
      'AGENTS.md의 작업 지침은 뭐야',
    ]);

    const [first] = history.conversations;
    if (!first) throw new Error('no conversation');
    await state().openConversation(first.id);
    expect(state().history).toMatchObject({
      view: 'detail',
      conversation: { turns: [{ status: 'answered', question: 'AGENTS.md의 작업 지침은 뭐야?' }] },
    });

    await state().showHistory();
    expect(state().history.view).toBe('list');
  });

  it('shows an empty list as loaded, and nothing while it is read', async () => {
    const reply = deferred<Result<ConversationSummary[]>>();
    vi.stubGlobal('window', { aiFinder: withAssistant({ conversations: () => reply.promise }) });

    const showing = state().showHistory();
    expect(state().history).toEqual({ view: 'list', conversations: null });
    reply.resolve({ ok: true, value: [] });
    await showing;
    expect(state().history).toEqual({ view: 'list', conversations: [] });
  });

  it.each(['internal', 'invalid-input', 'access-denied'] as const)(
    'shows the list failure when conversations() fails with %s',
    async (code) => {
      vi.stubGlobal('window', {
        aiFinder: withAssistant({ conversations: () => Promise.resolve(failure(code)) }),
      });
      await state().showHistory();
      expect(state().history).toEqual({ view: 'list-failed', message: LIST_FAILED });
    },
  );

  it('shows the list failure when the conversations() call is rejected', async () => {
    vi.stubGlobal('window', {
      aiFinder: withAssistant({ conversations: () => Promise.reject(new Error('no handler')) }),
    });
    await state().showHistory();
    expect(state().history).toEqual({ view: 'list-failed', message: LIST_FAILED });
  });

  it('shows nothing when conversations() is cancelled', async () => {
    vi.stubGlobal('window', {
      aiFinder: withAssistant({ conversations: () => Promise.resolve(failure('cancelled')) }),
    });
    await state().showHistory();
    expect(state().history).toEqual({ view: 'list', conversations: null });
  });

  it('reads the list again when the history is closed and opened again', async () => {
    const conversations = vi
      .fn<AiFinderApi['assistant']['conversations']>()
      .mockResolvedValueOnce(failure('internal'))
      .mockResolvedValueOnce({ ok: true, value: [summary] });
    vi.stubGlobal('window', { aiFinder: withAssistant({ conversations }) });

    state().toggleHistory();
    await vi.waitFor(() => {
      expect(state().history.view).toBe('list-failed');
    });
    state().toggleHistory();
    expect(state().historyOpen).toBe(false);
    state().toggleHistory();
    await vi.waitFor(() => {
      expect(state().history).toEqual({ view: 'list', conversations: [summary] });
    });
    expect(conversations).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['not-found', NOT_FOUND],
    ['internal', CONVERSATION_FAILED],
    ['invalid-input', CONVERSATION_FAILED],
    ['temporarily-unavailable', CONVERSATION_FAILED],
  ] as const)(
    'shows the detail failure when conversation(id) fails with %s',
    async (code, message) => {
      vi.stubGlobal('window', {
        aiFinder: withAssistant({
          conversations: () => Promise.resolve({ ok: true, value: [summary] }),
          conversation: () => Promise.resolve(failure(code)),
        }),
      });
      await state().showHistory();
      await state().openConversation(summary.id);
      expect(state().history).toEqual({ view: 'detail-failed', message });
    },
  );

  it('shows the detail failure when the conversation(id) call is rejected', async () => {
    vi.stubGlobal('window', {
      aiFinder: withAssistant({
        conversations: () => Promise.resolve({ ok: true, value: [summary] }),
        conversation: () => Promise.reject(new Error('no handler')),
      }),
    });
    await state().showHistory();
    await state().openConversation(summary.id);
    expect(state().history).toEqual({ view: 'detail-failed', message: CONVERSATION_FAILED });
  });

  it('stays on the list when conversation(id) is cancelled', async () => {
    vi.stubGlobal('window', {
      aiFinder: withAssistant({
        conversations: () => Promise.resolve({ ok: true, value: [summary] }),
        conversation: () => Promise.resolve(failure('cancelled')),
      }),
    });
    await state().showHistory();
    await state().openConversation(summary.id);
    expect(state().history).toEqual({ view: 'list', conversations: [summary] });
  });

  it('ignores a list that arrives after the history was closed', async () => {
    const replies = [
      deferred<Result<ConversationSummary[]>>(),
      deferred<Result<ConversationSummary[]>>(),
    ];
    let call = 0;
    vi.stubGlobal('window', {
      aiFinder: withAssistant({
        conversations: () => replies[call++]?.promise ?? new Promise(() => {}),
      }),
    });

    const first = state().showHistory();
    state().toggleHistory();
    replies[0]?.resolve({ ok: true, value: [summary] });
    await first;
    expect(state().historyOpen).toBe(false);
    expect(state().history).toEqual({ view: 'list', conversations: null });

    // Opened again: the first reply, late, does not replace the second.
    const second = state().showHistory();
    replies[1]?.resolve(failure('internal'));
    await second;
    expect(state().history).toEqual({ view: 'list-failed', message: LIST_FAILED });
  });

  it('ignores a late failure of the list after the history was closed', async () => {
    const reply = deferred<Result<ConversationSummary[]>>();
    vi.stubGlobal('window', { aiFinder: withAssistant({ conversations: () => reply.promise }) });

    const showing = state().showHistory();
    state().toggleHistory();
    reply.reject(new Error('late'));
    await showing;
    expect(state().history).toEqual({ view: 'list', conversations: null });
  });

  it('ignores a conversation that arrives after another one was chosen', async () => {
    const other: Conversation = { ...conversation, id: 'conversation-2', title: '다른 대화' };
    const replies = new Map([
      [conversation.id, deferred<Result<Conversation>>()],
      [other.id, deferred<Result<Conversation>>()],
    ]);
    vi.stubGlobal('window', {
      aiFinder: withAssistant({
        conversations: () => Promise.resolve({ ok: true, value: [summary] }),
        conversation: (id) => replies.get(id)?.promise ?? new Promise(() => {}),
      }),
    });
    await state().showHistory();

    const first = state().openConversation(conversation.id);
    const second = state().openConversation(other.id);
    replies.get(other.id)?.resolve({ ok: true, value: other });
    await second;
    replies.get(conversation.id)?.resolve(failure('not-found'));
    await first;
    expect(state().history).toEqual({ view: 'detail', conversation: other });
  });

  it('ignores a conversation that arrives after the history was closed', async () => {
    const reply = deferred<Result<Conversation>>();
    vi.stubGlobal('window', {
      aiFinder: withAssistant({
        conversations: () => Promise.resolve({ ok: true, value: [summary] }),
        conversation: () => reply.promise,
      }),
    });
    await state().showHistory();

    const opening = state().openConversation(summary.id);
    state().toggleHistory();
    reply.resolve({ ok: true, value: conversation });
    await opening;
    expect(state().historyOpen).toBe(false);
    expect(state().history).toEqual({ view: 'list', conversations: [summary] });
  });

  it('closes the history for a new conversation and ignores its late list', async () => {
    const reply = deferred<Result<ConversationSummary[]>>();
    vi.stubGlobal('window', { aiFinder: withAssistant({ conversations: () => reply.promise }) });

    const showing = state().showHistory();
    state().newConversation();
    reply.resolve({ ok: true, value: [summary] });
    await showing;
    expect(state().historyOpen).toBe(false);
    expect(state().history).toEqual({ view: 'list', conversations: null });
  });
});
