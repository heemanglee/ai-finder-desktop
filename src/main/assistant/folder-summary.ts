import type { Dirent } from 'node:fs';
import { lstat, readdir, stat } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import type { Result } from '../../shared/result';
import { fail, failFromError } from '../files/errors';
import { type SystemHiddenReader, hiddenRules, readSystemHiddenNames } from '../files/hidden';

/**
 * The summary bar sentence for a folder (MVP spec "요약 바", preload API
 * "폴더 요약 `assistant.folderSummary`", AIF-24). It is built from file system
 * information only: the names of the folders right below, the kinds of files,
 * and the most recently changed file. No model and no index.
 */

/** How many items below the folder are looked at before the sentence is made from what was seen. */
export const FOLDER_SUMMARY_MAX_ENTRIES = 5_000;

/** How many folders of one depth are read together, so one hidden attribute read covers them. */
const FOLDERS_PER_BATCH = 50;

/** File kinds in the order of the spec's table. Ties in the sentence follow this order. */
const FILE_KINDS: readonly { label: string; extensions: readonly string[] }[] = [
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
function fileKindOf(name: string): number | undefined {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return undefined;
  return KIND_OF_EXTENSION.get(name.slice(dot + 1).toLowerCase());
}

/** Korean order, numbers compared by value: the order of the list's 이름 column. */
const compareNames = (a: string, b: string) => a.localeCompare(b, 'ko', { numeric: true });

/** What a scan saw below the opened folder. */
export interface FolderScan {
  /** Each folder right below the opened folder, with the number of items seen under it. */
  subfolders: { name: string; itemCount: number }[];
  /** The number of files seen of each kind, by index in `FILE_KINDS`. Other files are not counted here. */
  kindCounts: number[];
  /** Whether any file was seen, including files of no listed kind. */
  hasFiles: boolean;
  /** The file with the latest modification time. */
  latest: { name: string; modifiedMs: number } | undefined;
  /** Whether the scan stopped at the item limit. */
  truncated: boolean;
}

export interface FolderScanOptions {
  signal?: AbortSignal;
  maxEntries?: number;
  readSystemHidden?: SystemHiddenReader;
}

class ScanCancelled extends Error {}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new ScanCancelled();
}

/** A folder waiting to be read, with the index of the opened folder's child it is under. */
interface Pending {
  path: string;
  /** Undefined for the opened folder itself. */
  top: number | undefined;
}

/**
 * Reads the folders of one batch and the hidden attributes of all of them at
 * once. A folder that cannot be read gives no items, so the scan goes on.
 * The opened folder is read on its own first, and its error is returned.
 */
async function readBatch(
  batch: readonly Pending[],
  readSystemHidden: SystemHiddenReader,
): Promise<(Dirent[] | undefined)[]> {
  const [listings, rules] = await Promise.all([
    Promise.all(
      batch.map((folder) => readdir(folder.path, { withFileTypes: true }).catch(() => undefined)),
    ),
    hiddenRules(
      batch.map((folder) => folder.path),
      readSystemHidden,
    ),
  ]);
  return listings.map((entries, index) =>
    entries?.filter((entry) => rules[index]?.(entry.name) !== true),
  );
}

/**
 * Looks at the items below `root`, nearest depth first, up to `maxEntries`
 * items. Hidden items are left out by the list's rule (`hidden.ts`). Symbolic
 * links and Windows junctions are not followed: they count as files, with the
 * link's own modification time. A subfolder that cannot be read is skipped.
 *
 * `root` must be a readable folder: the caller checks it first.
 */
