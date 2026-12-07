import { create } from 'zustand';

/** The four ways the file view shows a folder, in toolbar order. */
export type ViewMode = 'icons' | 'list' | 'columns' | 'gallery';

interface UiState {
  /** Whether the file assistant panel on the right is shown. Closed on launch, as in the prototype. */
  panelOpen: boolean;
  /** The list view on launch, as in the prototype. */
  viewMode: ViewMode;
  togglePanel: () => void;
  setViewMode: (viewMode: ViewMode) => void;
}

export const useUiStore = create<UiState>()((set) => ({
  panelOpen: false,
  viewMode: 'list',
  togglePanel: () => {
    set((state) => ({ panelOpen: !state.panelOpen }));
  },
  setViewMode: (viewMode) => {
    set({ viewMode });
  },
}));
