import { type BigIntStats, type FSWatcher, watch as fsWatch } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename, isAbsolute, resolve } from 'node:path';
import type { FolderChange } from '../../shared/files';
import type { Result } from '../../shared/result';
import { errorCodeOf, fail } from './errors';
import { isHiddenName } from './hidden';

/** Changes within this time after the first one go out as one event. */
const BATCH_MS = 300;

/**
 * How often the watched folder is checked for still being there. Windows sends
 * no change when the watched folder itself is moved, so this check is what
 * notices it there. On macOS and Linux the move or delete also arrives as a
 * change, and the check only backs it up.
 */
const CHECK_INTERVAL_MS = 1000;

/** The parts of `fs.watch` used here, so the tests can drive changes by hand. */
export type WatchFolderFn = (
  path: string,
  onChange: (name: string | null) => void,
  onError: (error: unknown) => void,
) => { close(): void };

export interface FolderWatcherOptions {
  batchMs?: number;
  checkIntervalMs?: number;
  watch?: WatchFolderFn;
}

/**
 * `fs.watch` without `recursive`: the items right inside the folder, not the
 * contents of its subfolders. macOS reports through FSEvents and Windows
 * through `ReadDirectoryChangesW`; both give the changed item's name. When
 * the OS does not give a name, `name` is null.
 */
export const watchWithFs: WatchFolderFn = (path, onChange, onError) => {
  const watcher: FSWatcher = fsWatch(path, { persistent: false }, (_type, name) => {
    onChange(name);
  });
  watcher.on('error', onError);
  return watcher;
};

/**
 * The same folder, not just one at the same path: device, file number, and
 * creation time. Linux reuses a deleted folder's file number at once, so a
 * folder made again at the same path differs only in its creation time.
 */
function identityFrom(info: BigIntStats): string {
  return [info.dev, info.ino, info.birthtimeNs].map(String).join(':');
}

