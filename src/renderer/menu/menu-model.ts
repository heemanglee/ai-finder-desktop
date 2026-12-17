import type { AppPlatform } from '../../shared/api';
import type { FileEntry, SidebarPlace } from '../../shared/files';
import type { IconName } from '../Icon';
import { shortcutLabel } from '../shortcuts';
import { isInside } from '../store/view-store';

// The right-click menus (screen contract "우클릭"). A menu is a list of groups,
// and the menu draws a separator between groups that have items. Each feature
// builds its own group from these types, so the search scope items (AIF-35) and
// any later item join a menu as one more group in the list below.

/** One menu row. */
export interface MenuItem {
  label: string;
  /** What the item does. Null draws the item disabled. */
  action: (() => void) | null;
  /** The tooltip, for example why the item is disabled. */
  hint?: string;
  /**
   * The icon in the 16px slot in front of the label. Every item keeps the slot
   * empty or not, so labels line up. Only the search scope items have one (✦).
   */
  icon?: IconName;
  /**
   * The key of the item's shortcut, shown at the right end as `⌘[` on macOS and
   * `Ctrl+[` on Windows (`shortcutLabel`). The prototype menus have none yet.
   */
  shortcut?: string;
}

export type MenuGroup = MenuItem[];

/** What the item menu does with the item it was opened on. */
export interface ItemMenuActions {
  open: () => void;
  quickLook: () => void;
  openWithDefaultApp: () => void;
  rename: () => void;
  copy: () => void;
  move: () => void;
  moveToTrash: () => void;
}

/** What the menu of the empty area of a folder does. */
export interface AreaMenuActions {
  newFolder: () => void;
}

/**
 * The menu of a file or folder, top to bottom: open / search scope / rename,
 * copy, move / move to trash. Files also get "기본 앱으로 열기". An item in the
 * trash has no "휴지통으로 이동"; the search scope group leaves itself out there.
 */
export function itemMenu(
  entry: Pick<FileEntry, 'kind'>,
  inTrash: boolean,
  actions: ItemMenuActions,
  searchScopeGroup: MenuGroup,
): MenuGroup[] {
  return [
    [
      { label: '열기', action: actions.open },
      { label: '훑어보기', action: actions.quickLook },
      ...(entry.kind === 'file'
        ? [{ label: '기본 앱으로 열기', action: actions.openWithDefaultApp }]
        : []),
    ],
    searchScopeGroup,
    [
      { label: '이름 변경', action: actions.rename },
      { label: '복사', action: actions.copy },
      { label: '이동', action: actions.move },
    ],
    inTrash ? [] : [{ label: '휴지통으로 이동', action: actions.moveToTrash }],
  ];
}

/** The menu of the empty area of a folder: new folder / search scope. */
export function areaMenu(actions: AreaMenuActions, searchScopeGroup: MenuGroup): MenuGroup[] {
  return [[{ label: '새 폴더', action: actions.newFolder }], searchScopeGroup];
}

/** The groups that have items, which the menu draws with a separator between them. */
export function shownGroups(groups: MenuGroup[]): MenuGroup[] {
  return groups.filter((group) => group.length > 0);
}

/** The shortcut text at the right end of an item, or null when it has none. */
export function itemShortcut(item: MenuItem, platform: AppPlatform): string | null {
  return item.shortcut === undefined ? null : shortcutLabel(item.shortcut, platform);
}

/** Whether `path` is `folder` itself or inside it. Accepts `/` and `\` separators. */
export function isSameOrInside(path: string, folder: string): boolean {
  return path === folder || isInside(path, folder);
}

/**
 * Whether an item is the trash or inside it: under the path of the `trash`
 * place. Windows has no trash place (AIF-15), so nothing counts as in the trash
 * there and the menus stay whole.
 */
export function isInTrash(path: string, places: readonly SidebarPlace[]): boolean {
  return places.some((place) => place.role === 'trash' && isSameOrInside(path, place.path));
}

/**
 * Where the menu goes: at the pointer, moved left or up just enough to stay in
 * the window, as in the prototype.
 */
export function menuPosition(
  pointer: { x: number; y: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
): { left: number; top: number } {
  return {
    left: Math.max(0, Math.min(pointer.x, viewport.width - size.width)),
    top: Math.max(0, Math.min(pointer.y, viewport.height - size.height)),
  };
}
