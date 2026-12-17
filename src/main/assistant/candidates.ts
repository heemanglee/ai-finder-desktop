import type { Dirent } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { type SystemHiddenReader, hiddenRules, readSystemHiddenNames } from '../files/hidden';

/** A file whose name a question is compared with. */
export interface Candidate {
  path: string;
  name: string;
  /** The file was attached, or is inside an attached folder. */
  attached: boolean;
}

/**
 * Folders whose Windows attributes one `cmd` process reads. The paths go into
 * that process's environment, which Windows limits to 32,767 characters, so
 * a batch stays well under it even with long paths.
 */
const HIDDEN_BATCH = 40;
/** Folders read at the same time. */
const READ_CONCURRENCY = 16;

async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  map: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await map(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * The files a question compares names with (preload API, "답변 진행 개수" and
 * "파일명 검색의 숨김 항목"): every file below the conversation's folder, at
 * any depth, and the attached files and every file below attached folders.
 * Each path appears once, and `.length` is the `candidateCount` of the `match`
 * stage. Folders are not included, and files of every format are.
 *
 * Hidden items follow the file list's rule (`hidden.ts`): a hidden item is left
 * out and a hidden folder is not entered. The folder and the attached items
 * themselves are searched even when they are hidden, such as the macOS trash
 * `~/.Trash`; only the hidden items inside them are left out.
 *
 * Symbolic links are not followed: a link to a folder counts as a folder (as
 * the file list shows it) and is not entered, and any other link counts as a
 * file. A subfolder that cannot be read is skipped. The conversation's folder
 * or an attached item that cannot be read rejects with the file system error.
 */
export async function collectCandidates(
  rootPath: string,
  attachedPaths: readonly string[],
  readSystemHidden: SystemHiddenReader = readSystemHiddenNames,
): Promise<Candidate[]> {
  const found = new Map<string, Candidate>();
  const add = (path: string, attached: boolean) => {
    const current = found.get(path);
    if (current) current.attached ||= attached;
    else found.set(path, { path, name: basename(path), attached });
  };

  const starts = [
    { path: rootPath, attached: false },
    ...attachedPaths.map((path) => ({ path, attached: true })),
  ];
  for (const start of starts) {
    const info = await stat(start.path);
    if (!info.isDirectory()) {
      add(start.path, start.attached);
      continue;
    }
    await walk(
      start.path,
      (path) => {
        add(path, start.attached);
      },
      readSystemHidden,
    );
  }
  return [...found.values()];
}

/** Calls `onFile` for every file below `folder`, one folder level at a time. */
async function walk(
  folder: string,
  onFile: (path: string) => void,
  readSystemHidden: SystemHiddenReader,
): Promise<void> {
  let level = [folder];
  while (level.length > 0) {
    // The starting folder must be readable. A subfolder that is not is skipped.
    const listings = await mapLimited(level, READ_CONCURRENCY, (path) =>
      path === folder
        ? readdir(path, { withFileTypes: true })
        : readdir(path, { withFileTypes: true }).catch((): Dirent[] => []),
    );
    const rules = (
      await mapLimited(chunk(level, HIDDEN_BATCH), READ_CONCURRENCY / 4, (batch) =>
        hiddenRules(batch, readSystemHidden),
      )
    ).flat();

    const next: string[] = [];
    const links: string[] = [];
    level.forEach((path, index) => {
      const isHidden = rules[index];
      for (const entry of listings[index] ?? []) {
        if (isHidden?.(entry.name) === true) continue;
        const child = join(path, entry.name);
        if (entry.isDirectory()) next.push(child);
        else if (entry.isSymbolicLink()) links.push(child);
        else onFile(child);
      }
    });
    // A link counts as a file unless it points to a folder. A broken link is a file.
    const linkTargets = await mapLimited(links, READ_CONCURRENCY, (path) =>
      stat(path).then(
        (info) => info.isDirectory(),
        () => false,
      ),
    );
    links.forEach((path, index) => {
      if (!linkTargets[index]) onFile(path);
    });
    level = next;
  }
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}
