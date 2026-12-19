import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi, type MockApiOptions } from '../../src/preload/mock';
import { FolderFailureView } from '../../src/renderer/FileView';
import { folderFailure } from '../../src/renderer/folder-failure';
import { useBrowserStore } from '../../src/renderer/store/browser-store';
import { useViewStore } from '../../src/renderer/store/view-store';
import type { AiFinderApi, AppPlatform } from '../../src/shared/api';
import type { FolderListing } from '../../src/shared/files';
import type { ApiErrorCode, Result } from '../../src/shared/result';

// The list area when the open folder cannot be read (MVP spec "열린 폴더를 읽지 못할 때"
// and "모델 설치, 접근 권한, 일시적 실패 안내", AIF-61). Folders are removed or renamed
// in the mock's sample tree, which `listFolder` then reports as main would.

const PROJECT = '/홈/ai-finder';
const HOME = '/홈';
const MISSING = '/홈/없음';
const README = `${PROJECT}/README.md`;

const NOT_FOUND = '폴더를 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.';
const DENIED = '이 폴더를 열 수 있는 권한이 없어요.';
const ACCESS_HELP =
  'macOS가 막은 항목이라면 시스템 설정의 ‘전체 디스크 접근 권한’에서 AI Finder를 켜 주세요.';
const UNAVAILABLE = '지금은 이 폴더를 열 수 없어요.';
const UNAVAILABLE_HELP = '외장 드라이브나 네트워크 위치라면 다시 연결한 뒤 다시 시도해 주세요.';

const state = () => useBrowserStore.getState();
const history = () => ({ backStack: state().backStack, forwardStack: state().forwardStack });

describe('folderFailure', () => {
  it.each([
    ['not-found', { title: NOT_FOUND, help: null, retry: false, settings: false }],
    ['access-denied', { title: DENIED, help: ACCESS_HELP, retry: false, settings: true }],
    [
      'temporarily-unavailable',
      { title: UNAVAILABLE, help: UNAVAILABLE_HELP, retry: true, settings: false },
    ],
    ['internal', { title: '폴더를 열지 못했어요.', help: null, retry: false, settings: false }],
  ] as const)('says why for %s on macOS', (code, failure) => {
    expect(folderFailure(code, 'darwin')).toEqual(failure);
  });

  it('leaves the Full Disk Access line and 설정 열기 out on Windows, which has no such setting', () => {
    expect(folderFailure('access-denied', 'win32')).toEqual({
      title: DENIED,
      help: null,
      retry: false,
      settings: false,
    });
    expect(folderFailure('temporarily-unavailable', 'win32')).toMatchObject({
      help: UNAVAILABLE_HELP,
      retry: true,
    });
  });

  it.each(['cancelled', 'invalid-input'] as const)('shows nothing for %s', (code) => {
    expect(folderFailure(code, 'darwin')).toBeNull();
    expect(folderFailure(code, 'win32')).toBeNull();
  });
});

interface Asked {
  path: string;
  answer: (result: Result<string | null>) => void;
}

/** The mock preload with folderSummary answered by hand and listFolder replaceable. */
function testApi(options: MockApiOptions = {}) {
  const base = createMockApi(options);
  const asked: Asked[] = [];
  const listed: string[] = [];
  const readFolder: AiFinderApi['files']['listFolder'] = (path) => base.files.listFolder(path);
  let listFolder = readFolder;
  const api: AiFinderApi = {
    ...base,
    files: {
      ...base.files,
      listFolder: (path) => {
        listed.push(path);
        return listFolder(path);
      },
    },
    assistant: {
      ...base.assistant,
      folderSummary: (path) =>
        new Promise((resolve) => {
          asked.push({ path, answer: resolve });
        }),
    },
  };
  return {
    api,
    base,
    asked,
    listed,
    failListing(code: ApiErrorCode) {
      listFolder = () => Promise.resolve({ ok: false, error: { code, message: code } });
    },
    restoreListing() {
      listFolder = readFolder;
    },
  };
}

