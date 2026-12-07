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

/** Folders first, then by name in Korean order with numbers compared by value. */
export function sortEntries(entries: FileEntry[]): FileEntry[] {
  return [...entries].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
    return a.name.localeCompare(b.name, 'ko', { numeric: true });
  });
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
