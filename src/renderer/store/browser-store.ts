import { create } from 'zustand';
import type { AiFinderApi } from '../../shared/api';
import type { FileEntry, SidebarPlace } from '../../shared/files';
import type { ApiError } from '../../shared/result';
import type { ItemSearchState } from '../../shared/search-scope';
import { aiFinder } from '../api';
import { sortEntries } from '../format';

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

/** Loads a folder's entries, their search states, and its summary through the preload API. */
export async function loadFolderView(
  api: AiFinderApi,
  path: string,
): Promise<{ ok: true; view: FolderView } | { ok: false; error: ApiError }> {
  const listing = await api.files.listFolder(path);
  if (!listing.ok) return listing;
  const entries = sortEntries(listing.value.entries);
  const [marks, summary] = await Promise.all([
    api.searchScope.itemStates(entries.map((entry) => entry.path)),
    api.assistant.folderSummary(path),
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

interface BrowserState {
  places: SidebarPlace[];
  view: FolderView | null;
  error: ApiError | null;
  /** Loads the sidebar and opens the first place, as the prototype opens ai-finder. */
  start: () => Promise<void>;
  openFolder: (path: string) => Promise<void>;
}

let latestRequest = 0;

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

export const useBrowserStore = create<BrowserState>()((set, get) => ({
  places: [],
  view: null,
  error: null,
  start: async () => {
    const places = await settle(() => aiFinder().files.sidebarPlaces());
    if (!places.ok) {
      set({ error: places.error });
      return;
    }
    set({ places: places.value });
    const first = places.value[0];
    if (first) await get().openFolder(first.path);
  },
  openFolder: async (path) => {
    // A slower answer for an earlier folder must not replace the folder opened last.
    const request = ++latestRequest;
    const result = await settle(() => loadFolderView(aiFinder(), path));
    if (request !== latestRequest) return;
    if (result.ok) set({ view: result.view, error: null });
    else set({ error: result.error });
  },
}));
