import { constants, type BigIntStats } from 'node:fs';
import {
  access,
  copyFile,
  cp,
  lstat,
  mkdir,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  utimes,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { FileEntry, TransferRequest } from '../../shared/files';
import type { Result } from '../../shared/result';
import { errorCode, fail, failFromError, ok } from './errors';
import { readEntry } from './file-entry';
import { copyName, nameProblem } from './names';

export interface FileMove {
  fromPath: string;
  toPath: string;
}

/**
 * What a file operation changed on disk. Main forwards these to the indexing
 * worker so the search scope follows renames, moves, and removals (connected
 * in M3). A move keeps the item's FileId on the same drive.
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

  constructor(private readonly deps: FileOpsDeps) {}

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
        entries.push(await readEntry(target));
      }
    } finally {
      this.emit({ type: 'created', paths: entries.map((entry) => entry.path) });
    }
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
            return failFromError(error, source.path);
          }
          moves.push({ fromPath: source.path, toPath: target });
        }
        entries.push(await readEntry(target));
      }
    } finally {
      this.emit({ type: 'moved', moves });
    }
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
    if (target === source.value) return ok(await readEntry(target));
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
    return ok(await readEntry(target));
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
    return ok(await readEntry(target));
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
   * cannot rename, so the item is copied and the original removed only after
   * the copy is complete.
   */
  private async moveItem(source: Item, target: string): Promise<void> {
    try {
      await rename(source.path, target);
      return;
    } catch (error) {
      if (errorCode(error) !== 'EXDEV') throw error;
    }
    await createCopy(source, target);
    try {
      await rm(source.path, { recursive: true });
    } catch (error) {
      // Keep one copy rather than two: the original could not be removed.
      await rm(target, { recursive: true, force: true });
      throw error;
    }
  }
}

/**
 * Copies `source` to `target`, which must not exist. The target is created
 * exclusively first, so an item that appears there in the meantime fails with
 * `EEXIST` and is never overwritten or removed. A copy that fails after that is
 * removed, so no half copy is left.
 */
async function createCopy(source: Item, target: string): Promise<void> {
  const { stat } = source;
  if (stat.isDirectory()) await mkdir(target);
  else if (stat.isSymbolicLink()) await symlink(await readlink(source.path), target);
  else await copyFile(source.path, target, constants.COPYFILE_EXCL);
  try {
    if (stat.isDirectory()) {
      // `cp` refuses a destination folder that exists, so the children are
      // copied into the folder made above one by one.
      for (const child of await readdir(source.path))
        await cp(join(source.path, child), join(target, child), CP_OPTIONS);
    }
    // A copy keeps the original's modification time, as Finder does.
    if (!stat.isSymbolicLink()) await utimes(target, stat.atime, stat.mtime);
  } catch (error) {
    await rm(target, { recursive: true, force: true });
    throw error;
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
