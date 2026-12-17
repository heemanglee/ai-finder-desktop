import { create } from 'zustand';
import type { AiFinderApi } from '../../shared/api';
import type { FileEntry } from '../../shared/files';
import type { ItemSearchState } from '../../shared/search-scope';
import { aiFinder } from '../api';
import { DEFAULT_SORT, isEditable, type SortKey, type SortOrder } from '../format';
import { useBrowserStore } from './browser-store';
import { useUiStore } from './ui-store';

/** The items of a folder other than the open one: an expanded list row, or a column above it. */
export interface SubfolderListing {
  entries: FileEntry[];
  /** The state next to each name, by path. */
  marks: Record<string, ItemSearchState>;
}

/**
 * How a click changes the selection: `only` selects the item alone, `toggle`
 * (⌘-click, Ctrl-click on Windows) adds or removes it, and `range` (Shift-click)
 * selects everything from the anchor to the item.
 */
export type SelectMode = 'only' | 'toggle' | 'range';

/**
 * Preview text is read only up to this size. The column view and the gallery
 * show the start of a text file, and a large file would block the preview.
 */
const PREVIEW_MAX_BYTES = 256 * 1024;

interface ViewState {
  /** The list view's sort order. It stays when another folder opens, as in the prototype. */
  sort: SortOrder;
  /** Selected paths, in the order they were selected. */
  selected: string[];
  /** The item the last click or arrow key moved to. Arrow keys move from it. */
  focus: string | null;
  /** Where a Shift selection starts. */
  anchor: string | null;
  /** Folders expanded in the list view, with their items, by path. */
  expanded: Record<string, SubfolderListing>;
  /** The folders above the open one in the column view, by path. */
  columns: Record<string, SubfolderListing>;
  /** The text the column view and the gallery show for the previewed file. */
  preview: { path: string; text: string } | null;
  /** Sorts by a column. The sorted column again reverses the direction. */
  sortBy: (key: SortKey) => void;
  /** Changes the selection. `order` is the items as shown, which a range needs. */
  select: (path: string, mode?: SelectMode, order?: string[]) => void;
  /**
   * Moves the selection `step` items through `order`, or extends it with Shift.
   * Returns the item it moved to, which the view focuses.
   */
  moveSelection: (step: number, order: string[], extend?: boolean) => string | null;
  clearSelection: () => void;
  /**
   * Expands a list row by reading the folder, or collapses it. Expanding a row
   * that is already expanded reads it again.
   */
  setExpanded: (folder: Pick<FileEntry, 'path'>, open: boolean) => Promise<void>;
  /** Reads the folders above the open one for the column view. */
  loadColumns: (paths: string[]) => Promise<void>;
  /** Reads the start of a text file for the preview, or clears it. */
  loadPreview: (entry: FileEntry | null) => Promise<void>;
  /**
   * Double-click or Enter: a folder opens in the browser. A text file asks for
   * the editor and other files for quick look (AIF-23 draws both).
   */
  open: (entry: FileEntry) => void;
}

/** Whether `path` is somewhere inside `folder`. Accepts `/` and `\` separators. */
export function isInside(path: string, folder: string): boolean {
  const separator = folder.includes('\\') ? '\\' : '/';
  const prefix = folder.endsWith(separator) ? folder : folder + separator;
  return path.startsWith(prefix);
}

/**
 * The item the gallery stage shows, as `galleryFocus` in the prototype: the
 * focused item while it is selected, otherwise the item selected last, and the
 * first item when nothing is selected. ⌘-click moves the focus to an item it
 * deselects, so the focus alone would show an item that is no longer selected.
 */
export function stageEntry<T extends { path: string }>(
  items: T[],
  selected: string[],
  focus: string | null,
): T | null {
  const find = (path: string) => items.find((entry) => entry.path === path);
  const focused = focus !== null && selected.includes(focus) ? find(focus) : undefined;
  if (focused) return focused;
  for (const path of [...selected].reverse()) {
    const entry = find(path);
    if (entry) return entry;
  }
  return items[0] ?? null;
}

/** Lists a folder with the marks next to its items. The marks are left out if main cannot answer them. */
async function loadSubfolder(api: AiFinderApi, path: string): Promise<SubfolderListing | null> {
  try {
    const listing = await api.files.listFolder(path);
    if (!listing.ok) return null;
    const { entries } = listing.value;
    const marks = await api.searchScope
      .itemStates(entries.map((entry) => entry.path))
      .catch(() => null);
    return { entries, marks: marks?.ok ? marks.value : {} };
  } catch {
    // No handler in main yet, or the IPC call failed.
    return null;
  }
}

// Answers for an earlier folder or preview must not replace those asked for last.
let generation = 0;
let latestColumns = 0;
let latestPreview = 0;

