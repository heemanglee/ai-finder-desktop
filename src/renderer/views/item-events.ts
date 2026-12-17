import type { DragEvent, KeyboardEvent, MouseEvent } from 'react';
import type { FileEntry } from '../../shared/files';
import { aiFinder } from '../api';
import { endItemDrag, startItemDrag } from '../drag';
import { openItemMenu } from '../menu/commands';
import { focusItem } from './focus-item';
import { clickSelectMode } from '../shortcuts';
import { useViewStore } from '../store/view-store';

// What every item in the four views shares: click to select, ⌘-click (Ctrl-click
// on Windows) and Shift-click to select more, double-click to open. As in the
// prototype, selecting only changes classes on the items already drawn, so the
// two clicks of a double-click land on the same element.

/** The items of the file view in the order shown, or those under `scope` in it. */
function itemOrder(scope = ''): string[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(`#view ${scope} [data-path]`),
    (node) => node.dataset.path ?? '',
  );
}

export { focusItem };

/** Whether a key press carries ⌘, Ctrl, or Alt, which belong to the app shortcuts. */
export function hasCommandKey(event: KeyboardEvent): boolean {
  return event.metaKey || event.ctrlKey || event.altKey;
}

/** Arrow keys: moves the selection through the items under `scope`, or extends it with Shift. */
export function moveBy(step: number, event: KeyboardEvent, scope = ''): void {
  event.preventDefault();
  const next = useViewStore.getState().moveSelection(step, itemOrder(scope), event.shiftKey);
  if (next !== null) focusItem(next);
}

/** Clicks on the disclosure triangle expand a row and do not select or open it. */
const onDisclosure = (event: MouseEvent) =>
  event.target instanceof Element && event.target.closest('.disclosure') !== null;

/** The props that make an element a selectable, openable item. */
export function itemProps(entry: FileEntry, scope = '') {
  return {
    tabIndex: 0,
    'data-path': entry.path,
    onClick: (event: MouseEvent) => {
      if (onDisclosure(event)) return;
      const mode = clickSelectMode(event, aiFinder().platform);
      useViewStore.getState().select(entry.path, mode, mode === 'range' ? itemOrder(scope) : []);
    },
    onDoubleClick: (event: MouseEvent) => {
      if (!onDisclosure(event)) useViewStore.getState().open(entry);
    },
    // Right-click selects the item alone and opens its menu.
    onContextMenu: (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      void openItemMenu(entry, event.clientX, event.clientY);
    },
    // Dropping an item on the panel attaches it to the next question.
    draggable: true,
    onDragStart: (event: DragEvent) => {
      startItemDrag(entry, event);
    },
    onDragEnd: endItemDrag,
  };
}
