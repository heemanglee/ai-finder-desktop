import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../../src/preload/mock';
import {
  SUMMARY_PENDING_MS,
  type SummaryBar,
  useBrowserStore,
} from '../../src/renderer/store/browser-store';
import { useViewStore } from '../../src/renderer/store/view-store';
import type { AiFinderApi } from '../../src/shared/api';
import type { ApiErrorCode, Result } from '../../src/shared/result';

// The summary bar in the browser store (MVP spec "요약 바 > 만드는 동안과 실패" and
// "AIF-64 시안에서 정한 화면 세부", preload API "폴더 요약" 동작 1, 4, 5). Each
// folderSummary call waits until the test answers it, so the order of answers
// and the 300 ms pending timer are under the test's control.

const PROJECT = '/홈/ai-finder';
const DESKTOP = `${PROJECT}/desktop`;
const HOME = '/홈';

interface Asked {
  path: string;
  answer: (result: Result<string | null>) => void;
}

/** The mock preload, with folderSummary answered by hand. */
function manualSummaries() {
  const api = createMockApi();
  const asked: Asked[] = [];
  const manual: AiFinderApi = {
    ...api,
    assistant: {
      ...api.assistant,
      folderSummary: (path) =>
        new Promise((resolve) => {
          asked.push({ path, answer: resolve });
        }),
    },
  };
  return { api: manual, asked };
}

const sentence = (text: string): Result<string | null> => ({ ok: true, value: text });
const failure = (code: ApiErrorCode): Result<string | null> => ({
  ok: false,
  error: { code, message: code },
});

const summary = (): SummaryBar => useBrowserStore.getState().summary;
const shown = (folder: string, text: string): SummaryBar => ({ state: 'shown', folder, text });

/** Lets resolved promises run without moving the fake clock. */
const settle = () => vi.advanceTimersByTimeAsync(0);

