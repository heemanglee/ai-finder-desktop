import { create } from 'zustand';
import type { AiFinderApi } from '../../shared/api';
import type { FileEntry, SidebarPlace } from '../../shared/files';
import type { ApiError } from '../../shared/result';
import type { ItemSearchState } from '../../shared/search-scope';
import { aiFinder } from '../api';
import { pathSteps, sortEntries } from '../format';

/** What the file view shows for one folder. */
export interface FolderView {
  /**
   * The open folder. Only its path and name are kept: a folder that could not
   * be read (`error` set) has no entry from main, only the path it was opened at.
   */
  folder: Pick<FileEntry, 'path' | 'name'>;
  /** Folders first, then by name. */
  entries: FileEntry[];
  /** The state next to each name, by path. */
  marks: Record<string, ItemSearchState>;
}

/**
 * The summary bar above the list (MVP spec "요약 바 > 만드는 동안과 실패").
 * - `waiting`: the sentence for `folder` has been asked for. The bar keeps its
 *   place with the ✦ and an empty line, so the list does not move.
 * - `pending`: still waiting after `SUMMARY_PENDING_MS`. The bar says
 *   "폴더 내용을 살펴보는 중이에요…".
 * - `shown`: the sentence for `folder`.
 * - `hidden`: no bar. Before the first folder, and when the summary failed.
 */
export type SummaryBar =
  | { state: 'hidden' }
  | { state: 'waiting' | 'pending'; folder: string }
  | { state: 'shown'; folder: string; text: string };

/** How long the bar stays empty before it says it is still looking, so a quick answer does not flicker. */
export const SUMMARY_PENDING_MS = 300;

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

/**
 * Loads a folder's entries and their search states through the preload API.
 * The summary is asked for separately, after the list is shown.
 */
export async function loadFolderView(
  api: AiFinderApi,
  path: string,
): Promise<{ ok: true; view: FolderView } | { ok: false; error: ApiError }> {
  const listing = await api.files.listFolder(path);
  if (!listing.ok) return listing;
  const entries = sortEntries(listing.value.entries);
  // The ✦ marks only decorate the list. If main cannot answer them
  // (no handler yet, or a failure), the folder still opens without them.
  const marks = await settle(() => api.searchScope.itemStates(entries.map((entry) => entry.path)));
  return {
    ok: true,
    view: { folder: listing.value.folder, entries, marks: marks.ok ? marks.value : {} },
  };
}

/** The selected paths that are still in the folder, in their selection order. */
export function keepSelected(selected: readonly string[], entries: readonly FileEntry[]): string[] {
  const present = new Set(entries.map((entry) => entry.path));
  return selected.filter((path) => present.has(path));
}

/**
 * The view of a folder that could not be read: no items, and the path bar and
 * title still show the folder (MVP spec "열린 폴더를 읽지 못할 때").
 */
function unreadableView(path: string): FolderView {
  return { folder: { path, name: pathSteps(path).at(-1)?.name ?? path }, entries: [], marks: {} };
}

/**
 * Whether the list area shows a `files.listFolder` failure. `cancelled` means a
 * newer request decides, and `invalid-input` is a bug: neither is shown, and
 * the view stays as it was.
 */
function shownFailure(path: string, error: ApiError): boolean {
  if (error.code === 'invalid-input') console.warn(`files.listFolder(${path}):`, error.message);
  return error.code !== 'cancelled' && error.code !== 'invalid-input';
}

interface BrowserState {
  places: SidebarPlace[];
  view: FolderView | null;
  summary: SummaryBar;
  /**
   * Why the open folder (`view`) could not be read, shown in place of the list.
   * Also set, without a view, when main gives no start folder.
   */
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
let latestSummary = 0;
let pendingTimer: ReturnType<typeof setTimeout> | undefined;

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
    void askSummary(view.folder.path);
  };

  /** Stops waiting for any summary, so an answer still on its way is dropped. */
  const dropSummary = (): void => {
    latestSummary++;
    clearTimeout(pendingTimer);
  };

  /**
   * Asks main for the summary of the folder just shown. The list does not wait
   * for it. Reading the same folder again keeps the sentence on screen until the
   * new one comes, since it rarely changes. Any other folder clears the bar at
   * once and keeps its place.
   */
  const askSummary = async (path: string): Promise<void> => {
    dropSummary();
    const request = latestSummary;
    const current = get().summary;
    if (current.state !== 'shown' || current.folder !== path) {
      set({ summary: { state: 'waiting', folder: path } });
      pendingTimer = setTimeout(() => {
        if (request === latestSummary) set({ summary: { state: 'pending', folder: path } });
      }, SUMMARY_PENDING_MS);
    }
    const result = await settle(() => aiFinder().assistant.folderSummary(path));
    // An answer for an earlier request, or for a folder no longer shown, is dropped.
    if (request !== latestSummary || get().view?.folder.path !== path) return;
    // `cancelled` means a newer request is on its way. Its answer decides the bar.
    if (!result.ok && result.error.code === 'cancelled') return;
    clearTimeout(pendingTimer);
    // Any failure, or no sentence, hides the bar without a message. It is not asked
    // again until the folder is opened again or changes.
    set({
      summary:
        result.ok && result.value !== null
          ? { state: 'shown', folder: path, text: result.value }
          : { state: 'hidden' },
    });
  };

  /**
   * Shows a folder that cannot be read: no items, no selection, and no summary
   * bar. A summary still on its way, for this folder or the one before, is
   * dropped, and none is asked for this one.
   */
  const showFailure = (path: string, error: ApiError, history?: History): void => {
    dropSummary();
    set({
      view: unreadableView(path),
      error,
      selectedPaths: [],
      summary: { state: 'hidden' },
      ...history,
    });
  };

  /**
   * Shows a folder and, once it has been read, the history that leads to it. A
   * folder that cannot be read is opened all the same, with the reason in place
   * of the list, so the app does not move elsewhere by itself.
   */
  const visit = async (path: string, history: History): Promise<void> => {
    // A slower answer for an earlier folder must not replace the folder opened last.
    const request = ++latestRequest;
    const result = await settle(() => loadFolderView(aiFinder(), path));
    if (request !== latestRequest) return;
    if (result.ok) show(result.view, history);
    else if (shownFailure(path, result.error)) showFailure(path, result.error, history);
  };

  return {
    places: [],
    view: null,
    summary: { state: 'hidden' },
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
      // The sidebar stays empty. `error` is kept for the open folder, so a failed
      // sidebar does not take the place of the list.
      else console.warn('files.sidebarPlaces:', places.error.message);
      if (startFolder.ok) await visit(startFolder.value, { backStack: [], forwardStack: [] });
      else set({ error: startFolder.error });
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
      else if (shownFailure(path, result.error)) showFailure(path, result.error);
    },
  };
});
