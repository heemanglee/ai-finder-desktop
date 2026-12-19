import { useUiStore } from '../store/ui-store';
import { findEntry, useViewStore } from '../store/view-store';

// Quick look follows the selection (screen contract "훑어보기"): Space opens it
// on the selected item and closes it again, and moving the selection while it
// is open shows the newly selected item.

/** The selected item quick look shows: the focused one if selected, else the one selected last. */
function selectedPath(selected: string[], focus: string | null): string | null {
  if (focus !== null && selected.includes(focus)) return focus;
  return selected.at(-1) ?? null;
}

/** Space: closes quick look, or opens it on the selected item. */
export function toggleQuickLook(): void {
  const ui = useUiStore.getState();
  if (ui.openedDocument?.mode === 'quicklook') {
    ui.closeDocument();
    return;
  }
  const { selected, focus } = useViewStore.getState();
  const path = selectedPath(selected, focus);
  const entry = path === null ? null : findEntry(path);
  if (entry) ui.openDocument({ path: entry.path, mode: 'quicklook', entry });
}

/**
 * While quick look is open, shows each item the selection moves to. Clearing
 * the selection keeps the item shown. Returns the function that stops following.
 */
export function followSelection(): () => void {
  return useViewStore.subscribe((state, previous) => {
    if (state.selected === previous.selected && state.focus === previous.focus) return;
    const ui = useUiStore.getState();
    const opened = ui.openedDocument;
    if (opened?.mode !== 'quicklook') return;
    const path = selectedPath(state.selected, state.focus);
    if (path === null || path === opened.path) return;
    const entry = findEntry(path);
    if (entry) ui.openDocument({ path: entry.path, mode: 'quicklook', entry });
  });
}
