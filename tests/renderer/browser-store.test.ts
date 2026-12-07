import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../../src/preload/mock';
import { loadFolderView, useBrowserStore } from '../../src/renderer/store/browser-store';
import type { AiFinderApi } from '../../src/shared/api';

describe('loadFolderView with the mock preload', () => {
  it('loads the prototype first screen: sorted entries, ✦ marks, and the summary', async () => {
    const result = await loadFolderView(createMockApi(), '/홈/ai-finder');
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
    expect(view.summary).toMatch(/^desktop · tests · src .* 폴더에 걸쳐 README, AGENTS, CLAUDE, /);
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

  it('opens the first sidebar place on start, as the prototype opens ai-finder', async () => {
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
    expect(state.error).toBeNull();
  });

  it('turns a rejected IPC call into an internal error', async () => {
    const api = createMockApi();
    const rejecting: AiFinderApi = {
      ...api,
      files: {
        ...api.files,
        sidebarPlaces: () =>
          Promise.reject(new Error("No handler registered for 'files:sidebarPlaces'")),
      },
    };
    vi.stubGlobal('window', { aiFinder: rejecting });

    await useBrowserStore.getState().start();

    expect(useBrowserStore.getState().error).toMatchObject({ code: 'internal' });
  });
});
