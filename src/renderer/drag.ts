import type { DragEvent } from 'react';
import type { FileEntry } from '../shared/files';

// Dragging an item from the file view onto the panel attaches it to the next
// question. Only items dragged from this window count: a drop carrying the same
// type from elsewhere is ignored, as in the prototype.

/** The drag data type of an item of the file view. */
const ITEM_DRAG_TYPE = 'application/x-ai-finder-item';

let dragged: FileEntry | null = null;

/** Starts dragging an item of the file view. */
export function startItemDrag(entry: FileEntry, event: DragEvent): void {
  dragged = entry;
  event.dataTransfer.setData(ITEM_DRAG_TYPE, entry.path);
  event.dataTransfer.effectAllowed = 'copy';
}

export function endItemDrag(): void {
  dragged = null;
}

/** Whether the drag over the panel is an item of the file view. */
export function isItemDrag(event: DragEvent): boolean {
  return dragged !== null && event.dataTransfer.types.includes(ITEM_DRAG_TYPE);
}

/** The item dropped on the panel, or null when the drop is not one this window started. */
export function droppedItem(event: DragEvent): FileEntry | null {
  const path = event.dataTransfer.getData(ITEM_DRAG_TYPE);
  return dragged !== null && dragged.path === path ? dragged : null;
}
