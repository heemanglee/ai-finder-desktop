import type { FileEntry } from '../../shared/files';
import type { IncludedItem } from '../../shared/search-scope';
import type { MenuGroup } from './menu-model';
import { isSameOrInside } from './menu-model';

// The search scope group of the right-click menus (screen contract "검색 대상
// 메뉴"). Screen text never says "인덱싱".

/** What the search scope items do. */
export interface SearchScopeActions {
  include: (path: string) => void;
  /** Asks before removing: the files themselves are not deleted. */
  exclude: (entry: Pick<FileEntry, 'path' | 'name' | 'kind'>) => void;
  refresh: () => void;
}

/** The disabled item on an item a job that has not ended will process. */
export const BUSY_LABEL = '검색 대상에 포함하는 중…';
/** Its tooltip, as in the prototype's `indexMenu`. */
export const BUSY_HINT = '진행 상황은 툴바의 검색 대상 반영 상태 버튼에서 볼 수 있어요';

/** The tooltip of the disabled "검색 대상에 포함" on a file whose text is not searched. */
export const UNSUPPORTED_HINT = 'TXT, Markdown, PDF만 본문을 검색할 수 있어요';

/**
 * File types whose text is searched: TXT, Markdown, and PDF. The indexing
 * worker keeps the same list (`documentKind` in src/workers/indexing/extract.ts).
 */
const SEARCHABLE_EXTENSIONS = new Set(['.txt', '.md', '.markdown', '.pdf']);

export function isSearchableFile(name: string): boolean {
  const dot = name.lastIndexOf('.');
  return dot > 0 && SEARCHABLE_EXTENSIONS.has(name.slice(dot).toLowerCase());
}

/**
 * Whether a path is in the search scope. The nearest included or excluded
 * path at or above it decides, as main decides (screen contract "검색 대상 메뉴").
 */
export function inSearchScope(path: string, included: readonly IncludedItem[]): boolean {
  const roots = included.flatMap((item) => [
    { root: item.path, included: true },
    ...item.excludedPaths.map((root) => ({ root, included: false })),
  ]);
  let nearest: { root: string; included: boolean } | undefined;
  for (const candidate of roots) {
    if (!isSameOrInside(path, candidate.root)) continue;
    if (!nearest || candidate.root.length > nearest.root.length) nearest = candidate;
  }
  return nearest?.included ?? false;
}

/**
 * The search scope items of a file or folder: always "검색 대상에 포함", which
 * refreshes an item already in the scope, and "검색 대상에서 제거" for an item in
 * the scope. An item a job that has not ended will process gets only the
 * disabled "검색 대상에 포함하는 중…". A file whose text is not searched gets the
 * item disabled with a tooltip. Items in the trash get no group.
 */
export function searchScopeItemGroup(
  entry: Pick<FileEntry, 'path' | 'name' | 'kind'>,
  scope: { inTrash: boolean; included: readonly IncludedItem[]; busy?: boolean },
  actions: SearchScopeActions,
): MenuGroup {
  if (scope.inTrash) return [];
  if (scope.busy) return [{ label: BUSY_LABEL, action: null, hint: BUSY_HINT, icon: 'sparkle' }];
  if (entry.kind === 'file' && !isSearchableFile(entry.name)) {
    return [{ label: '검색 대상에 포함', action: null, hint: UNSUPPORTED_HINT, icon: 'sparkle' }];
  }
  const group: MenuGroup = [
    {
      label: '검색 대상에 포함',
      action: () => {
        actions.include(entry.path);
      },
      icon: 'sparkle',
    },
  ];
  if (inSearchScope(entry.path, scope.included)) {
    group.push({
      label: '검색 대상에서 제거',
      action: () => {
        actions.exclude(entry);
      },
    });
  }
  return group;
}

/**
 * The search scope items of a folder's empty area: "이 폴더를 검색 대상에 포함"
 * while the folder is outside the scope and not in the trash, and always
 * "검색 대상 새로 고침".
 */
export function searchScopeAreaGroup(
  folderPath: string,
  scope: { inTrash: boolean; included: readonly IncludedItem[] },
  actions: SearchScopeActions,
): MenuGroup {
  const group: MenuGroup = [];
  if (!scope.inTrash && !inSearchScope(folderPath, scope.included)) {
    group.push({
      label: '이 폴더를 검색 대상에 포함',
      action: () => {
        actions.include(folderPath);
      },
      icon: 'sparkle',
    });
  }
  group.push({ label: '검색 대상 새로 고침', action: actions.refresh, icon: 'sparkle' });
  return group;
}
