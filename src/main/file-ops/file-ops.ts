import { createHash } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import {
  access,
  chmod,
  copyFile,
  cp,
  lstat,
  mkdir,
  open,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  symlink,
  utimes,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { FileEntry, TransferRequest } from '../../shared/files';
import type { Result } from '../../shared/result';
import { apiErrorCodeOf, errorCode, fail, failFromError, ok, withNote } from './errors';
import { type SystemHiddenReader, readSystemHiddenNames } from '../files/hidden';
import { entryAt, markHidden, readEntry } from '../files/file-entry';
import { copyName, nameProblem } from './names';

export interface FileMove {
  fromPath: string;
  toPath: string;
}

/**
 * What a file operation changed on disk. Main forwards these to the indexing
 * worker so the search scope follows renames, moves, and removals
 * (`requestScopeUpdate`, AIF-34). A move keeps the item's FileId on the same drive.
 */
export type FileChange =
  | { type: 'created'; paths: string[] }
  | { type: 'moved'; moves: FileMove[] }
  | { type: 'trashed'; paths: string[] };

/** What the service needs from Electron, so it can be tested without it. */
export interface FileOpsDeps {
  platform: NodeJS.Platform;
  /** Moves the item to the OS trash (`shell.trashItem`). It must never delete permanently. */
  trashItem(path: string): Promise<void>;
  /** Opens the item with its default app (`shell.openPath`). Resolves to an error message, or '' on success. */
  openPath(path: string): Promise<string>;
  /**
   * Reads the Windows hidden and system attributes for the results' `hidden`.
   * Defaults to the OS reader; tests replace it to count the reads.
   */
  readSystemHidden?: SystemHiddenReader;
}

interface Item {
  path: string;
  stat: BigIntStats;
}

/** Gives up looking for a free copy name after this many tries. */
const MAX_COPY_NAMES = 10_000;

const CP_OPTIONS = {
  recursive: true,
  errorOnExist: true,
  force: false,
  preserveTimestamps: true,
  verbatimSymlinks: true,
} as const;

/**
 * Copy, move, rename, new folder, trash, and open with the default app, done in
 * the main process. Every method resolves to a Result with the error codes of
 * the preload API contract and never throws for a file system error. Input
 * shape is validated by the IPC layer with `ipcInput`; this class checks what
 * needs the disk or the OS: absolute paths, OS name rules, and name conflicts.
 */
export class FileOps {
  private readonly listeners = new Set<(change: FileChange) => void>();
  private readonly readSystemHidden: SystemHiddenReader;

  constructor(private readonly deps: FileOpsDeps) {
    this.readSystemHidden = deps.readSystemHidden ?? readSystemHiddenNames;
  }

  /** Listens to changes made by the operations. Returns a function that stops listening. */
  onChange(listener: (change: FileChange) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Copies each source into the destination folder. A name already taken there
   * becomes `<name> 복사본 n`, as in the prototype, so copying into the same
   * folder works. A copy that fails halfway is removed.
   */
  async copy(request: TransferRequest): Promise<Result<FileEntry[]>> {
    const checked = await this.checkTransfer(request);
    if (!checked.ok) return checked;
    const { sources, destination } = checked.value;
    const entries: FileEntry[] = [];
    try {
      for (const source of sources) {
        let target: string;
        try {
          target = await this.copyWithFreeName(source, destination);
        } catch (error) {
          return failFromError(error, source.path);
        }
        entries.push(await entryAt(target, basename(target), false));
      }
    } finally {
      this.emit({ type: 'created', paths: entries.map((entry) => entry.path) });
    }
    await markHidden(entries, this.readSystemHidden);
    return ok(entries);
  }

  /**
   * Moves each source into the destination folder. Names are checked before
   * anything moves, so a conflict leaves every item in place and fails with
   * `already-exists`. An item already in the destination stays where it is.
   */
  async move(request: TransferRequest): Promise<Result<FileEntry[]>> {
    const checked = await this.checkTransfer(request);
    if (!checked.ok) return checked;
    const { sources, destination } = checked.value;

    const plan: { source: Item; target: string }[] = [];
    const claimed = new Set<string>();
    for (const source of sources) {
      if (await sameItem(dirname(source.path), destination)) {
        plan.push({ source, target: source.path });
        continue;
      }
      const target = join(destination, basename(source.path));
      const taken = await existsOrError(target);
      if (typeof taken !== 'boolean') return taken;
      if (taken || claimed.has(target)) return alreadyExists(target);
      claimed.add(target);
      plan.push({ source, target });
    }

    const entries: FileEntry[] = [];
    const moves: FileMove[] = [];
    try {
      for (const { source, target } of plan) {
        if (target !== source.path) {
          // Checked again right before the move: on a case-insensitive disk two
          // sources can share a name, and another app may have made the item since.
          const taken = await existsOrError(target);
          if (typeof taken !== 'boolean') return taken;
          if (taken) return alreadyExists(target);
          try {
            await this.moveItem(source, target);
          } catch (error) {
            // The copy is now the only whole version of the item, so the search scope learns of it.
            if (error instanceof PartialMoveError) this.emit({ type: 'created', paths: [target] });
            return failFromError(error, source.path);
          }
          moves.push({ fromPath: source.path, toPath: target });
        }
        entries.push(await entryAt(target, basename(target), false));
      }
    } finally {
      this.emit({ type: 'moved', moves });
    }
    await markHidden(entries, this.readSystemHidden);
    return ok(entries);
  }

  /** Renames the item in its folder. Changing only the letter case is allowed. */
  async rename(path: string, newName: string): Promise<Result<FileEntry>> {
    const source = absolute(path);
    if (!source.ok) return source;
    const problem = nameProblem(newName, this.deps.platform);
    if (problem) return fail('invalid-name', problem, source.value);
    const parent = dirname(source.value);
    if (parent === source.value)
      return fail('invalid-input', `${source.value} has no parent folder.`, source.value);
    const item = await statItem(source.value);
    if (!item.ok) return item;

    const target = join(parent, newName);
    if (target === source.value) return ok(await readEntry(target, this.readSystemHidden));
    try {
      const existing = await lstat(target, { bigint: true });
      // On a case-insensitive disk `Report.txt` finds `report.txt` itself.
      if (!isSameStat(existing, item.value.stat))
        return fail('already-exists', `${target} already exists.`, source.value);
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') return failFromError(error, source.value);
    }
    try {
      await rename(source.value, target);
    } catch (error) {
      return failFromError(error, source.value);
    }
    this.emit({ type: 'moved', moves: [{ fromPath: source.value, toPath: target }] });
    return ok(await readEntry(target, this.readSystemHidden));
  }

  async createFolder(parentPath: string, name: string): Promise<Result<FileEntry>> {
    const parent = absolute(parentPath);
    if (!parent.ok) return parent;
    const problem = nameProblem(name, this.deps.platform);
    if (problem) return fail('invalid-name', problem, parent.value);
    const folder = await statItem(parent.value);
    if (!folder.ok) return folder;
    if (!folder.value.stat.isDirectory())
      return fail('invalid-input', `${parent.value} is not a folder.`, parent.value);

    const target = join(parent.value, name);
    try {
      await mkdir(target);
    } catch (error) {
      return failFromError(error, parent.value);
    }
    this.emit({ type: 'created', paths: [target] });
    return ok(await readEntry(target, this.readSystemHidden));
  }

  /**
   * Moves the items to the OS trash. Nothing is deleted permanently: the only
   * way this method removes an item is `trashItem`. An item inside another
   * listed folder goes to the trash with that folder.
   */
  async trash(paths: string[]): Promise<Result<null>> {
    const resolved: string[] = [];
    for (const path of paths) {
      const item = absolute(path);
      if (!item.ok) return item;
      resolved.push(item.value);
    }
    const tops = resolved.filter(
      (path, index) =>
        resolved.indexOf(path) === index &&
        !resolved.some((other) => other !== path && isWithin(other, path)),
    );
    for (const path of tops) {
      const item = await statItem(path);
      if (!item.ok) return item;
    }

    const trashed: string[] = [];
    try {
      for (const path of tops) {
        try {
          await this.deps.trashItem(path);
        } catch (error) {
          return await trashFailure(error, path);
        }
        trashed.push(path);
      }
    } finally {
      this.emit({ type: 'trashed', paths: trashed });
    }
    return ok(null);
  }

  async openWithDefaultApp(path: string): Promise<Result<null>> {
    const target = absolute(path);
    if (!target.ok) return target;
    const item = await statItem(target.value);
    if (!item.ok) return item;
    const message = await this.deps.openPath(target.value);
    return message ? fail('internal', message, target.value) : ok(null);
  }

  private emit(change: FileChange): void {
    const empty = change.type === 'moved' ? !change.moves.length : !change.paths.length;
    if (empty) return;
    for (const listener of this.listeners) listener(change);
  }

  private async checkTransfer(
    request: TransferRequest,
  ): Promise<Result<{ sources: Item[]; destination: string }>> {
    const destination = absolute(request.destinationFolder);
    if (!destination.ok) return destination;
    const folder = await statItem(destination.value);
    if (!folder.ok) return folder;
    if (!folder.value.stat.isDirectory())
      return fail('not-found', `${destination.value} is not a folder.`, destination.value);
    const realDestination = await realOrSame(destination.value);

    const sources: Item[] = [];
    for (const path of request.sources) {
      const source = absolute(path);
      if (!source.ok) return source;
      const item = await statItem(source.value);
      if (!item.ok) return item;
      // The source's own name is kept, so a symbolic link is compared as the link.
      const realSource = join(await realOrSame(dirname(source.value)), basename(source.value));
      if (isWithin(realSource, realDestination))
        return fail('invalid-input', `Cannot put ${source.value} inside itself.`, source.value);
      sources.push(item.value);
    }
    return ok({ sources, destination: destination.value });
  }

  /** Copies `source` into `folder` under the first free name: the name, then `<name> 복사본 n`. */
  private async copyWithFreeName(source: Item, folder: string): Promise<string> {
    const name = basename(source.path);
    const isFolder = source.stat.isDirectory();
    for (let n = 0; n < MAX_COPY_NAMES; n++) {
      const target = join(folder, n === 0 ? name : copyName(name, isFolder, n));
      try {
        await createCopy(source, target);
        return target;
      } catch (error) {
        if (errorCode(error) !== 'EEXIST') throw error;
      }
    }
    throw Object.assign(new Error(`No free copy name for ${name} in ${folder}.`), {
      code: 'EEXIST',
    });
  }

  /**
   * Moves with one OS rename, which keeps the FileId. Across drives the OS
   * cannot rename, so the state of every item of the original is recorded, the
   * item is copied, and the original is removed only after the copy is
   * complete, and only the parts that are still as recorded and match the
   * copy. Once removing the original has started, the copy is never removed: a
   * failure, or a part another app changed meanwhile, leaves the whole item in
   * the copy and the rest in the original, and fails with a `PartialMoveError`.
   */
  private async moveItem(source: Item, target: string): Promise<void> {
    try {
      await rename(source.path, target);
      return;
    } catch (error) {
      if (errorCode(error) !== 'EXDEV') throw error;
    }
    // The original is removed from this folder at the end. Checking first
    // fails before any copying when that is sure to fail.
    await access(dirname(source.path), constants.W_OK);
    const recorded = await recordOriginal(source.path);
    await createCopy(source, target);
    try {
      await removeCopiedOriginal(source.path, target, recorded);
    } catch (error) {
      throw new PartialMoveError(error, source.path, target);
    }
  }
}

/**
 * A move across drives that copied the whole item but did not remove all of
 * the original. The copy is kept, so every file is in the copy, and what was
 * not removed is also still in the original. The code is the cause of the
 * failed removal when that is a denied access or an unreachable drive.
 * Anything else becomes `internal`: the source is there and no name is taken,
 * so `not-found` or `already-exists` would point the user the wrong way.
 */
class PartialMoveError extends Error {
  readonly code: string | undefined;

  constructor(cause: unknown, source: string, target: string) {
    const noted = withNote(
      cause,
      `The complete copy at ${target} was kept, and what was not removed is still at ${source}, so both are on disk.`,
    );
    super(noted.message);
    const code = apiErrorCodeOf(cause);
    this.code = code === 'not-found' || code === 'already-exists' ? undefined : errorCode(cause);
  }
}

/**
 * Items of the original that differ from the copy, because another app changed
 * or added them during the move. They are kept in the original. It has no
 * code, so the move fails with `internal`.
 */
class OriginalChangedError extends Error {
  constructor(paths: string[]) {
    const shown = paths.slice(0, 3).join(', ');
    const more = paths.length > 3 ? ` and ${String(paths.length - 3)} more` : '';
    super(`${shown}${more} changed during the move and stayed in the original.`);
  }
}

/**
 * Copies `source` to `target`, which must not exist. The target is created
 * exclusively first, so an item that appears there in the meantime fails with
 * `EEXIST` and is never overwritten or removed. A copy that fails after that,
 * even halfway through one file, is removed, so no half copy is left. The
 * error is always the copy's own, also when removing the half copy fails.
 */
async function createCopy(source: Item, target: string): Promise<void> {
  const { stat } = source;
  if (stat.isDirectory()) await mkdir(target);
  else if (stat.isSymbolicLink()) await symlink(await readlink(source.path), target);
  else await (await open(target, 'wx')).close();
  try {
    if (stat.isDirectory()) {
      // `cp` refuses a destination folder that exists, so the children are
      // copied into the folder made above one by one, in name order.
      for (const child of (await readdir(source.path)).sort())
        await cp(join(source.path, child), join(target, child), CP_OPTIONS);
    } else if (!stat.isSymbolicLink()) {
      // Fills the empty file made above, which is ours to overwrite.
      await copyFile(source.path, target);
    }
    // A copy keeps the original's modification time, as Finder does.
    if (!stat.isSymbolicLink()) await utimes(target, stat.atime, stat.mtime);
  } catch (error) {
    try {
      await removeOwnCopy(target);
    } catch (cleanup) {
      throw withNote(
        error,
        `The half copy at ${target} could not be removed: ${cleanup instanceof Error ? cleanup.message : String(cleanup)}`,
      );
    }
    throw error;
  }
}

/**
 * Removes a half copy this service made. A copy keeps the modes of the
 * original, so a read-only folder in it would stop the removal; write access
 * is given back first, only inside the copy and never through a symbolic link.
 */
async function removeOwnCopy(target: string): Promise<void> {
  try {
    await allowRemoving(target);
  } catch {
    // `rm` below reports what is left.
  }
  await rm(target, { recursive: true, force: true });
}

async function allowRemoving(path: string): Promise<void> {
  const stat = await lstat(path);
  if (stat.isSymbolicLink()) return;
  if (!stat.isDirectory()) {
    // Clears the read-only attribute on Windows. Unix removes a file by its folder's mode.
    await chmod(path, (stat.mode & 0o7777) | 0o200);
    return;
  }
  await chmod(path, (stat.mode & 0o7777) | 0o700);
  for (const child of await readdir(path)) await allowRemoving(join(path, child));
}

/**
 * The coarsest step in which a disk keeps times: FAT keeps modification times
 * in 2-second steps and may round up or down. A copy takes the original's
 * modification time, but on such a disk it can be up to this far off, so a
 * file and its copy count as the same within it. For the same reason, an edit
 * to an original on such a disk can keep the time it already had when it lands
 * within this long of it.
 */
const TIME_STEP_NS = 2000n * 1_000_000n;

const MS_NS = 1_000_000n;

/** The state of each item of an original, recorded right before it is copied. */
interface RecordedOriginal {
  /** When recording started, as nanoseconds since the epoch. */
  startedNs: bigint;
  items: Map<string, BigIntStats>;
}

/**
 * Records `lstat` of the original and of everything in it, without following
 * links. An item that disappears while it is recorded is left out, so it is
 * never removed later; the copy will not have it either.
 */
async function recordOriginal(path: string): Promise<RecordedOriginal> {
  const recorded: RecordedOriginal = { startedNs: BigInt(Date.now()) * MS_NS, items: new Map() };
  const record = async (item: string, top: boolean): Promise<void> => {
    let stat: BigIntStats;
    try {
      stat = await lstat(item, { bigint: true });
    } catch (error) {
      if (!top && errorCode(error) === 'ENOENT') return;
      throw error;
    }
    recorded.items.set(item, stat);
    if (stat.isDirectory())
      for (const child of await readdir(item)) await record(join(item, child), false);
  };
  await record(path, true);
  return recorded;
}

/**
 * Removes the original of a finished cross-drive copy, going by what the copy
 * holds. An item is removed only while it is unchanged since it was recorded
 * and still matches its copy: a file of the same size, modification time, and
 * content, a link to the same target, or a real folder, never a link to one,
 * which is walked and removed once empty. An item that differs, or a folder
 * that gained an item, is kept and the walk goes on, so the original ends up
 * holding only what changed. Then it fails with `OriginalChangedError`. Any
 * other error stops the walk at once.
 */
async function removeCopiedOriginal(
  original: string,
  copy: string,
  recorded: RecordedOriginal,
): Promise<void> {
  const changed: string[] = [];
  await removeIfCopied(original, copy, recorded, changed);
  if (changed.length) throw new OriginalChangedError(changed);
}

/** Removes `original` if it is unchanged and matches `copy`, and tells whether it is gone. Adds kept items to `changed`. */
async function removeIfCopied(
  original: string,
  copy: string,
  recorded: RecordedOriginal,
  changed: string[],
): Promise<boolean> {
  const copied = await lstat(copy, { bigint: true });
  let current: BigIntStats;
  try {
    current = await lstat(original, { bigint: true });
  } catch (error) {
    // Already gone, for example removed by another app.
    if (errorCode(error) === 'ENOENT') return true;
    throw error;
  }
  if (
    !unchangedSince(recorded.items.get(original), current, recorded.startedNs) ||
    !(await matchesCopy(original, current, copy, copied)) ||
    (copied.isFile() && !(await sameContentAsCopy(original, copy, recorded)))
  ) {
    changed.push(original);
    return false;
  }
  if (!copied.isDirectory()) {
    // `rm` clears a read-only file's attribute on Windows and removes a symbolic link itself.
    await unlessMissing(rm(original));
    return true;
  }
  let emptied = true;
  for (const child of (await readdir(copy)).sort())
    if (!(await removeIfCopied(join(original, child), join(copy, child), recorded, changed)))
      emptied = false;
  if (!emptied) return false;
  try {
    await rmdir(original);
  } catch (error) {
    const code = errorCode(error);
    if (code === 'ENOENT') return true;
    if (code !== 'ENOTEMPTY' && code !== 'EEXIST') throw error;
    // An item was added to the original during the move.
    changed.push(original);
    return false;
  }
  return true;
}

/**
 * Whether an item of the original is still as it was recorded before copying.
 * It must be the same item (device and inode or file ID), of the same kind,
 * and, unless it is a folder, of the same size, modification time, and change
 * time. A write changes the change time (`ctime`: the inode change time on
 * macOS, NTFS `ChangeTime` on Windows), and no app can set it back, so an edit
 * to the same size that also put the modification time back is caught when
 * it lands in a later time step. Times only move in steps, though (about 0.3
 * to 2 ms on NTFS in CI, AIF-73), so a second write within the step of the
 * recording keeps both times; `sameContentAsCopy` catches that edit for files.
 * Comparing the item with itself on its own disk needs no clock and no
 * tolerance. A folder's own times change as its items are removed, so a folder
 * is judged by its items.
 *
 * A disk that keeps times in whole seconds or coarser (FAT, exFAT, HFS+) can
 * give an edit the time the item already had, and FAT has no change time at
 * all. Such times are whole milliseconds; for those, an item whose time is
 * within one time step before the recording or later counts as changed. A file
 * saved just before the move on such a disk then stays in the original as
 * well: a copy too many, but no edit lost.
 */
function unchangedSince(
  before: BigIntStats | undefined,
  now: BigIntStats,
  startedNs: bigint,
): boolean {
  // Not recorded: it appeared during the move.
  if (!before) return false;
  if (before.dev !== now.dev || before.ino !== now.ino || kindOf(before) !== kindOf(now))
    return false;
  if (now.isDirectory()) return true;
  if (before.size !== now.size || before.mtimeNs !== now.mtimeNs || before.ctimeNs !== now.ctimeNs)
    return false;
  const coarse = now.mtimeNs % MS_NS === 0n && now.ctimeNs % MS_NS === 0n;
  const latest = now.mtimeNs > now.ctimeNs ? now.mtimeNs : now.ctimeNs;
  return !coarse || latest < startedNs - TIME_STEP_NS;
}

/**
 * Whether the original item is still what was copied. `lstat` never follows a
 * link, so a folder that became a link (to a place outside the move) differs
 * from its copy and is never walked into.
 */
async function matchesCopy(
  original: string,
  current: BigIntStats,
  copy: string,
  copied: BigIntStats,
): Promise<boolean> {
  if (kindOf(current) !== kindOf(copied)) return false;
  if (copied.isDirectory()) return true;
  if (copied.isSymbolicLink()) return (await readlink(original)) === (await readlink(copy));
  const apart = current.mtimeNs - copied.mtimeNs;
  return current.size === copied.size && (apart < 0n ? -apart : apart) <= TIME_STEP_NS;
}

/**
 * Whether the original file still holds what was copied, checked right before
 * it is removed and after its `lstat` matched the record. Times alone miss an
 * edit of the same size made within the time step of the recording, and FAT
 * has no change time at all (AIF-73, AIF-54), so the original is read again
 * and its SHA-256 compared with the copy's. Reading takes a while for a large
 * file, and an edit to a part already read would be missed, so `lstat` is
 * compared with the record once more after reading.
 *
 * The copy is made by the OS (`copyFile`), not by a stream that could hash
 * what it reads, because `CopyFileW` on Windows also carries the file
 * attributes (hidden, read-only) and alternate data streams such as the
 * downloaded-from-the-internet mark. So the copy is read here as well, at the
 * same time as the original, as they are on different drives.
 */
async function sameContentAsCopy(
  original: string,
  copy: string,
  recorded: RecordedOriginal,
): Promise<boolean> {
  const [now, copied] = await Promise.all([hashFile(original), hashFile(copy)]);
  if (now !== copied) return false;
  const after = await lstat(original, { bigint: true });
  return unchangedSince(recorded.items.get(original), after, recorded.startedNs);
}

const HASH_CHUNK_BYTES = 4 * 1024 * 1024;

/** The SHA-256 of the file's bytes, read from start to end. */
async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, HASH_CHUNK_BYTES, null);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
  return hash.digest('hex');
}

