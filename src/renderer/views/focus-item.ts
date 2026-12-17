/** Moves keyboard focus to an item and scrolls it into view. */
export function focusItem(path: string): void {
  const node = document.querySelector<HTMLElement>(`#view [data-path="${CSS.escape(path)}"]`);
  node?.focus({ preventScroll: true });
  node?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
