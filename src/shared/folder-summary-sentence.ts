// Sentence rules of the summary bar (MVP spec "요약 바", AIF-24). Main makes the
// sentence from a scan of the file system, and the mock preload from its sample
// tree, so both sides use these rules and the reference images match main.

/** File kinds in the order of the spec's table. Ties in the sentence follow this order. */
export const FILE_KINDS: readonly { label: string; extensions: readonly string[] }[] = [
  { label: 'PDF', extensions: ['pdf'] },
  { label: 'Markdown', extensions: ['md', 'markdown'] },
  { label: '텍스트', extensions: ['txt'] },
  { label: 'Word', extensions: ['doc', 'docx'] },
  { label: '한글', extensions: ['hwp', 'hwpx'] },
  { label: '스프레드시트', extensions: ['xls', 'xlsx', 'csv', 'numbers'] },
  { label: '프레젠테이션', extensions: ['ppt', 'pptx', 'key'] },
  {
    label: '이미지',
    extensions: ['png', 'jpg', 'jpeg', 'gif', 'heic', 'webp', 'svg', 'bmp', 'tiff'],
  },
  { label: '동영상', extensions: ['mp4', 'mov', 'avi', 'mkv', 'webm'] },
  { label: '오디오', extensions: ['mp3', 'm4a', 'wav', 'aac', 'flac'] },
  { label: '압축', extensions: ['zip', '7z', 'rar', 'tar', 'gz'] },
];

const KIND_OF_EXTENSION = new Map(
  FILE_KINDS.flatMap((kind, index) => kind.extensions.map((ext) => [ext, index] as const)),
);

/** The index of the file's kind in `FILE_KINDS`, or undefined for "그 밖의 파일". */
export function fileKindOf(name: string): number | undefined {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return undefined;
  return KIND_OF_EXTENSION.get(name.slice(dot + 1).toLowerCase());
}

/** Korean order, numbers compared by value: the order of the list's 이름 column. */
const compareNames = (a: string, b: string) => a.localeCompare(b, 'ko', { numeric: true });

/** A file seen by the scan, for choosing the most recently changed one. */
export interface LatestFile {
  name: string;
  modifiedMs: number;
  /** The path from the opened folder, with `/` between names on every OS. */
  relativePath: string;
  /** 1 for an item right below the opened folder. */
  depth: number;
}

/** What a scan saw below the opened folder. */
export interface FolderScan {
  /** Each folder right below the opened folder, with the number of items seen under it. */
  subfolders: { name: string; itemCount: number }[];
  /** The number of files seen of each kind, by index in `FILE_KINDS`. Other files are not counted here. */
  kindCounts: number[];
  /** Whether any file was seen, including files of no listed kind. */
  hasFiles: boolean;
  /**
   * The file with the latest modification time. Of files with the same time,
   * the one nearest the opened folder, then the one whose relative path comes
   * first in name order (MVP spec "AIF-26 구현에서 정한 세부" 4).
   */
  latest: LatestFile | undefined;
  /** Whether the scan stopped at the item limit. */
  truncated: boolean;
}

/** Whether `candidate` should be named instead of `current` as the most recently changed file. */
export function isLater(candidate: LatestFile, current: LatestFile | undefined): boolean {
  if (current === undefined) return true;
  if (candidate.modifiedMs !== current.modifiedMs) return candidate.modifiedMs > current.modifiedMs;
  if (candidate.depth !== current.depth) return candidate.depth < current.depth;
  // Not the `readdir` order, which differs between macOS and Windows.
  return compareNames(candidate.relativePath, current.relativePath) < 0;
}

/** The date as the list's 수정일 column shows it, in the local time zone: "2026년 12월 15일". */
function dateLabel(modifiedMs: number): string {
  const date = new Date(modifiedMs);
  return `${String(date.getFullYear())}년 ${String(date.getMonth() + 1)}월 ${String(date.getDate())}일`;
}

/** Up to three names joined by `separator`, with "등의" when there were more. */
function joinTop(names: readonly string[], separator: string): string {
  const shown = names.slice(0, 3).join(separator);
  return names.length > 3 ? `${shown} 등의` : shown;
}

/** The summary sentence for a scan, by the spec's rules and table. */
export function summarySentence(scan: FolderScan): string {
  const folders = [...scan.subfolders]
    .sort((a, b) => b.itemCount - a.itemCount || compareNames(a.name, b.name))
    .map((folder) => folder.name);
  const kinds = scan.kindCounts
    .map((count, index) => ({ count, index }))
    .filter((kind) => kind.count > 0)
    // `sort` is stable, so equal counts keep the table's order.
    .sort((a, b) => b.count - a.count)
    .map((kind) => FILE_KINDS[kind.index]?.label ?? '');

  if (!scan.hasFiles) {
    if (folders.length === 0) return '빈 폴더예요.';
    return `${joinTop(folders, ' · ')} 폴더가 있어요. 안에 파일은 없어요.`;
  }
  const where = folders.length > 0 ? `${joinTop(folders, ' · ')} 폴더에 ` : '';
  const what =
    kinds.length > 0 ? `${joinTop(kinds, ', ')} 파일이 있어요.` : '여러 형식의 파일이 있어요.';
  const latest =
    scan.latest === undefined
      ? ''
      : ` 가장 최근에 바뀐 파일: ${scan.latest.name} (${dateLabel(scan.latest.modifiedMs)})`;
  return `${where}${what}${latest}`;
}