function kindOf(stat: BigIntStats): 'folder' | 'link' | 'file' | 'other' {
  if (stat.isDirectory()) return 'folder';
  if (stat.isSymbolicLink()) return 'link';
  return stat.isFile() ? 'file' : 'other';
}

/** Ignores an item already gone, for example removed by another app. */
async function unlessMissing(removal: Promise<void>): Promise<void> {
  try {
    await removal;
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
}

/** The path resolved to its absolute form, or `invalid-input` for a relative path. */
function absolute(path: string): Result<string> {
  if (!isAbsolute(path)) return fail('invalid-input', `${path} is not an absolute path.`, path);
  return ok(resolve(path));
}

async function statItem(path: string): Promise<Result<Item>> {
  try {
    return ok({ path, stat: await lstat(path, { bigint: true }) });
  } catch (error) {
    return failFromError(error, path);
  }
}

/** Whether something is at `path`, or the error when that cannot be told. */
async function existsOrError(path: string): Promise<boolean | Result<never>> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    return errorCode(error) === 'ENOENT' ? false : failFromError(error, path);
  }
}

function alreadyExists(path: string): Result<never> {
  return fail('already-exists', `${path} already exists.`, path);
}

function isSameStat(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

async function sameItem(a: string, b: string): Promise<boolean> {
  try {
    const [first, second] = await Promise.all([
      lstat(a, { bigint: true }),
      lstat(b, { bigint: true }),
    ]);
    return isSameStat(first, second);
  } catch {
    return false;
  }
}

async function realOrSame(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return path;
  }
}

/** Whether `child` is `parent` itself or somewhere below it. */
function isWithin(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * `shell.trashItem` rejects with a message and no error code, so the cause is
 * worked out from the disk: the item is gone, or its folder cannot be changed.
 */
async function trashFailure(error: unknown, path: string): Promise<Result<never>> {
  if (errorCode(error) !== undefined) return failFromError(error, path);
  try {
    await lstat(path);
    await access(dirname(path), constants.W_OK);
  } catch (cause) {
    return failFromError(cause, path);
  }
  return fail('internal', error instanceof Error ? error.message : String(error), path);
}
