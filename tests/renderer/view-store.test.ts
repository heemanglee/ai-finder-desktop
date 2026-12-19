import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../../src/preload/mock';
import { useBrowserStore } from '../../src/renderer/store/browser-store';
import { useUiStore } from '../../src/renderer/store/ui-store';
import { isInside, stageEntry, useViewStore } from '../../src/renderer/store/view-store';
import type { AiFinderApi } from '../../src/shared/api';
import type { FileEntry } from '../../src/shared/files';

const ROOT = '/홈/ai-finder';
const ORDER = ['desktop', 'docs', 'AGENTS.md', 'CLAUDE.md', 'README.md'].map(
  (name) => `${ROOT}/${name}`,
);
const [DESKTOP, DOCS, AGENTS, CLAUDE, README] = ORDER as [string, string, string, string, string];

async function openStart(api: AiFinderApi = createMockApi()) {
  vi.stubGlobal('window', { aiFinder: api });
  await useBrowserStore.getState().start();
}

function entryAt(path: string): FileEntry {
  const entry = useBrowserStore.getState().view?.entries.find((item) => item.path === path);
  if (!entry) throw new Error(`No entry at ${path}`);
  return entry;
}

beforeEach(() => {
  useBrowserStore.setState(useBrowserStore.getInitialState(), true);
  useViewStore.setState(useViewStore.getInitialState(), true);
  useUiStore.setState(useUiStore.getInitialState(), true);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('selection', () => {
  it('selects one item on a click', () => {
    const { select } = useViewStore.getState();
    select(AGENTS);
    select(CLAUDE);

    expect(useViewStore.getState()).toMatchObject({ selected: [CLAUDE], focus: CLAUDE });
  });

  it('adds and removes items with ⌘-click', () => {
    const { select } = useViewStore.getState();
    select(AGENTS);
    select(README, 'toggle');
    expect(useViewStore.getState().selected).toEqual([AGENTS, README]);

    select(AGENTS, 'toggle');
    expect(useViewStore.getState().selected).toEqual([README]);
  });

  it('selects the range from the anchor with Shift-click, in the order shown', () => {
    const { select } = useViewStore.getState();
    select(DOCS);
    select(CLAUDE, 'range', ORDER);
    expect(useViewStore.getState().selected).toEqual([DOCS, AGENTS, CLAUDE]);

    // The anchor stays, so the range can shrink or turn the other way.
    select(DESKTOP, 'range', ORDER);
    expect(useViewStore.getState().selected).toEqual([DESKTOP, DOCS]);
  });

  it('moves the selection with the arrow keys and stops at both ends', () => {
    const { moveSelection } = useViewStore.getState();

    expect(moveSelection(1, ORDER)).toBe(DESKTOP);
    expect(moveSelection(1, ORDER)).toBe(DOCS);
    expect(moveSelection(-1, ORDER)).toBe(DESKTOP);
    expect(moveSelection(-1, ORDER)).toBe(DESKTOP);
    useViewStore.getState().select(README);
    expect(moveSelection(1, ORDER)).toBe(README);
    expect(useViewStore.getState().selected).toEqual([README]);
    expect(moveSelection(1, [])).toBeNull();
  });

  it('extends the selection with Shift and an arrow key', () => {
    const { select, moveSelection } = useViewStore.getState();
    select(AGENTS);
    moveSelection(1, ORDER, true);
    moveSelection(1, ORDER, true);

    expect(useViewStore.getState().selected).toEqual([AGENTS, CLAUDE, README]);
  });

  it('clears the selection', () => {
    useViewStore.getState().select(AGENTS);
    useViewStore.getState().clearSelection();

    expect(useViewStore.getState()).toMatchObject({ selected: [], focus: null, anchor: null });
  });
});

describe('sorting', () => {
  it('sorts by a column, reverses on the same column, and starts ascending on another', () => {
    const { sortBy } = useViewStore.getState();
    expect(useViewStore.getState().sort).toEqual({
      key: 'name',
      direction: 'ascending',
      chosen: false,
    });

    sortBy('name');
    expect(useViewStore.getState().sort).toEqual({
      key: 'name',
      direction: 'descending',
      chosen: true,
    });
    sortBy('name');
    expect(useViewStore.getState().sort.direction).toBe('ascending');
    sortBy('size');
    expect(useViewStore.getState().sort).toEqual({
      key: 'size',
      direction: 'ascending',
      chosen: true,
    });
  });
});

describe('expanding folders in the list view', () => {
  it('reads the folder with its marks when it expands', async () => {
    await openStart();

    await useViewStore.getState().setExpanded(entryAt(DOCS), true);

    const listing = useViewStore.getState().expanded[DOCS];
    expect(listing?.entries.map((entry) => entry.name).sort()).toEqual([
      'prototypes',
      'superpowers',
    ]);
    expect(listing?.marks[`${DOCS}/superpowers`]).toEqual({ state: 'indexed' });
  });

  it('collapses a folder with the folders expanded inside it and drops their items from the selection', async () => {
    await openStart();
    const { setExpanded, select } = useViewStore.getState();
    await setExpanded(entryAt(DOCS), true);
    const superpowers = useViewStore
      .getState()
      .expanded[DOCS]?.entries.find((entry) => entry.name === 'superpowers');
    if (!superpowers) throw new Error('superpowers is missing');
    await setExpanded(superpowers, true);
    select(AGENTS);
    select(`${DOCS}/superpowers/specs`, 'toggle');

    await setExpanded(entryAt(DOCS), false);

    const state = useViewStore.getState();
    expect(Object.keys(state.expanded)).toEqual([]);
    expect(state.selected).toEqual([AGENTS]);
    expect(state.focus).toBe(DOCS);
  });

  it('leaves the row collapsed when the folder cannot be read', async () => {
    const api = createMockApi();
    await openStart({
      ...api,
      files: {
        ...api.files,
        listFolder: (path) =>
          path === DOCS ? Promise.reject(new Error('EACCES')) : api.files.listFolder(path),
      },
    });

    await useViewStore.getState().setExpanded(entryAt(DOCS), true);

    expect(useViewStore.getState().expanded).toEqual({});
  });
});

describe('opening another folder', () => {
  it('clears the selection and the expanded rows, and keeps the sort order', async () => {
    await openStart();
    const { setExpanded, select, sortBy } = useViewStore.getState();
    await setExpanded(entryAt(DOCS), true);
    select(AGENTS);
    sortBy('date');

    await useBrowserStore.getState().openFolder(DOCS);

    const state = useViewStore.getState();
    expect(state.selected).toEqual([]);
    expect(state.focus).toBeNull();
    expect(state.expanded).toEqual({});
    expect(state.sort.key).toBe('date');
  });

  it('keeps the selection of items still there when the same folder is read again', async () => {
    const api = createMockApi();
    await openStart(api);
    const { select } = useViewStore.getState();
    select(AGENTS);
    select(README, 'toggle');
    await api.files.trash([README]);

    await useBrowserStore.getState().openFolder(ROOT);

    expect(useViewStore.getState()).toMatchObject({ selected: [AGENTS], focus: null });
  });
});

describe('column view and preview', () => {
  it('reads the folders above the open one, and only those', async () => {
    await openStart();
    const { loadColumns } = useViewStore.getState();
    await loadColumns(['/홈', ROOT, DOCS]);
    await loadColumns(['/홈', ROOT]);

    const { columns } = useViewStore.getState();
    expect(Object.keys(columns)).toEqual(['/홈', ROOT]);
    expect(columns['/홈']?.entries.map((entry) => entry.name)).toContain('ai-finder');
    expect(columns[ROOT]?.marks[DOCS]).toEqual({ state: 'indexed' });
  });

  it('shows the start of a text file and a thumbnail from files.preview, and nothing for folders', async () => {
    await openStart();
    const { loadPreview } = useViewStore.getState();

    await loadPreview(entryAt(README));
    expect(useViewStore.getState().preview).toMatchObject({ path: README });
    expect(useViewStore.getState().preview?.body).toMatchObject({
      kind: 'text',
      text: expect.stringMatching(/^AI Finder is a local file browser/) as unknown,
    });

    await loadPreview(entryAt(DOCS));
    expect(useViewStore.getState().preview).toBeNull();

    // The sample photo has a thumbnail (AIF-23).
    const photo = '/홈/여행/사진/성산일출봉.png';
    await loadPreview({ ...entryAt(README), name: '성산일출봉.png', path: photo });
    expect(useViewStore.getState().preview).toMatchObject({
      path: photo,
      body: {
        kind: 'image',
        dataUrl: expect.stringMatching(/^data:image\/png;base64,/) as unknown,
      },
    });
  });

  it('shows only the details when files.preview gives none, fails, or rejects', async () => {
    const api = createMockApi();
    let preview: AiFinderApi['files']['preview'] = () =>
      Promise.resolve({ ok: true, value: { kind: 'none' } });
    await openStart({
      ...api,
      files: { ...api.files, preview: (path) => preview(path) },
    });
    const { loadPreview } = useViewStore.getState();

    await loadPreview(entryAt(README));
    expect(useViewStore.getState().preview).toBeNull();

    preview = () =>
      Promise.resolve({ ok: false, error: { code: 'access-denied', message: 'denied' } });
    await loadPreview(entryAt(README));
    expect(useViewStore.getState().preview).toBeNull();

    preview = () => Promise.reject(new Error('No handler'));
    await loadPreview(entryAt(README));
    expect(useViewStore.getState().preview).toBeNull();
  });

  it('keeps the preview of the file asked for last', async () => {
    const api = createMockApi();
    let release: () => void = () => undefined;
    await openStart({
      ...api,
      files: {
        ...api.files,
        preview: async (path) => {
          if (path === README) await new Promise<void>((resolve) => (release = resolve));
          return api.files.preview(path);
        },
      },
    });
    const { loadPreview } = useViewStore.getState();

    const slow = loadPreview(entryAt(README));
    await loadPreview(entryAt(CLAUDE));
    release();
    await slow;

    expect(useViewStore.getState().preview).toMatchObject({
      path: CLAUDE,
      body: { kind: 'text', text: '@AGENTS.md' },
    });
  });
});

describe('opening items', () => {
  it('opens a folder in the browser with a history entry', async () => {
    await openStart();

    useViewStore.getState().open(entryAt(DESKTOP));
    await vi.waitFor(() => {
      expect(useBrowserStore.getState().view?.folder.path).toBe(DESKTOP);
    });
    expect(useBrowserStore.getState().backStack).toEqual([ROOT]);
  });

  it('asks for the editor for text files and quick look for other files', async () => {
    await openStart();
    const { open } = useViewStore.getState();

    open(entryAt(CLAUDE));
    expect(useUiStore.getState().openedDocument).toEqual({
      path: CLAUDE,
      mode: 'editor',
      entry: entryAt(CLAUDE),
    });

    const pdf = {
      ...entryAt(CLAUDE),
      name: '항공권 영수증.pdf',
      path: '/홈/여행/항공권 영수증.pdf',
    };
    open(pdf);
    expect(useUiStore.getState().openedDocument).toEqual({
      path: '/홈/여행/항공권 영수증.pdf',
      mode: 'quicklook',
      entry: pdf,
    });

    useUiStore.getState().closeDocument();
    expect(useUiStore.getState().openedDocument).toBeNull();
  });
});

describe('isInside', () => {
  it('matches items below a folder with either separator', () => {
    expect(isInside('/홈/docs/a.md', '/홈/docs')).toBe(true);
    expect(isInside('/홈/docs', '/홈/docs')).toBe(false);
    expect(isInside('/홈/docs2/a.md', '/홈/docs')).toBe(false);
    expect(isInside('C:\\Users\\me', 'C:\\')).toBe(true);
    expect(isInside('/Users', '/')).toBe(true);
  });
});

describe('gallery stage', () => {
  const items = ORDER.map((path) => ({ path }));
  const stage = () => {
    const { selected, focus } = useViewStore.getState();
    return stageEntry(items, selected, focus)?.path;
  };

  it('shows the first item when nothing is selected', () => {
    expect(stage()).toBe(DESKTOP);
    expect(stageEntry([], [], null)).toBeNull();
  });

  it('shows the item selected last, not one ⌘-click deselected', () => {
    const { select } = useViewStore.getState();
    select(README);
    select(AGENTS, 'toggle');
    expect(stage()).toBe(AGENTS);

    // ⌘-click deselects AGENTS.md and moves the focus to it.
    select(AGENTS, 'toggle');
    expect(useViewStore.getState()).toMatchObject({ selected: [README], focus: AGENTS });
    expect(stage()).toBe(README);

    select(CLAUDE, 'toggle');
    select(CLAUDE, 'toggle');
    select(DOCS, 'toggle');
    select(DOCS, 'toggle');
    expect(stage()).toBe(README);
  });

  it('shows the focused item while it is in the selection', () => {
    const { select } = useViewStore.getState();
    select(DOCS);
    select(CLAUDE, 'range', ORDER);
    expect(stage()).toBe(CLAUDE);
    select(DESKTOP, 'range', ORDER);
    expect(stage()).toBe(DESKTOP);
  });

  it('falls back to the first item when ⌘-click deselects the last selected item', () => {
    const { select } = useViewStore.getState();
    select(README);
    select(README, 'toggle');
    expect(stage()).toBe(DESKTOP);
  });
});
