import type { AppPlatform } from '../shared/api';

// Keyboard shortcuts for both systems, in one place (MVP spec "단축키"). macOS
// uses ⌘. Windows uses Ctrl in its place and also takes the Explorer Alt+arrow
// keys. Screens show the ⌘ or Ctrl form only, never the Alt form.

/** What a browsing shortcut does. The view mode keys (AIF-18) and the editor save key (AIF-23) are added here. */
export type ShortcutAction = 'back' | 'forward' | 'up';

type KeyInput = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

/** ⌘ on macOS, Ctrl on Windows, with no other modifier. */
function commandOnly(input: KeyInput, platform: AppPlatform): boolean {
  const command = platform === 'darwin' ? input.metaKey : input.ctrlKey;
  const other = platform === 'darwin' ? input.ctrlKey : input.metaKey;
  return command && !other && !input.altKey && !input.shiftKey;
}

function altOnly(input: KeyInput): boolean {
  return input.altKey && !input.metaKey && !input.ctrlKey && !input.shiftKey;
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
 */
export function shortcutAction(input: KeyInput, platform: AppPlatform): ShortcutAction | null {
  if (commandOnly(input, platform)) {
    if (input.key === '[') return 'back';
    if (input.key === ']') return 'forward';
    if (input.key === 'ArrowUp') return 'up';
  }
  if (platform === 'win32' && altOnly(input)) {
    if (input.key === 'ArrowLeft') return 'back';
    if (input.key === 'ArrowRight') return 'forward';
    if (input.key === 'ArrowUp') return 'up';
  }
  return null;
}
