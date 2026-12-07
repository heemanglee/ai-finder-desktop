import { basename } from 'node:path';
import type { SkipReason } from '../../shared/search-scope';
import { documentKind, type DocumentKind } from './extract';
import { skipReasonOf, type FileSystem } from './file-system';

/** A TXT, Markdown, or PDF file found in the search scope. */
export interface FoundDocument {
  key: string;
  path: string;
  kind: DocumentKind;
  size: number;
  modifiedMs: number;
}

/** A folder or file the scan could not read. Index entries under it are kept. */
export interface Unreachable {
  path: string;
  /** Known when the item itself could be checked but not its contents. */
  key?: string;
  reason: SkipReason;
}

export interface WalkResult {
  documents: FoundDocument[];
  /** Files in scope that are not TXT, Markdown, or PDF. */
  other: number;
  unreachable: Unreachable[];
}

interface WalkOptions {
  fs: FileSystem;
  /** Joins a folder path and a name with the platform separator. */
  join: (folder: string, name: string) => string;
  /** Whether a path is in the search scope for this job. */
  inScope: (path: string) => boolean;
  /** Whether the user included a path directly. Such a hidden item is walked, not skipped. */
  included: (path: string) => boolean;
  signal: AbortSignal;
}

/** Trash folders on macOS (`.Trash`, `.Trashes`) and Windows. */
const TRASH = new Set(['.trash', '.trashes', '$recycle.bin', 'recycler']);

/**
 * Whether the scan skips an item with this name inside an included folder:
 * hidden items (names starting with a dot) and trash folders.
 */
export function isSkippedName(name: string): boolean {
  return name.startsWith('.') || TRASH.has(name.toLowerCase());
}

/** Whether a path is a trash folder or inside one. Items there cannot join the search scope. */
export function isInTrash(path: string): boolean {
  return path.split(/[/\\]/).some((part) => TRASH.has(part.toLowerCase()));
}

/**
 * Walks the given roots recursively without following symbolic links. Hidden
 * items (names starting with a dot), trash folders, and paths outside the scope
 * are skipped. A root itself, or a hidden item the user included directly, is
 * walked even though it is hidden.
 */
export async function walk(roots: string[], options: WalkOptions): Promise<WalkResult> {
  const result: WalkResult = { documents: [], other: 0, unreachable: [] };
  const seen = new Set<string>();
  const stack = [...roots].reverse().map((path) => ({ path, isRoot: true }));
  let visited = 0;

  while (stack.length > 0) {
    const next = stack.pop();
    if (!next) break;
    options.signal.throwIfAborted();
    // Let messages such as a cancel request through on large folders.
    if (++visited % 200 === 0) await yieldToEventLoop();

    const { path, isRoot } = next;
    let stat;
    try {
      stat = await options.fs.lstat(path);
    } catch (error) {
      const reason = skipReasonOf(error);
      // A child that vanished between listing and checking is simply gone.
      if (!isRoot && (error as { code?: unknown }).code === 'ENOENT') continue;
      result.unreachable.push({ path, reason });
      continue;
    }
    if (stat.isSymbolicLink || seen.has(stat.key)) continue;
    seen.add(stat.key);

    if (stat.isFile) {
      const kind = documentKind(basename(path));
      if (kind)
        result.documents.push({
          key: stat.key,
          path,
          kind,
          size: stat.size,
          modifiedMs: stat.modifiedMs,
        });
      else result.other += 1;
      continue;
    }
    if (!stat.isDirectory) continue;

    let names: string[];
    try {
      names = await options.fs.readdir(path);
    } catch (error) {
      result.unreachable.push({ path, key: stat.key, reason: skipReasonOf(error) });
      continue;
    }
    const children = names
      .filter((name) => !TRASH.has(name.toLowerCase()))
      .map((name) => ({ name, child: options.join(path, name) }))
      .filter(({ name, child }) => !name.startsWith('.') || options.included(child))
      .map(({ child }) => child)
      .filter((child) => options.inScope(child))
      .sort()
      .reverse();
    for (const child of children) stack.push({ path: child, isRoot: false });
  }
  return result;
}

export function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
