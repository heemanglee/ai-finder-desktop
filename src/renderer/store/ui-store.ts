import { create } from 'zustand';
import type { FileEntry } from '../../shared/files';

/** The four ways the file view shows a folder, in toolbar order. */
export type ViewMode = 'icons' | 'list' | 'columns' | 'gallery';

/**
 * A file opened by double-click or Enter: text files in the app's editor, other
 * files in quick look (screen contract "선택과 열기"). Space and the item menu's
 * 훑어보기 open quick look too. src/renderer/document draws both windows.
 */
export interface OpenedDocument {
  path: string;
  mode: 'editor' | 'quicklook';
  /** The item as listed when it was opened. Quick look shows its kind, size, and date. */
  entry: FileEntry;
}

interface UiState {
  /** Whether the file assistant panel on the right is shown. Closed on launch, as in the prototype. */
  panelOpen: boolean;
  /** The list view on launch, as in the prototype. */
  viewMode: ViewMode;
  /** The file shown in the editor or quick look, or null when neither is open. */
  openedDocument: OpenedDocument | null;
  togglePanel: () => void;
  setViewMode: (viewMode: ViewMode) => void;
  openDocument: (document: OpenedDocument) => void;
  /** Closes the editor or quick look. */
  closeDocument: () => void;
}

export const useUiStore = create<UiState>()((set) => ({
  panelOpen: false,
  viewMode: 'list',
  openedDocument: null,
  togglePanel: () => {
    set((state) => ({ panelOpen: !state.panelOpen }));
  },
  setViewMode: (viewMode) => {
    set({ viewMode });
  },
  openDocument: (openedDocument) => {
    set({ openedDocument });
  },
  closeDocument: () => {
    set({ openedDocument: null });
  },
}));
