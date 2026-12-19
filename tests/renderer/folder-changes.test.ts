import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../../src/preload/mock';
import { keepSelected, useBrowserStore } from '../../src/renderer/store/browser-store';
import type { AiFinderApi } from '../../src/shared/api';
import type { FileEntry, FolderListing } from '../../src/shared/files';
import type { Result } from '../../src/shared/result';

// The renderer side of files.watchFolder and files.onFolderChanged
// (preload API "폴더 변경 감지", steps 1, 5, and 6). Changes outside the app are
// played by changing the mock's sample tree, which `listFolder` then reports.

const PROJECT = '/홈/ai-finder';

/** The mock preload, with every watchFolder and listFolder call recorded. */
function recordedApi() {
  const api = createMockApi();
  const watched: string[] = [];
  const listed: string[] = [];
  const recorded: AiFinderApi = {
    ...api,
    files: {
      ...api.files,
      watchFolder: (path) => {
        watched.push(path);
        return api.files.watchFolder(path);
      },
      listFolder: (path) => {
        listed.push(path);
        return api.files.listFolder(path);
      },
    },
  };
  return { api: recorded, watched, listed };
}

const state = () => useBrowserStore.getState();
const names = () => state().view?.entries.map((entry) => entry.name);

describe('watching the open folder', () => {
  let mock: ReturnType<typeof recordedApi>;

  beforeEach(async () => {
    useBrowserStore.setState(useBrowserStore.getInitialState(), true);
    mock = recordedApi();
    vi.stubGlobal('window', { aiFinder: mock.api });
    await state().start();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks main to watch each folder it opens, after the folder has listed', async () => {
    expect(mock.watched).toEqual([PROJECT]);

    await state().openFolder('/홈');
    await state().goBack();

    expect(mock.watched).toEqual([PROJECT, '/홈', PROJECT]);
  });

  it('does not watch a folder that failed to open', async () => {
    await state().openFolder('/홈/없음');

    expect(mock.watched).toEqual([PROJECT]);
  });

  it('reads the folder again when main reports a change in it, without a history entry', async () => {
    await mock.api.files.createFolder(PROJECT, '새 폴더');
    expect(names()).not.toContain('새 폴더');

    await state().folderChanged(PROJECT);

    expect(names()).toContain('새 폴더');
    expect(state().backStack).toEqual([]);
    expect(state().error).toBeNull();
  });

  it('ignores a change reported for a folder that is no longer open', async () => {
    await state().openFolder('/홈');
    const listedBefore = mock.listed.length;

    await state().folderChanged(PROJECT);

    expect(mock.listed).toHaveLength(listedBefore);
    expect(state().view?.folder.path).toBe('/홈');
  });

  it('keeps the selected items that are still there after reading the folder again', async () => {
    useBrowserStore.setState({
      selectedPaths: [`${PROJECT}/README.md`, `${PROJECT}/AGENTS.md`, `${PROJECT}/docs`],
    });
    await mock.api.files.trash([`${PROJECT}/README.md`]);
    await mock.api.files.rename(`${PROJECT}/docs`, 'documents');

    await state().folderChanged(PROJECT);

    expect(state().selectedPaths).toEqual([`${PROJECT}/AGENTS.md`]);
  });

  it('clears the selection when another folder opens', async () => {
    useBrowserStore.setState({ selectedPaths: [`${PROJECT}/README.md`] });

    await state().openFolder('/홈');

    expect(state().selectedPaths).toEqual([]);
  });

  it('turns a watched folder that is gone into not-found, still on that folder without its items', async () => {
    await mock.api.files.trash([PROJECT]);

    await state().folderChanged(PROJECT);

    expect(state().error).toMatchObject({ code: 'not-found' });
    expect(state().view?.folder.path).toBe(PROJECT);
    expect(state().view?.entries).toEqual([]);
  });
});