const sentence = (text: string): Result<string | null> => ({ ok: true, value: text });
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * What the list area draws for the store's error now, or '' when it shows the
 * list. FileView picks this view for an error (tests/ui/unreadable-folder.spec.ts).
 */
function notice(platform: AppPlatform = 'darwin'): string {
  const { error } = state();
  const failure = error && folderFailure(error.code, platform);
  return failure
    ? renderToStaticMarkup(createElement(FolderFailureView, { failure, onRetry: () => undefined }))
    : '';
}

describe('a folder that cannot be read', () => {
  let mock: ReturnType<typeof testApi>;

  async function startWith(options: MockApiOptions = {}) {
    mock = testApi(options);
    vi.stubGlobal('window', { aiFinder: mock.api });
    await state().start();
    // The first folder shows its sentence and one item is selected.
    mock.asked.at(-1)?.answer(sentence('첫 화면 문장'));
    await flush();
    useBrowserStore.setState({ selectedPaths: [README] });
    useViewStore.setState({ selected: [README], focus: README, anchor: README });
  }

  beforeEach(() => {
    useBrowserStore.setState(useBrowserStore.getInitialState(), true);
    useViewStore.setState(useViewStore.getInitialState(), true);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows not-found in place of the old list when the open folder is removed outside the app', async () => {
    await startWith();
    expect(notice()).toBe('');

    await mock.base.files.trash([PROJECT]);
    await state().folderChanged(PROJECT);

    expect(state().view).toEqual({
      folder: { path: PROJECT, name: 'ai-finder' },
      entries: [],
      marks: {},
    });
    expect(state().error).toMatchObject({ code: 'not-found' });
    expect(state().summary).toEqual({ state: 'hidden' });
    expect(notice()).toBe(
      `<div id="view" class="view"></div><p id="empty"><span class="empty-title">${NOT_FOUND}</span></p>`,
    );
  });

  it('shows the same when Back opens a folder that is gone, and stays on it', async () => {
    await startWith();
    await state().openFolder(HOME);
    await mock.base.files.rename(PROJECT, '옮긴 폴더');

    await state().goBack();

    // The path bar and the title still show the folder: the app has not moved elsewhere.
    expect(state().view?.folder).toEqual({ path: PROJECT, name: 'ai-finder' });
    expect(history()).toEqual({ backStack: [], forwardStack: [HOME] });
    expect(notice()).toContain(NOT_FOUND);
  });

  it('records the history to a folder that failed to open, like any folder opened', async () => {
    await startWith();

    await state().openFolder(MISSING);

    expect(state().view?.folder).toEqual({ path: MISSING, name: '없음' });
    expect(history()).toEqual({ backStack: [PROJECT], forwardStack: [] });
    await state().goBack();
    expect(state().view?.folder.path).toBe(PROJECT);
    expect(history()).toEqual({ backStack: [], forwardStack: [MISSING] });
  });

  it('clears the list, the selection, and the sentence of the folder before, and hides the bar', async () => {
    await startWith();
    expect(state().summary).toEqual({ state: 'shown', folder: PROJECT, text: '첫 화면 문장' });

    await state().openFolder(MISSING);

    expect(state().view?.entries).toEqual([]);
    expect(state().selectedPaths).toEqual([]);
    expect(useViewStore.getState()).toMatchObject({ selected: [], focus: null, anchor: null });
    expect(state().summary).toEqual({ state: 'hidden' });
    // No summary is asked for the folder that failed.
    expect(mock.asked.map((call) => call.path)).toEqual([PROJECT]);
  });

  it('clears the selection and the expanded rows when the same folder fails to read again', async () => {
    await startWith();
    const docs = await mock.base.files.listFolder(`${PROJECT}/docs`);
    if (!docs.ok) throw new Error(docs.error.message);
    // An item inside a row expanded in the list view is selected.
    const inside = `${PROJECT}/docs/superpowers`;
    useViewStore.setState({
      expanded: { [`${PROJECT}/docs`]: { entries: docs.value.entries, marks: {} } },
      selected: [inside],
      focus: inside,
      anchor: inside,
    });

    mock.failListing('access-denied');
    await state().folderChanged(PROJECT);

    expect(state().selectedPaths).toEqual([]);
    const { selected, focus, anchor, expanded } = useViewStore.getState();
    expect({ selected, focus, anchor, expanded }).toEqual({
      selected: [],
      focus: null,
      anchor: null,
      expanded: {},
    });
    expect(state().summary).toEqual({ state: 'hidden' });
    expect(notice()).toContain(
      `<span class="empty-title">${DENIED}</span><span class="empty-help">${ACCESS_HELP}</span>`,
    );
  });

  it('drops a late sentence for the folder before when another folder fails to open', async () => {
    mock = testApi();
    vi.stubGlobal('window', { aiFinder: mock.api });
    await state().start();
    const late = mock.asked.at(-1);

    await state().openFolder(MISSING);
    late?.answer(sentence('늦게 온 문장'));
    await flush();

    expect(state().summary).toEqual({ state: 'hidden' });
  });

  it('drops a late sentence for the same folder when it fails to read again', async () => {
    await startWith();
    await mock.base.files.createFolder(PROJECT, '새 폴더');
    await state().folderChanged(PROJECT);
    const late = mock.asked.at(-1);
    expect(late?.path).toBe(PROJECT);

    mock.failListing('temporarily-unavailable');
    await state().folderChanged(PROJECT);
    late?.answer(sentence('늦게 온 문장'));
    await flush();

    expect(state().summary).toEqual({ state: 'hidden' });
  });

  it('shows the list again when the same folder opens again, and asks for its summary anew', async () => {
    await startWith();
    mock.failListing('temporarily-unavailable');
    await state().folderChanged(PROJECT);
    const listedBefore = mock.listed.length;

    mock.restoreListing();
    await state().openFolder(PROJECT);

    expect(mock.listed.length).toBe(listedBefore + 1);
    expect(state().error).toBeNull();
    expect(state().view?.entries.map((entry) => entry.name)).toContain('README.md');
    expect(history()).toEqual({ backStack: [], forwardStack: [] });
    // As for a folder without a sentence: the bar waits in its place for the new one.
    expect(state().summary).toEqual({ state: 'waiting', folder: PROJECT });
    expect(mock.asked.at(-1)?.path).toBe(PROJECT);
    mock.asked.at(-1)?.answer(sentence('다시 읽은 문장'));
    await flush();
    expect(state().summary).toEqual({ state: 'shown', folder: PROJECT, text: '다시 읽은 문장' });
  });

  it('offers 다시 시도 for temporarily-unavailable only', async () => {
    await startWith();

    mock.failListing('temporarily-unavailable');
    await state().folderChanged(PROJECT);
    expect(notice()).toContain(
      `<p id="empty"><span class="empty-title">${UNAVAILABLE}</span><span class="empty-help">${UNAVAILABLE_HELP}</span><button type="button" class="empty-action">다시 시도</button></p>`,
    );

    for (const code of ['not-found', 'access-denied', 'internal'] as const) {
      mock.failListing(code);
      await state().folderChanged(PROJECT);
      expect(notice()).not.toContain('다시 시도');
    }
  });

  it('offers the access line and 설정 열기 for access-denied on macOS', async () => {
    await startWith();
    mock.failListing('access-denied');
    await state().folderChanged(PROJECT);

    expect(notice()).toContain(
      `<p id="empty"><span class="empty-title">${DENIED}</span><span class="empty-help">${ACCESS_HELP}</span><button type="button" class="empty-action">설정 열기</button></p>`,
    );
    for (const code of ['not-found', 'temporarily-unavailable', 'internal'] as const) {
      mock.failListing(code);
      await state().folderChanged(PROJECT);
      expect(notice()).not.toContain('설정 열기');
    }
  });

  it('shows the access line only on macOS', async () => {
    await startWith({ platform: 'win32' });
    mock.failListing('access-denied');
    await state().folderChanged(PROJECT);

    expect(notice('win32')).toContain(
      `<p id="empty"><span class="empty-title">${DENIED}</span></p>`,
    );
  });

  it.each(['cancelled', 'invalid-input'] as const)(
    'keeps the folder, the list, and the history for %s',
    async (code) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      await startWith();
      const before = state().view;

      mock.failListing(code);
      await state().openFolder(HOME);
      await state().folderChanged(PROJECT);

      expect(state().view).toBe(before);
      expect(state().error).toBeNull();
      expect(history()).toEqual({ backStack: [], forwardStack: [] });
      expect(state().summary).toEqual({ state: 'shown', folder: PROJECT, text: '첫 화면 문장' });
      // invalid-input is a bug: it is logged, not shown.
      expect(warn).toHaveBeenCalledTimes(code === 'invalid-input' ? 2 : 0);
      warn.mockRestore();
    },
  );

  it('keeps the open folder when only the sidebar fails to load', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const base = createMockApi();
    vi.stubGlobal('window', {
      aiFinder: {
        ...base,
        files: {
          ...base.files,
          sidebarPlaces: () => Promise.reject(new Error("No handler for 'files:sidebarPlaces'")),
        },
      },
    });

    await state().start();

    expect(state().error).toBeNull();
    expect(state().view?.entries.length).toBeGreaterThan(0);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});

