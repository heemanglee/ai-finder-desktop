import type { FileEntry } from '../shared/files';

// Labels in the list follow the prototype: "Markdown 문서", "2KB", "2026년 12월 6일".

const KINDS: Record<string, { label: string; badge: string; tone: string }> = {
  md: { label: 'Markdown 문서', badge: 'MD', tone: 'markdown' },
  html: { label: 'HTML 문서', badge: 'HTML', tone: 'html' },
  css: { label: 'CSS 문서', badge: 'CSS', tone: 'css' },
  js: { label: 'JavaScript 문서', badge: 'JS', tone: 'js' },
  pdf: { label: 'PDF 문서', badge: 'PDF', tone: 'pdf' },
  txt: { label: '텍스트 문서', badge: 'TXT', tone: 'text' },
  png: { label: 'PNG 이미지', badge: 'PNG', tone: 'image' },
};

const OTHER = { label: '문서', badge: 'DOC', tone: 'markdown' };

function extension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** The kind of document, for the file icon's color band and label. */
export function documentKind(name: string): { label: string; badge: string; tone: string } {
  return KINDS[extension(name)] ?? OTHER;
}

export function kindLabel(entry: FileEntry): string {
  return entry.kind === 'folder' ? '폴더' : documentKind(entry.name).label;
}

export function sizeLabel(entry: FileEntry): string {
  return entry.kind === 'folder' ? '--' : `${String(Math.ceil(entry.size / 1024))}KB`;
}

/** The date in the local time zone. */
export function dateLabel(entry: FileEntry): string {
  const date = new Date(entry.modifiedAt);
  return `${String(date.getFullYear())}년 ${String(date.getMonth() + 1)}월 ${String(date.getDate())}일`;
}

/** The list view columns a folder can be sorted by, in header order. */
export type SortKey = 'name' | 'date' | 'size' | 'kind';

export interface SortOrder {
  key: SortKey;
  direction: 'ascending' | 'descending';
  /**
   * Whether the user picked a column. Until then folders come first (MVP spec):
   * after that, folders and files are sorted together, as in the prototype.
   */
  chosen: boolean;
}

/** Folders first, then by name. The order a folder opens in. */
export const DEFAULT_SORT: SortOrder = { key: 'name', direction: 'ascending', chosen: false };

/** Korean order, numbers compared by value: the order of the 이름 column. */
export const compareNames = (a: string, b: string) => a.localeCompare(b, 'ko', { numeric: true });

const byName = (a: FileEntry, b: FileEntry) => compareNames(a.name, b.name);

const COMPARE: Record<SortKey, (a: FileEntry, b: FileEntry) => number> = {
  name: byName,
  date: (a, b) => Date.parse(a.modifiedAt) - Date.parse(b.modifiedAt),
  size: (a, b) => a.size - b.size,
  kind: (a, b) => kindLabel(a).localeCompare(kindLabel(b), 'ko', { numeric: true }),
};

/**
 * Sorts by the chosen column in Korean order, numbers compared by value. Items
 * that tie keep name order whatever the direction, so equal dates stay readable.
 */
export function sortEntries(entries: FileEntry[], order: SortOrder = DEFAULT_SORT): FileEntry[] {
  const sign = order.direction === 'ascending' ? 1 : -1;
  return [...entries].sort((a, b) => {
    if (!order.chosen && a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
    return sign * COMPARE[order.key](a, b) || byName(a, b);
  });
}

const EDITABLE = new Set(['md', 'html', 'css', 'js', 'txt']);

/**
 * Whether double-clicking the file opens the app's editor. Other files open in
 * quick look (screen contract "선택과 열기").
 */
export function isEditable(name: string): boolean {
  return EDITABLE.has(extension(name));
}

/**
 * Each folder on the way to `path`, for the path bar and ⌘↑. Accepts `/` and `\`
 * separators. A Windows drive step opens the drive root (`C:\`): `C:` alone
 * would mean the current folder on that drive.
 */
export function pathSteps(path: string): { name: string; path: string }[] {
  const separator = path.includes('\\') ? '\\' : '/';
  const parts = path.split(separator);
  return parts.flatMap((name, index) => {
    if (!name) return [];
    const stepPath = parts.slice(0, index + 1).join(separator);
    const driveRoot = index === 0 && separator === '\\' && name.endsWith(':');
    return [{ name, path: driveRoot ? `${stepPath}\\` : stepPath }];
  });
}

/**
 * The folders the column view shows, one column each, down to `path`. Columns
 * start at the home folder when `path` is inside it, as the prototype starts at
 * 홈, so the real app shows no `/` or `Users` column. Elsewhere they start at
 * the top step.
 */
export function columnFolders(
  path: string,
  homePath: string | undefined,
): { name: string; path: string }[] {
  const steps = pathSteps(path);
  const home = steps.findIndex((step) => step.path === homePath);
  return steps.slice(Math.max(home, 0));
}

/** The folders that hold an item, for the preview's "위치" line: `홈 › ai-finder`. */
export function locationLabel(path: string): string {
  return pathSteps(path)
    .slice(0, -1)
    .map((step) => step.name)
    .join(' › ');
}
