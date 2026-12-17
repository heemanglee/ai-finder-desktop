import { describe, expect, it, vi } from 'vitest';
import {
  inSearchScope,
  isSearchableFile,
  searchScopeAreaGroup,
  searchScopeItemGroup,
  UNSUPPORTED_HINT,
  type SearchScopeActions,
} from '../../src/renderer/menu/search-scope-menu';
import type { IncludedItem } from '../../src/shared/search-scope';

// The search scope group of the right-click menus (screen contract "검색 대상 메뉴").

const actions = (): SearchScopeActions => ({
  include: vi.fn(),
  exclude: vi.fn(),
  refresh: vi.fn(),
});
const included: IncludedItem[] = [
  { path: '/홈/ai-finder', excludedPaths: ['/홈/ai-finder/docs'] },
  { path: '/홈/ai-finder/docs/specs', excludedPaths: [] },
];

describe('inSearchScope', () => {
  it('follows the nearest included or excluded path at or above the item', () => {
    expect(inSearchScope('/홈/ai-finder', included)).toBe(true);
    expect(inSearchScope('/홈/ai-finder/AGENTS.md', included)).toBe(true);
    expect(inSearchScope('/홈/ai-finder/docs', included)).toBe(false);
    expect(inSearchScope('/홈/ai-finder/docs/a.md', included)).toBe(false);
    expect(inSearchScope('/홈/ai-finder/docs/specs/b.md', included)).toBe(true);
  });

  it('counts paths outside every included item as outside', () => {
    expect(inSearchScope('/홈/여행', included)).toBe(false);
    expect(inSearchScope('/홈/ai-finder-old', included)).toBe(false);
    expect(inSearchScope('/홈/ai-finder', [])).toBe(false);
  });
});

describe('isSearchableFile', () => {
  it('takes TXT, Markdown, and PDF by extension, in any case', () => {
    for (const name of ['a.txt', 'b.md', 'c.markdown', 'd.PDF']) {
      expect(isSearchableFile(name)).toBe(true);
    }
    for (const name of ['e.png', 'f.docx', 'md', '.md']) expect(isSearchableFile(name)).toBe(false);
  });
});

describe('searchScopeItemGroup', () => {
  const outside = { inTrash: false, included: [] };
  const inside = { inTrash: false, included };

  it('offers 검색 대상에 포함 with ✦ for an item outside the scope', () => {
    const run = actions();
    const group = searchScopeItemGroup(
      { path: '/홈/여행', name: '여행', kind: 'folder' },
      outside,
      run,
    );
    expect(group.map((item) => [item.label, item.icon])).toEqual([['검색 대상에 포함', 'sparkle']]);
    group[0]?.action?.();
    expect(run.include).toHaveBeenCalledWith('/홈/여행');
  });

  it('adds 검색 대상에서 제거 without an icon for an item in the scope', () => {
    const run = actions();
    const entry = { path: '/홈/ai-finder/AGENTS.md', name: 'AGENTS.md', kind: 'file' as const };
    const group = searchScopeItemGroup(entry, inside, run);
    expect(group.map((item) => [item.label, item.icon])).toEqual([
      ['검색 대상에 포함', 'sparkle'],
      ['검색 대상에서 제거', undefined],
    ]);
    group[1]?.action?.();
    expect(run.exclude).toHaveBeenCalledWith(entry);
  });

  it('disables 검색 대상에 포함 with a tooltip for a file whose text is not searched', () => {
    const group = searchScopeItemGroup(
      { path: '/홈/ai-finder/logo.png', name: 'logo.png', kind: 'file' },
      inside,
      actions(),
    );
    expect(group).toEqual([
      { label: '검색 대상에 포함', action: null, hint: UNSUPPORTED_HINT, icon: 'sparkle' },
    ]);
  });

  it('is empty for an item in the trash', () => {
    const entry = { path: '/홈/휴지통/a.md', name: 'a.md', kind: 'file' as const };
    expect(searchScopeItemGroup(entry, { inTrash: true, included }, actions())).toEqual([]);
  });
});

describe('searchScopeAreaGroup', () => {
  it('offers 이 폴더를 검색 대상에 포함 only while the folder is outside the scope', () => {
    const run = actions();
    const outsideGroup = searchScopeAreaGroup('/홈/여행', { inTrash: false, included }, run);
    expect(outsideGroup.map((item) => item.label)).toEqual([
      '이 폴더를 검색 대상에 포함',
      '검색 대상 새로 고침',
    ]);
    outsideGroup[0]?.action?.();
    expect(run.include).toHaveBeenCalledWith('/홈/여행');
    outsideGroup[1]?.action?.();
    expect(run.refresh).toHaveBeenCalledOnce();

    const insideGroup = searchScopeAreaGroup('/홈/ai-finder', { inTrash: false, included }, run);
    expect(insideGroup.map((item) => [item.label, item.icon])).toEqual([
      ['검색 대상 새로 고침', 'sparkle'],
    ]);
  });

  it('offers only 검색 대상 새로 고침 in the trash', () => {
    const group = searchScopeAreaGroup('/홈/휴지통', { inTrash: true, included: [] }, actions());
    expect(group.map((item) => item.label)).toEqual(['검색 대상 새로 고침']);
  });
});
