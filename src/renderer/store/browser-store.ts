import { create } from 'zustand';
import type { AiFinderApi } from '../../shared/api';
import type { FileEntry, SidebarPlace } from '../../shared/files';
import type { ApiError } from '../../shared/result';
import type { ItemSearchState } from '../../shared/search-scope';
import { aiFinder } from '../api';
import { pathSteps, sortEntries } from '../format';

/** What the file view shows for one folder. */
export interface FolderView {
  folder: FileEntry;
  /** Folders first, then by name. */
  entries: FileEntry[];
  /** The state next to each name, by path. */
  marks: Record<string, ItemSearchState>;
  /** The summary bar text. Null while it is not ready. */
  summary: string | null;
}

/**
 * Preload calls resolve to a Result, but `ipcRenderer.invoke` still rejects when
 * main has no handler for the channel. That becomes an `internal` error too.
 */
async function settle<T extends { ok: boolean }>(
  call: () => Promise<T>,
): Promise<T | { ok: false; error: ApiError }> {
  try {
    return await call();
  } catch (error) {
    return { ok: false, error: { code: 'internal', message: String(error) } };
  }
}

/** Loads a folder's entries, their search states, and its summary through the preload API. */
export async function loadFolderView(
  api: AiFinderApi,
  path: string,
): Promise<{ ok: true; view: FolderView } | { ok: false; error: ApiError }> {
  const listing = await api.files.listFolder(path);
  if (!listing.ok) return listing;
  const entries = sortEntries(listing.value.entries);
  // The ✦ marks and the summary only decorate the list. If main cannot answer them
  // (no handler yet, or a failure), the folder still opens without them.
  const [marks, summary] = await Promise.all([
    settle(() => api.searchScope.itemStates(entries.map((entry) => entry.path))),
    settle(() => api.assistant.folderSummary(path)),
  ]);
  return {
    ok: true,
    view: {
      folder: listing.value.folder,
      entries,
      marks: marks.ok ? marks.value : {},
      summary: summary.ok ? summary.value : null,
    },
  };
}

/** The selected paths that are still in the folder, in their selection order. */
export function keepSelected(selected: readonly string[], entries: readonly FileEntry[]): string[] {
  const present = new Set(entries.map((entry) => entry.path));
  return selected.filter((path) => present.has(path));
}

interface BrowserState {
  places: SidebarPlace[];
  view: FolderView | null;
  error: ApiError | null;
  /** Paths of the selected items in the current folder. */
  selectedPaths: string[];
  /** Folders opened before the current one, the most recent last. */
  backStack: string[];
  /** Folders left with Back, the next one last. Opening another folder clears it. */
  forwardStack: string[];
  /** Loads the sidebar and opens the folder main starts in, without a history entry. */
  start: () => Promise<void>;
  /** Opens a folder and records the current one in the history. */
  openFolder: (path: string) => Promise<void>;
  goBack: () => Promise<void>;
  goForward: () => Promise<void>;
  /** Opens the folder that holds the current one. Does nothing at the top. */
  goUp: () => Promise<void>;
  /**
   * Reads the current folder again after main reported a change in `path`
   * (`files.onFolderChanged`). A change in any other folder, reported late
   * after the user moved on, is ignored.
   */
  folderChanged: (path: string) => Promise<void>;
}

type History = Pick<BrowserState, 'backStack' | 'forwardStack'>;

let latestRequest = 0;
let latestReload = 0;

export const useBrowserStore = create<BrowserState>()((set, get) => {
  /**
   * Shows a loaded folder and asks main to watch it. Only the folder shown
   * here is watched, not folders read for expanding or for the columns view.
   * A failed watch is not shown: the list just stops updating by itself.
   */
  const show = (view: FolderView, history?: History): void => {
    const selectedPaths = keepSelected(get().selectedPaths, view.entries);
    set({ view, error: null, selectedPaths, ...history });
    void settle(() => aiFinder().files.watchFolder(view.folder.path));
  };

  /**
   * Shows a folder and, once it has loaded, the history that leads to it. A folder
   * that fails to load leaves the view and the history as they were.
   */
  const visit = async (path: string, history: History): Promise<void> => {
    // A slower answer for an earlier folder must not replace the folder opened last.
    const request = ++latestRequest;
    const result = await settle(() => loadFolderView(aiFinder(), path));
    if (request !== latestRequest) return;
    if (result.ok) show(result.view, history);
    else set({ error: result.error });
  };

  return {
    places: [],
    view: null,
    error: null,
    selectedPaths: [],
    backStack: [],
    forwardStack: [],
    start: async () => {
      const api = aiFinder();
      const [places, startFolder] = await Promise.all([
        settle(() => api.files.sidebarPlaces()),
        settle(() => api.files.startFolder()),
      ]);
      if (places.ok) set({ places: places.value });
      if (startFolder.ok) await visit(startFolder.value, { backStack: [], forwardStack: [] });
      const failed = !places.ok ? places : !startFolder.ok ? startFolder : null;
      if (failed) set({ error: failed.error });
    },
    openFolder: async (path) => {
      const { view, backStack, forwardStack } = get();
      const current = view?.folder.path;
      // Opening the current folder again reloads it without a history entry, as in the prototype.
      if (current === undefined || current === path) {
        await visit(path, { backStack, forwardStack });
        return;
      }
      await visit(path, { backStack: [...backStack, current], forwardStack: [] });
    },
    goBack: async () => {
      const { view, backStack, forwardStack } = get();
      const target = backStack.at(-1);
      if (!view || target === undefined) return;
      await visit(target, {
        backStack: backStack.slice(0, -1),
        forwardStack: [...forwardStack, view.folder.path],
      });
    },
    goForward: async () => {
      const { view, backStack, forwardStack } = get();
      const target = forwardStack.at(-1);
      if (!view || target === undefined) return;
      await visit(target, {
        backStack: [...backStack, view.folder.path],
        forwardStack: forwardStack.slice(0, -1),
      });
    },
    goUp: async () => {
      const current = get().view?.folder.path;
      const parent = current === undefined ? undefined : pathSteps(current).at(-2);
      if (parent) await get().openFolder(parent.path);
    },
    folderChanged: async (path) => {
      if (get().view?.folder.path !== path) return;
      // A reload does not take the place of a folder being opened: it gives way
      // to any navigation, and only the newest reload is shown.
      const navigation = latestRequest;
      const reload = ++latestReload;
      const result = await settle(() => loadFolderView(aiFinder(), path));
      if (navigation !== latestRequest || reload !== latestReload) return;
      if (get().view?.folder.path !== path) return;
      // A folder that is gone fails with not-found, the same as opening one.
      if (result.ok) show(result.view);
      else set({ error: result.error });
    },
  };
});
