import type { AppPlatform } from '../shared/api';
import type { ViewMode } from './store/ui-store';
import type { SelectMode } from './store/view-store';

// Keyboard shortcuts for both systems, in one place (MVP spec "단축키"). macOS
// uses ⌘. Windows uses Ctrl in its place and also takes the Explorer Alt+arrow
// keys. Screens show the ⌘ or Ctrl form only, never the Alt form.

/** What a browsing shortcut does. The editor's save key is `isSaveKey`. */
export type ShortcutAction = 'back' | 'forward' | 'up' | { view: ViewMode };

/** ⌘1~⌘4 (Ctrl+1~Ctrl+4) in toolbar order. */
const VIEW_KEYS: Partial<Record<string, ViewMode>> = {
  1: 'icons',
  2: 'list',
  3: 'columns',
  4: 'gallery',
};

type KeyInput = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'> &
  Partial<Pick<KeyboardEvent, 'code'>>;

/** ⌘ on macOS, Ctrl on Windows, with no other modifier. */
function commandOnly(input: KeyInput, platform: AppPlatform): boolean {
  const command = platform === 'darwin' ? input.metaKey : input.ctrlKey;
  const other = platform === 'darwin' ? input.ctrlKey : input.metaKey;
  return command && !other && !input.altKey && !input.shiftKey;
}

function altOnly(input: KeyInput): boolean {
  return input.altKey && !input.metaKey && !input.ctrlKey && !input.shiftKey;
}

/**
 * How a click with modifier keys changes the selection: Shift selects a range,
 * ⌘ (Ctrl on Windows) adds or removes the item, and a plain click selects it alone.
 */
export function clickSelectMode(
  input: Pick<MouseEvent, 'metaKey' | 'ctrlKey' | 'shiftKey'>,
  platform: AppPlatform,
): SelectMode {
  if (input.shiftKey) return 'range';
  const command = platform === 'darwin' ? input.metaKey : input.ctrlKey;
  return command ? 'toggle' : 'only';
}

/** A shortcut as tooltips and menus show it: `⌘[` on macOS, `Ctrl+[` on Windows. */
export function shortcutLabel(key: string, platform: AppPlatform): string {
  return platform === 'darwin' ? `⌘${key}` : `Ctrl+${key}`;
}

/**
 * The browsing shortcut a key press stands for, or null.
 *
 * | Action | macOS | Windows               |
 * | ------ | ----- | --------------------- |
 * | back   | ⌘[    | Ctrl+[, Alt+←         |
 * | forward| ⌘]    | Ctrl+], Alt+→         |
 * | up     | ⌘↑    | Ctrl+↑, Alt+↑         |
 * | view   | ⌘1~⌘4 | Ctrl+1~Ctrl+4         |
 */
export function shortcutAction(input: KeyInput, platform: AppPlatform): ShortcutAction | null {
  if (commandOnly(input, platform)) {
    if (input.key === '[') return 'back';
    if (input.key === ']') return 'forward';
    if (input.key === 'ArrowUp') return 'up';
    const view = VIEW_KEYS[input.key];
    if (view) return { view };
  }
  if (platform === 'win32' && altOnly(input)) {
    if (input.key === 'ArrowLeft') return 'back';
    if (input.key === 'ArrowRight') return 'forward';
    if (input.key === 'ArrowUp') return 'up';
  }
  return null;
}

/**
 * The editor's save key: ⌘S on macOS, Ctrl+S on Windows. The key's position
 * (`code`) also counts, so it works while a Korean input source turns `s` into `ㄴ`.
 */
export function isSaveKey(input: KeyInput, platform: AppPlatform): boolean {
  return commandOnly(input, platform) && (input.key.toLowerCase() === 's' || input.code === 'KeyS');
}