async function scanFolder(
  root: string,
  rootEntries: readonly Dirent[],
  options: FolderScanOptions = {},
): Promise<FolderScan> {
  const { signal, maxEntries = FOLDER_SUMMARY_MAX_ENTRIES } = options;
  const readSystemHidden = options.readSystemHidden ?? readSystemHiddenNames;
  const scan: FolderScan = {
    subfolders: [],
    kindCounts: FILE_KINDS.map(() => 0),
    hasFiles: false,
    latest: undefined,
    truncated: false,
  };
  let seen = 0;

  /** Records the items of one folder. Returns the folders to read next. */
  const visit = async (folder: Pending, entries: readonly Dirent[]): Promise<Pending[]> => {
    const next: Pending[] = [];
    const files: string[] = [];
    for (const entry of entries) {
      if (seen >= maxEntries) {
        scan.truncated = true;
        break;
      }
      seen += 1;
      // `Dirent.isDirectory()` is false for a symbolic link, so links are never followed.
      const isFolder = entry.isDirectory();
      let top = folder.top;
      if (top === undefined) {
        if (isFolder) top = scan.subfolders.push({ name: entry.name, itemCount: 0 }) - 1;
      } else {
        const subfolder = scan.subfolders[top];
        if (subfolder) subfolder.itemCount += 1;
      }
      if (isFolder) {
        next.push({ path: join(folder.path, entry.name), top });
        continue;
      }
      scan.hasFiles = true;
      files.push(entry.name);
      const kind = fileKindOf(entry.name);
      if (kind !== undefined) scan.kindCounts[kind] = (scan.kindCounts[kind] ?? 0) + 1;
    }
    const times = await Promise.all(
      files.map((name) =>
        lstat(join(folder.path, name)).then(
          (info) => info.mtimeMs,
          () => undefined,
        ),
      ),
    );
    times.forEach((modifiedMs, index) => {
      const name = files[index];
      if (modifiedMs === undefined || name === undefined) return;
      // The first file seen wins a tie, so the nearest file is named.
      if (scan.latest === undefined || modifiedMs > scan.latest.modifiedMs) {
        scan.latest = { name, modifiedMs };
      }
    });
    return next;
  };

  /** Whether the limit was reached. A function, because `visit` changes `scan` between checks. */
  const full = () => scan.truncated;

  let queue = await visit({ path: root, top: undefined }, rootEntries);
  while (queue.length > 0 && !full()) {
    const following: Pending[] = [];
    for (let start = 0; start < queue.length && !full(); start += FOLDERS_PER_BATCH) {
      throwIfAborted(signal);
      const batch = queue.slice(start, start + FOLDERS_PER_BATCH);
      const listings = await readBatch(batch, readSystemHidden);
      throwIfAborted(signal);
      for (const [index, folder] of batch.entries()) {
        const entries = listings[index];
        if (entries === undefined || full()) continue;
        following.push(...(await visit(folder, entries)));
      }
    }
    queue = following;
  }
  return scan;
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

/**
 * Makes the summary sentence for `requested`. The opened folder follows
 * `listFolder`'s errors: `invalid-input` for a relative path or a file,
 * `not-found`, `access-denied`, `temporarily-unavailable`, or `internal` when
 * it cannot be read. `cancelled` when `signal` aborts before the sentence is made.
 */
export async function folderSummary(
  requested: string,
  options: FolderScanOptions = {},
): Promise<Result<string>> {
  if (!isAbsolute(requested)) {
    return fail('invalid-input', `${requested} is not an absolute path.`, requested);
  }
  const path = resolve(requested);
  const cancelled = () => fail('cancelled', `The summary of ${path} was replaced.`, path);
  let rootEntries: Dirent[];
  try {
    // The opened folder may itself be a link to a folder, which opens like a folder in the list.
    if (!(await stat(path)).isDirectory()) {
      return fail('invalid-input', `${path} is not a folder.`, path);
    }
    rootEntries = await readdir(path, { withFileTypes: true });
  } catch (error) {
    return failFromError(error, path);
  }
  try {
    throwIfAborted(options.signal);
    const [isHidden] = await hiddenRules([path], options.readSystemHidden ?? readSystemHiddenNames);
    const visible = rootEntries.filter((entry) => isHidden?.(entry.name) !== true);
    const scan = await scanFolder(path, visible, options);
    throwIfAborted(options.signal);
    return { ok: true, value: summarySentence(scan) };
  } catch (error) {
    if (error instanceof ScanCancelled) return cancelled();
    return failFromError(error, path);
  }
}