describe('a failed watch', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ['fails', () => Promise.resolve(fail('access-denied'))],
    [
      'has no handler in main',
      () => Promise.reject(new Error("No handler for 'files:watchFolder'")),
    ],
  ])('is not shown when the call %s', async (_case, watchFolder) => {
    useBrowserStore.setState(useBrowserStore.getInitialState(), true);
    const api = createMockApi();
    vi.stubGlobal('window', { aiFinder: { ...api, files: { ...api.files, watchFolder } } });

    await state().start();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(state().view?.folder.path).toBe(PROJECT);
    expect(state().error).toBeNull();
  });
});

function fail(code: 'access-denied'): Result<never> {
  return { ok: false, error: { code, message: code } };
}

describe('a reload racing a navigation', () => {
  /**
   * listFolder reads the folder as it is when called, and answers only when
   * the test releases it, in any order.
   */
  function heldApi() {
    const api = createMockApi();
    const held: { path: string; release: () => void }[] = [];
    const listFolder = (path: string) => {
      const listing = api.files.listFolder(path);
      return new Promise<Result<FolderListing>>((resolve) => {
        held.push({ path, release: () => void listing.then(resolve) });
      });
    };
    return { api: { ...api, files: { ...api.files, listFolder } }, base: api, held };
  }

  /** Lets awaited promises inside the store run. */
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  let mock: ReturnType<typeof heldApi>;

  beforeEach(async () => {
    useBrowserStore.setState(useBrowserStore.getInitialState(), true);
    mock = heldApi();
    vi.stubGlobal('window', { aiFinder: mock.api });
    const started = state().start();
    await flush();
    mock.held.shift()?.release();
    await started;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('gives way to a folder opened while it was loading', async () => {
    await mock.base.files.createFolder(PROJECT, '새 폴더');
    const reload = state().folderChanged(PROJECT);
    const open = state().openFolder('/홈');
    await flush();

    // The newer folder answers first, then the reload of the old one.
    mock.held.find((call) => call.path === '/홈')?.release();
    await open;
    mock.held.find((call) => call.path === PROJECT)?.release();
    await reload;

    expect(state().view?.folder.path).toBe('/홈');
    expect(state().backStack).toEqual([PROJECT]);
  });

  it('does not cancel a folder being opened', async () => {
    const open = state().openFolder('/홈');
    const reload = state().folderChanged(PROJECT);
    await flush();

    mock.held.find((call) => call.path === PROJECT)?.release();
    await reload;
    mock.held.find((call) => call.path === '/홈')?.release();
    await open;

    expect(state().view?.folder.path).toBe('/홈');
  });

  it('does not replace the folder opened again while it was loading', async () => {
    const reload = state().folderChanged(PROJECT);
    await flush();
    const open = state().openFolder('/홈');
    await flush();
    mock.held.find((call) => call.path === '/홈')?.release();
    await open;
    // Back in the folder, with a change the stale reload did not see.
    await mock.base.files.createFolder(PROJECT, '새 폴더');
    const back = state().goBack();
    await flush();
    mock.held.at(-1)?.release();
    await back;

    mock.held.find((call) => call.path === PROJECT)?.release();
    await reload;

    expect(state().view?.folder.path).toBe(PROJECT);
    expect(names()).toContain('새 폴더');
  });

  it('shows only the newest of two overlapping reloads', async () => {
    const first = state().folderChanged(PROJECT);
    await flush();
    await mock.base.files.createFolder(PROJECT, '새 폴더');
    const second = state().folderChanged(PROJECT);
    await flush();

    const [older, newer] = mock.held.splice(0, 2);
    newer?.release();
    await second;
    older?.release();
    await first;

    expect(names()).toContain('새 폴더');
  });
});

describe('keepSelected', () => {
  const entry = (path: string) => ({ path }) as FileEntry;

  it('keeps the selected paths still in the folder, in their order', () => {
    expect(keepSelected(['/a/c', '/a/x', '/a/b'], [entry('/a/b'), entry('/a/c')])).toEqual([
      '/a/c',
      '/a/b',
    ]);
  });
});