async function identityOf(path: string): Promise<string | undefined> {
  try {
    const info = await stat(path, { bigint: true });
    return info.isDirectory() ? identityFrom(info) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The failure of starting a watch. The contract names only `not-found`,
 * `access-denied`, and `internal` for `watchFolder`, so every other cause,
 * such as a network drive that cannot be watched, is `internal`.
 */
function watchFailure(error: unknown, path: string): Result<never> {
  const message = error instanceof Error ? error.message : String(error);
  const code = errorCodeOf(error);
  if (code === 'ENOENT' || code === 'ENOTDIR') return fail('not-found', message, path);
  if (code === 'EACCES' || code === 'EPERM') return fail('access-denied', message, path);
  return fail('internal', message, path);
}

/** Whether a change to this item name should be reported. */
function counts(name: string | null, folderName: string): boolean {
  // An OS that does not name the item may mean anything, so it is reported.
  if (name === null) return true;
  // macOS and Linux name the watched folder itself when it is deleted or moved,
  // which must be reported even for a hidden folder such as `~/.Trash`.
  if (name === folderName) return true;
  // The first part, in case an OS ever names an item inside a subfolder.
  const [item = name] = name.split(/[/\\]/);
  return !isHiddenName(item);
}

interface Watch {
  path: string;
  identity: string;
  handle: { close(): void };
  batch: NodeJS.Timeout | null;
  check: NodeJS.Timeout;
}

/**
 * Watches the folder open in one window and reports changes right inside it
 * (`files.watchFolder`, `files.onFolderChanged`). One watcher serves one
 * window and watches one folder at a time.
 *
 * 1. `watch(path)` ends the previous watch and starts one on `path`. The same
 *    path again keeps the running watch.
 * 2. A change to an item whose name does not start with a dot starts a
 *    300 ms batch. Further changes join it, and at its end one
 *    `FolderChange` goes out. The batch starts at the first change rather
 *    than restarting with each, so a long copy still updates the list.
 * 3. When the folder itself is gone (deleted, moved, or replaced by another
 *    folder at the same path), one `FolderChange` goes out and the watch ends.
 *    The renderer's next `listFolder` then fails with `not-found`.
 *
 * Changes are not filtered by Windows attributes: a change to `desktop.ini`
 * is reported, and the reloaded list leaves it out.
 */
export class FolderWatcher {
  private current: Watch | null = null;
  /** Bumped whenever the watch is replaced, so an older `watch` call still starting gives up. */
  private generation = 0;
  private readonly batchMs: number;
  private readonly checkIntervalMs: number;
  private readonly watchFolder: WatchFolderFn;

  constructor(
    private readonly notify: (change: FolderChange) => void,
    options: FolderWatcherOptions = {},
  ) {
    this.batchMs = options.batchMs ?? BATCH_MS;
    this.checkIntervalMs = options.checkIntervalMs ?? CHECK_INTERVAL_MS;
    this.watchFolder = options.watch ?? watchWithFs;
  }

  /** The folder being watched, or null. */
  get watchedPath(): string | null {
    return this.current?.path ?? null;
  }

  async watch(requested: string): Promise<Result<null>> {
    if (!isAbsolute(requested)) {
      return fail('invalid-input', `${requested} is not an absolute path.`, requested);
    }
    // The same form `listFolder` reports as `folder.path`, which the renderer compares with.
    const path = resolve(requested);
    if (this.current?.path === path) return { ok: true, value: null };

    this.stop();
    const generation = this.generation;
    let identity: string;
    try {
      const info = await stat(path, { bigint: true });
      if (!info.isDirectory()) return fail('invalid-input', `${path} is not a folder.`, path);
      identity = identityFrom(info);
    } catch (error) {
      return watchFailure(error, path);
    }
    if (generation !== this.generation) {
      return fail('cancelled', `Watching ${path} was replaced by a newer request.`, path);
    }

    const folderName = basename(path);
    let watch: Watch | null = null;
    try {
      const handle = this.watchFolder(
        path,
        (name) => {
          if (watch && counts(name, folderName)) this.changed(watch);
        },
        () => {
          if (watch) void this.failed(watch);
        },
      );
      watch = {
        path,
        identity,
        handle,
        batch: null,
        check: setInterval(() => {
          if (watch) void this.checkFolder(watch);
        }, this.checkIntervalMs),
      };
    } catch (error) {
      return watchFailure(error, path);
    }
    this.current = watch;
    return { ok: true, value: null };
  }

  /** Ends the watch, if any. Nothing more is reported for it. */
  stop(): void {
    this.generation += 1;
    const watch = this.current;
    if (!watch) return;
    this.current = null;
    if (watch.batch) clearTimeout(watch.batch);
    clearInterval(watch.check);
    watch.handle.close();
  }

  private changed(watch: Watch): void {
    if (watch !== this.current || watch.batch) return;
    watch.batch = setTimeout(() => {
      watch.batch = null;
      void this.flush(watch);
    }, this.batchMs);
  }

  /** Sends the batch, and ends the watch if the folder is gone. */
  private async flush(watch: Watch): Promise<void> {
    const gone = (await identityOf(watch.path)) !== watch.identity;
    if (watch !== this.current) return;
    if (gone) this.stop();
    this.notify({ path: watch.path });
  }

  /** The periodic check: reports and ends the watch only when the folder is gone. */
  private async checkFolder(watch: Watch): Promise<void> {
    if ((await identityOf(watch.path)) === watch.identity || watch !== this.current) return;
    this.stop();
    this.notify({ path: watch.path });
  }

  /**
   * The OS stopped the watch, as Windows does when the watched folder is
   * deleted. If the folder is gone, that is reported like any other loss.
   * If it is still there, the watch just ends without an event, so a watch
   * that keeps failing cannot make the renderer reload in a loop.
   */
  private async failed(watch: Watch): Promise<void> {
    if (watch !== this.current) return;
    const gone = (await identityOf(watch.path)) !== watch.identity;
    if (watch !== this.current) return;
    this.stop();
    if (gone) this.notify({ path: watch.path });
  }
}
