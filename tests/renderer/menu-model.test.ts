import { describe, expect, it, vi } from 'vitest';
import {
  areaMenu,
  isInTrash,
  itemMenu,
  itemShortcut,
  menuPosition,
  shownGroups,
  type ItemMenuActions,
  type MenuGroup,
} from '../../src/renderer/menu/menu-model';
import type { SidebarPlace } from '../../src/shared/files';

// The right-click menus of the screen contract "우클릭" (AIF-20).

const actions = (): ItemMenuActions => ({
  open: vi.fn(),
  quickLook: vi.fn(),
  openWithDefaultApp: vi.fn(),
  rename: vi.fn(),
  copy: vi.fn(),
  move: vi.fn(),
  moveToTrash: vi.fn(),
});

const labels = (groups: MenuGroup[]) =>
  shownGroups(groups).map((group) => group.map((item) => item.label));

const searchGroup: MenuGroup = [
  { label: '검색 대상에 포함', action: vi.fn(), icon: 'sparkle' },
  { label: '검색 대상에서 제거', action: vi.fn() },
];

describe('itemMenu', () => {
  it('groups a file as open / search scope / rename, copy, move / trash, with 기본 앱으로 열기', () => {
    expect(labels(itemMenu({ kind: 'file' }, false, actions(), searchGroup))).toEqual([
      ['열기', '훑어보기', '기본 앱으로 열기'],
      ['검색 대상에 포함', '검색 대상에서 제거'],
      ['이름 변경', '복사', '이동'],
      ['휴지통으로 이동'],
    ]);
  });

  it('leaves 기본 앱으로 열기 out for a folder', () => {
    expect(labels(itemMenu({ kind: 'folder' }, false, actions(), searchGroup))[0]).toEqual([
      '열기',
      '훑어보기',
    ]);
  });

  it('leaves 휴지통으로 이동 and an empty search scope group out for an item in the trash', () => {
    expect(labels(itemMenu({ kind: 'file' }, true, actions(), []))).toEqual([
      ['열기', '훑어보기', '기본 앱으로 열기'],
      ['이름 변경', '복사', '이동'],
    ]);
  });

  it('runs the action of each item', () => {
    const run = actions();
    const items = itemMenu({ kind: 'file' }, false, run, []).flat();
    for (const item of items) item.action?.();
    for (const action of Object.values(run)) expect(action).toHaveBeenCalledOnce();
  });

  it('takes another feature as one more group, in the same item shape', () => {
    const later: MenuGroup = [{ label: '다른 항목', action: null, hint: '이유' }];
    const groups = itemMenu({ kind: 'file' }, false, actions(), later);
    expect(groups[1]).toBe(later);
  });
});

describe('areaMenu', () => {
  it('shows 새 폴더, then the search scope group', () => {
    const newFolder = vi.fn();
    const groups = areaMenu({ newFolder }, [
      { label: '검색 대상 새로 고침', action: vi.fn(), icon: 'sparkle' },
    ]);
    expect(labels(groups)).toEqual([['새 폴더'], ['검색 대상 새로 고침']]);
    groups[0]?.[0]?.action?.();
    expect(newFolder).toHaveBeenCalledOnce();
  });
});

describe('itemShortcut', () => {
  it('writes ⌘ on macOS and Ctrl+ on Windows', () => {
    const item = { label: '뒤로', action: null, shortcut: '[' };
    expect(itemShortcut(item, 'darwin')).toBe('⌘[');
    expect(itemShortcut(item, 'win32')).toBe('Ctrl+[');
  });

  it('shows nothing for an item without a shortcut', () => {
    expect(itemShortcut({ label: '열기', action: null }, 'darwin')).toBeNull();
  });
});

describe('isInTrash', () => {
  const place = (role: SidebarPlace['role'], path: string): SidebarPlace => ({
    section: 'locations',
    name: path,
    path,
    role,
  });
  const mac = [place('home', '/Users/me'), place('trash', '/Users/me/.Trash')];

  it('counts the trash place and everything under it', () => {
    expect(isInTrash('/Users/me/.Trash', mac)).toBe(true);
    expect(isInTrash('/Users/me/.Trash/a/b.txt', mac)).toBe(true);
  });

  it('does not count a sibling whose name starts the same', () => {
    expect(isInTrash('/Users/me/.Trashes/a', mac)).toBe(false);
    expect(isInTrash('/Users/me/문서', mac)).toBe(false);
  });

  it('counts nothing without a trash place, as on Windows (AIF-15)', () => {
    const windows = [place('home', 'C:\\Users\\me')];
    expect(isInTrash('C:\\$Recycle.Bin\\S-1\\a.txt', windows)).toBe(false);
    expect(isInTrash('C:\\Users\\me\\a.txt', [])).toBe(false);
  });
});

describe('menuPosition', () => {
  const viewport = { width: 1280, height: 800 };
  const size = { width: 190, height: 260 };

  it('opens at the pointer', () => {
    expect(menuPosition({ x: 310, y: 208 }, size, viewport)).toEqual({ left: 310, top: 208 });
  });

  it('moves left and up to stay inside the window', () => {
    expect(menuPosition({ x: 1200, y: 700 }, size, viewport)).toEqual({ left: 1090, top: 540 });
  });
});