export const useViewStore = create<ViewState>()((set, get) => ({
  sort: DEFAULT_SORT,
  selected: [],
  focus: null,
  anchor: null,
  expanded: {},
  columns: {},
  preview: null,
  sortBy: (key) => {
    const { sort } = get();
    const reverse = sort.key === key && sort.direction === 'ascending';
    set({ sort: { key, direction: reverse ? 'descending' : 'ascending', chosen: true } });
  },
  select: (path, mode = 'only', order = []) => {
    const { selected, anchor } = get();
    if (mode === 'toggle') {
      const next = selected.includes(path)
        ? selected.filter((item) => item !== path)
        : [...selected, path];
      set({ selected: next, focus: path, anchor: path });
      return;
    }
    const from = order.indexOf(anchor ?? path);
    const to = order.indexOf(path);
    if (mode === 'range' && from >= 0 && to >= 0) {
      const range = order.slice(Math.min(from, to), Math.max(from, to) + 1);
      set({ selected: range, focus: path });
      return;
    }
    set({ selected: [path], focus: path, anchor: path });
  },
  moveSelection: (step, order, extend = false) => {
    if (!order.length) return null;
    const { focus, select } = get();
    const at = focus === null ? -1 : order.indexOf(focus);
    const index = at < 0 ? 0 : Math.max(0, Math.min(order.length - 1, at + step));
    const next = order[index];
    if (next === undefined) return null;
    select(next, extend ? 'range' : 'only', order);
    return next;
  },
  clearSelection: () => {
    set({ selected: [], focus: null, anchor: null });
  },
  setExpanded: async (folder, open) => {
    if (!open) {
      // Items inside a collapsed folder are hidden, so they leave the selection too.
      const { expanded, selected, focus, anchor } = get();
      const hidden = (path: string) => isInside(path, folder.path);
      set({
        expanded: Object.fromEntries(
          Object.entries(expanded).filter(([path]) => path !== folder.path && !hidden(path)),
        ),
        selected: selected.filter((path) => !hidden(path)),
        focus: focus !== null && hidden(focus) ? folder.path : focus,
        anchor: anchor !== null && hidden(anchor) ? folder.path : anchor,
      });
      return;
    }
    // A folder is read again each time it expands (MVP spec "목록 자동 갱신").
    const request = generation;
    const listing = await loadSubfolder(aiFinder(), folder.path);
    if (!listing || request !== generation) return;
    set({ expanded: { ...get().expanded, [folder.path]: listing } });
  },
  loadColumns: async (paths) => {
    const request = ++latestColumns;
    const api = aiFinder();
    const listings = await Promise.all(paths.map((path) => loadSubfolder(api, path)));
    if (request !== latestColumns) return;
    const columns: Record<string, SubfolderListing> = {};
    paths.forEach((path, index) => {
      const listing = listings[index];
      if (listing) columns[path] = listing;
    });
    set({ columns });
  },
  loadPreview: async (entry) => {
    const request = ++latestPreview;
    const readable =
      entry !== null &&
      entry.kind === 'file' &&
      isEditable(entry.name) &&
      entry.size <= PREVIEW_MAX_BYTES;
    if (!readable) {
      set({ preview: null });
      return;
    }
    if (get().preview?.path !== entry.path) set({ preview: null });
    const result = await aiFinder()
      .files.readText(entry.path)
      .catch(() => null);
    if (request !== latestPreview) return;
    set({ preview: result?.ok ? { path: entry.path, text: result.value.text } : null });
  },
  open: (entry) => {
    if (entry.kind === 'folder') {
      void useBrowserStore.getState().openFolder(entry.path);
      return;
    }
    useUiStore
      .getState()
      .openDocument({ path: entry.path, mode: isEditable(entry.name) ? 'editor' : 'quicklook' });
  },
}));

/**
 * Opening another folder clears the selection and the expanded rows, as in the
 * prototype. Reading the same folder again (AIF-50) keeps the selection of the
 * items that are still there.
 */
useBrowserStore.subscribe((state, previous) => {
  const folder = state.view?.folder.path;
  if (folder !== previous.view?.folder.path) {
    generation += 1;
    useViewStore.setState({ selected: [], focus: null, anchor: null, expanded: {} });
    return;
  }
  if (state.view === previous.view || !state.view) return;
  const { selected, focus, anchor, expanded } = useViewStore.getState();
  const shown = new Set([
    ...state.view.entries.map((entry) => entry.path),
    ...Object.values(expanded).flatMap((listing) => listing.entries.map((entry) => entry.path)),
  ]);
  const keep = (path: string | null) => (path !== null && shown.has(path) ? path : null);
  useViewStore.setState({
    selected: selected.filter((path) => shown.has(path)),
    focus: keep(focus),
    anchor: keep(anchor),
  });
});
