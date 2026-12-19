import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../../src/preload/mock';
import { loadFolderView, useBrowserStore } from '../../src/renderer/store/browser-store';
import type { AiFinderApi } from '../../src/shared/api';

const ok = <T>(value: T) => Promise.resolve({ ok: true, value } as const);

describe('loadFolderView with the mock preload', () => {
  it('loads the prototype first screen: sorted entries and ✦ marks, without the summary', async () => {
    const api = createMockApi();
    const folderSummary = vi.spyOn(api.assistant, 'folderSummary');
    const result = await loadFolderView(api, '/홈/ai-finder');
    if (!result.ok) throw new Error(result.error.message);
    const { view } = result;

    expect(view.folder.name).toBe('ai-finder');
    expect(view.entries.map((entry) => entry.name)).toEqual([
      'desktop',
      'docs',
      'AGENTS.md',
      'CLAUDE.md',
      'README.md',
    ]);
    expect(Object.values(view.marks)).toEqual(Array(5).fill({ state: 'indexed' }));
    // The list does not wait for the summary: the store asks for it after showing the list.
    expect(folderSummary).not.toHaveBeenCalled();
  });

  it('opens the folder without marks when main does not answer them', async () => {
    const api = createMockApi();
    const noHandler = (channel: string) => () =>
      Promise.reject(new Error(`No handler registered for '${channel}'`));
    const partial: AiFinderApi = {
      ...api,
      searchScope: { ...api.searchScope, itemStates: noHandler('searchScope:itemStates') },
    };

    const result = await loadFolderView(partial, '/홈/ai-finder');
    if (!result.ok) throw new Error(result.error.message);

    expect(result.view.entries).toHaveLength(5);
    expect(result.view.marks).toEqual({});
  });

  it('returns the error of a folder that does not exist', async () => {
    const result = await loadFolderView(createMockApi(), '/홈/없음');

    expect(result).toMatchObject({ ok: false, error: { code: 'not-found' } });
  });
});

describe('browser store', () => {
  beforeEach(() => {
    useBrowserStore.setState(useBrowserStore.getInitialState(), true);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens the start folder from main and loads the sidebar on start', async () => {
    vi.stubGlobal('window', { aiFinder: createMockApi() });

    await useBrowserStore.getState().start();

    const state = useBrowserStore.getState();
    expect(state.places.map((place) => place.name)).toEqual([
      'ai-finder',
      'docs',
      'desktop',
      '홈',
      '휴지통',
    ]);
    expect(state.view?.folder.path).toBe('/홈/ai-finder');
    expect(state.backStack).toEqual([]);
    expect(state.forwardStack).toEqual([]);
    expect(state.error).toBeNull();
  });

  it('opens the folder startFolder returns, not the first sidebar place', async () => {
    const api = createMockApi();
    vi.stubGlobal('window', {
      aiFinder: { ...api, files: { ...api.files, startFolder: () => ok('/홈') } },
    });

    await useBrowserStore.getState().start();

    expect(useBrowserStore.getState().view?.folder.path).toBe('/홈');
  });

  it('still loads the sidebar when the start folder fails', async () => {
    const api = createMockApi();
    vi.stubGlobal('window', {
      aiFinder: {
        ...api,
        files: {
          ...api.files,
          startFolder: () =>
            Promise.resolve({ ok: false, error: { code: 'internal', message: 'broken' } } as const),
        },
      },
    });

    await useBrowserStore.getState().start();

    const state = useBrowserStore.getState();
    expect(state.places).toHaveLength(5);
    expect(state.view).toBeNull();
    expect(state.error).toMatchObject({ code: 'internal' });
  });

  it('turns a rejected IPC call into an internal error', async () => {
    const api = createMockApi();
    const rejecting: AiFinderApi = {
      ...api,
      files: {
        ...api.files,
        startFolder: () =>
          Promise.reject(new Error("No handler registered for 'files:startFolder'")),
      },
    };
    vi.stubGlobal('window', { aiFinder: rejecting });

    await useBrowserStore.getState().start();

    expect(useBrowserStore.getState().error).toMatchObject({ code: 'internal' });
  });
});

describe('browser history', () => {
  const current = () => useBrowserStore.getState().view?.folder.path;
  const history = () => {
    const { backStack, forwardStack } = useBrowserStore.getState();
    return { backStack, forwardStack };
  };

  beforeEach(async () => {
    useBrowserStore.setState(useBrowserStore.getInitialState(), true);
    vi.stubGlobal('window', { aiFinder: createMockApi() });
    await useBrowserStore.getState().start();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('records each folder opened and walks back and forward through them', async () => {
    const browser = useBrowserStore.getState();
    await browser.openFolder('/홈/ai-finder/desktop');
    await browser.openFolder('/홈/ai-finder/desktop/tests');
    expect(history()).toEqual({
      backStack: ['/홈/ai-finder', '/홈/ai-finder/desktop'],
      forwardStack: [],
    });

    await browser.goBack();
    expect(current()).toBe('/홈/ai-finder/desktop');
    await browser.goBack();
    expect(current()).toBe('/홈/ai-finder');
    expect(history()).toEqual({
      backStack: [],
      forwardStack: ['/홈/ai-finder/desktop/tests', '/홈/ai-finder/desktop'],
    });

    await browser.goForward();
    expect(current()).toBe('/홈/ai-finder/desktop');
    expect(history()).toEqual({
      backStack: ['/홈/ai-finder'],
      forwardStack: ['/홈/ai-finder/desktop/tests'],
    });
  });

  it('clears the forward history when another folder is opened', async () => {
    const browser = useBrowserStore.getState();
    await browser.openFolder('/홈/ai-finder/docs');
    await browser.goBack();
    await browser.openFolder('/홈');

    expect(history()).toEqual({ backStack: ['/홈/ai-finder'], forwardStack: [] });
  });

  it('does nothing at either end of the history', async () => {
    const browser = useBrowserStore.getState();
    await browser.goBack();
    await browser.goForward();

    expect(current()).toBe('/홈/ai-finder');
    expect(history()).toEqual({ backStack: [], forwardStack: [] });
  });

  it('reloads the current folder without a history entry', async () => {
    await useBrowserStore.getState().openFolder('/홈/ai-finder');

    expect(current()).toBe('/홈/ai-finder');
    expect(history()).toEqual({ backStack: [], forwardStack: [] });
  });

  it('goes up to the folder that holds the current one, and stops at the top', async () => {
    const browser = useBrowserStore.getState();
    await browser.goUp();
    expect(current()).toBe('/홈');
    expect(history()).toEqual({ backStack: ['/홈/ai-finder'], forwardStack: [] });

    await browser.goUp();
    expect(current()).toBe('/홈');
    expect(history().backStack).toEqual(['/홈/ai-finder']);
  });

  it('opens a folder that fails to read, without its items, and records it in the history', async () => {
    await useBrowserStore.getState().openFolder('/홈/없음');

    const state = useBrowserStore.getState();
    expect(current()).toBe('/홈/없음');
    expect(state.view?.entries).toEqual([]);
    expect(history()).toEqual({ backStack: ['/홈/ai-finder'], forwardStack: [] });
    expect(state.error).toMatchObject({ code: 'not-found' });
  });
});