describe('mock scenario queries denied and unavailable', () => {
  const code = <T>(result: Result<T>) => (result.ok ? 'ok' : result.error.code);

  it('fails the calls that read the named item and everything below it', async () => {
    const api = createMockApi({ denied: ['여행'], unavailable: ['ai-finder'] });

    expect(code(await api.files.listFolder('/홈/여행'))).toBe('access-denied');
    expect(code(await api.files.listFolder('/홈/여행/사진'))).toBe('access-denied');
    expect(code(await api.files.readText('/홈/여행/여행 준비물.txt'))).toBe('access-denied');
    expect(code(await api.files.preview('/홈/여행/사진/성산일출봉.png'))).toBe('access-denied');
    expect(code(await api.searchScope.include('/홈/여행'))).toBe('access-denied');
    expect(code(await api.assistant.folderSummary('/홈/여행'))).toBe('access-denied');

    expect(code(await api.files.listFolder(PROJECT))).toBe('temporarily-unavailable');
    expect(code(await api.files.readText(README))).toBe('temporarily-unavailable');
    expect(code(await api.searchScope.include(`${PROJECT}/docs`))).toBe('temporarily-unavailable');
  });

  it('leaves the folders above and beside the named item readable', async () => {
    const api = createMockApi({ denied: ['여행'] });

    const home = await api.files.listFolder(HOME);
    expect(code(home)).toBe('ok');
    // The named item is still listed in its parent: only reading it fails.
    expect((home as { value: FolderListing }).value.entries.map((entry) => entry.name)).toContain(
      '여행',
    );
    expect(code(await api.files.listFolder(PROJECT))).toBe('ok');
    expect(code(await api.assistant.folderSummary(HOME))).toBe('ok');
  });

  it('still asks for the model before the item, as main does', async () => {
    const api = createMockApi({ models: 'missing', denied: ['여행'] });

    expect(code(await api.searchScope.include('/홈/여행'))).toBe('model-not-installed');
  });

  it('changes nothing without the queries', async () => {
    const api = createMockApi();

    expect(code(await api.files.listFolder('/홈/여행'))).toBe('ok');
    expect(code(await api.searchScope.include('/홈/여행'))).toBe('ok');
  });
});