describe('summary bar', () => {
  let asked: Asked[];

  beforeEach(async () => {
    vi.useFakeTimers();
    useBrowserStore.setState(useBrowserStore.getInitialState(), true);
    useViewStore.setState(useViewStore.getInitialState(), true);
    const manual = manualSummaries();
    asked = manual.asked;
    vi.stubGlobal('window', { aiFinder: manual.api });
    await useBrowserStore.getState().start();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** Answers the last folderSummary call and lets the store take it. */
  async function answerLast(result: Result<string | null>) {
    asked.at(-1)?.answer(result);
    await settle();
  }

  it('shows the list before the summary comes, keeping the bar empty in its place', () => {
    const state = useBrowserStore.getState();
    expect(state.view?.folder.path).toBe(PROJECT);
    expect(asked.map((call) => call.path)).toEqual([PROJECT]);
    expect(summary()).toEqual({ state: 'waiting', folder: PROJECT });
  });

  it('says it is still looking after 300 ms, then shows the sentence when it comes', async () => {
    await vi.advanceTimersByTimeAsync(SUMMARY_PENDING_MS - 1);
    expect(summary()).toEqual({ state: 'waiting', folder: PROJECT });
    await vi.advanceTimersByTimeAsync(1);
    expect(summary()).toEqual({ state: 'pending', folder: PROJECT });

    await answerLast(sentence('빈 폴더예요.'));
    expect(summary()).toEqual(shown(PROJECT, '빈 폴더예요.'));
  });

  it('shows a sentence that comes within 300 ms at once, and never the pending text', async () => {
    await vi.advanceTimersByTimeAsync(SUMMARY_PENDING_MS - 1);
    await answerLast(sentence('빈 폴더예요.'));
    await vi.advanceTimersByTimeAsync(SUMMARY_PENDING_MS);

    expect(summary()).toEqual(shown(PROJECT, '빈 폴더예요.'));
  });

  it('clears the sentence at once when another folder opens', async () => {
    await answerLast(sentence('프로젝트 문장'));

    await useBrowserStore.getState().openFolder(DESKTOP);

    expect(summary()).toEqual({ state: 'waiting', folder: DESKTOP });
    await vi.advanceTimersByTimeAsync(SUMMARY_PENDING_MS);
    expect(summary()).toEqual({ state: 'pending', folder: DESKTOP });
  });

  it('keeps the sentence while the same folder is read again, without the pending text', async () => {
    await answerLast(sentence('이전 문장'));

    await useBrowserStore.getState().openFolder(PROJECT);
    expect(asked.map((call) => call.path)).toEqual([PROJECT, PROJECT]);
    await vi.advanceTimersByTimeAsync(SUMMARY_PENDING_MS * 10);
    expect(summary()).toEqual(shown(PROJECT, '이전 문장'));

    await answerLast(sentence('새 문장'));
    expect(summary()).toEqual(shown(PROJECT, '새 문장'));
  });

  it('asks again when main reports a change in the open folder, keeping the sentence meanwhile', async () => {
    await answerLast(sentence('이전 문장'));

    await useBrowserStore.getState().folderChanged(PROJECT);

    expect(asked.map((call) => call.path)).toEqual([PROJECT, PROJECT]);
    expect(summary()).toEqual(shown(PROJECT, '이전 문장'));
    await answerLast(sentence('새 문장'));
    expect(summary()).toEqual(shown(PROJECT, '새 문장'));
  });

  it('treats the same folder like another one when the bar had no sentence', async () => {
    await answerLast(failure('internal'));
    expect(summary()).toEqual({ state: 'hidden' });

    await useBrowserStore.getState().openFolder(PROJECT);

    expect(summary()).toEqual({ state: 'waiting', folder: PROJECT });
    await vi.advanceTimersByTimeAsync(SUMMARY_PENDING_MS);
    expect(summary()).toEqual({ state: 'pending', folder: PROJECT });
  });

  it('drops a late sentence for the folder opened before', async () => {
    await useBrowserStore.getState().openFolder(DESKTOP);
    const [project, desktop] = asked;

    desktop?.answer(sentence('desktop 문장'));
    await settle();
    project?.answer(sentence('프로젝트 문장'));
    await settle();

    expect(summary()).toEqual(shown(DESKTOP, 'desktop 문장'));
  });

  it('drops the answer to an earlier request for the same folder', async () => {
    await answerLast(sentence('처음 문장'));
    await useBrowserStore.getState().openFolder(PROJECT);
    await useBrowserStore.getState().openFolder(PROJECT);
    const [, second, third] = asked;

    third?.answer(sentence('마지막 문장'));
    await settle();
    second?.answer(sentence('늦은 문장'));
    await settle();

    expect(summary()).toEqual(shown(PROJECT, '마지막 문장'));
  });

  it('ignores cancelled and waits for the newer request', async () => {
    await answerLast(failure('cancelled'));
    expect(summary()).toEqual({ state: 'waiting', folder: PROJECT });
    await vi.advanceTimersByTimeAsync(SUMMARY_PENDING_MS);
    expect(summary()).toEqual({ state: 'pending', folder: PROJECT });
  });

  it.each(['not-found', 'access-denied', 'temporarily-unavailable', 'internal'] as const)(
    'hides the bar on %s without asking again',
    async (code) => {
      await answerLast(failure(code));
      await vi.advanceTimersByTimeAsync(SUMMARY_PENDING_MS * 10);

      expect(summary()).toEqual({ state: 'hidden' });
      expect(asked).toHaveLength(1);
      // The list stays.
      expect(useBrowserStore.getState().view?.entries).toHaveLength(5);
      expect(useBrowserStore.getState().error).toBeNull();
    },
  );

  it('hides the bar when the summary is null', async () => {
    await answerLast({ ok: true, value: null });

    expect(summary()).toEqual({ state: 'hidden' });
  });

  it('hides the bar when the IPC call rejects', async () => {
    const api = createMockApi();
    vi.stubGlobal('window', {
      aiFinder: {
        ...api,
        assistant: {
          ...api.assistant,
          folderSummary: () => Promise.reject(new Error('No handler')),
        },
      },
    });

    await useBrowserStore.getState().openFolder(HOME);

    expect(summary()).toEqual({ state: 'hidden' });
  });

  it('hides the bar when the open folder can no longer be read after a change', async () => {
    await answerLast(sentence('이전 문장'));
    const api = createMockApi();
    vi.stubGlobal('window', {
      aiFinder: {
        ...api,
        files: {
          ...api.files,
          listFolder: () =>
            Promise.resolve({ ok: false, error: { code: 'not-found', message: 'gone' } } as const),
        },
      },
    });

    await useBrowserStore.getState().folderChanged(PROJECT);

    expect(summary()).toEqual({ state: 'hidden' });
    expect(useBrowserStore.getState().error).toMatchObject({ code: 'not-found' });
  });

  it('does not ask for a folder expanded in the list or a column above the open one', async () => {
    const desktop = useBrowserStore.getState().view?.entries.find((e) => e.name === 'desktop');
    if (!desktop) throw new Error('No desktop folder');

    await useViewStore.getState().setExpanded(desktop, true);
    await useViewStore.getState().loadColumns([HOME, PROJECT]);

    expect(asked.map((call) => call.path)).toEqual([PROJECT]);
  });
});
