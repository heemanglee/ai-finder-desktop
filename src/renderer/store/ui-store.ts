import { create } from 'zustand';

interface UiState {
  /** Whether the file assistant panel on the right is shown. Closed on launch, as in the prototype. */
  panelOpen: boolean;
  togglePanel: () => void;
}

export const useUiStore = create<UiState>()((set) => ({
  panelOpen: false,
  togglePanel: () => {
    set((state) => ({ panelOpen: !state.panelOpen }));
  },
}));
