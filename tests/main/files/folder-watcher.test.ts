import { appendFile, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FolderWatcher,
  watchWithFs,
  type WatchFolderFn,
} from '../../../src/main/files/folder-watcher';
import type { FolderChange } from '../../../src/shared/files';
import { removeFolder, tempFolder } from './helpers';
import { REAL_FILES_TIMEOUT_MS } from '../../real-files-timeout';

vi.setConfig({ testTimeout: REAL_FILES_TIMEOUT_MS, hookTimeout: REAL_FILES_TIMEOUT_MS });

/** Waits for a real file system call (stat) to finish while timers are fake. */
async function until(done: () => boolean, ms = 3000): Promise<void> {
  const end = performance.now() + ms;
  while (!done()) {
    if (performance.now() > end) throw new Error('Timed out waiting for the watcher.');
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/**
 * Lets pending file system calls finish, to show that nothing more arrives.
 * Timers are fake here, so it waits 100 ms of real time with `setImmediate`.
 */
async function settle(): Promise<void> {
  const end = performance.now() + 100;
  while (performance.now() < end) await new Promise((resolve) => setImmediate(resolve));
}

/** A `watch` function the test drives by hand, one record per started watch. */
function fakeWatch() {
  const started: {
    path: string;
    change: (name: string | null) => void;
    error: (error: unknown) => void;
    closed: boolean;
  }[] = [];
  const watch: WatchFolderFn = (path, change, error) => {
    const record = { path, change, error, closed: false };
    started.push(record);
    return {
      close() {
        record.closed = true;
      },
    };
  };
  return { watch, started };
}

describe('FolderWatcher with changes driven by hand', () => {
  let root: string;
  let events: FolderChange[];
  let fake: ReturnType<typeof fakeWatch>;
  let watcher: FolderWatcher;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    root = await tempFolder();
    await mkdir(join(root, 'a'));
    await mkdir(join(root, 'b'));
    events = [];
    fake = fakeWatch();
    watcher = new FolderWatcher((change) => events.push(change), {
      watch: fake.watch,
      checkIntervalMs: 1000,
    });
  });

  afterEach(async () => {
    watcher.stop();
    vi.useRealTimers();
    await removeFolder(root);
  });

  const a = () => join(root, 'a');
  const b = () => join(root, 'b');
  const changeIn = (index: number, name: string | null) => {
    fake.started[index]?.change(name);
  };

  it('merges the changes of 300 ms into one event, counted from the first change', async () => {
    await expect(watcher.watch(a())).resolves.toEqual({ ok: true, value: null });

    changeIn(0, 'one.txt');
    vi.advanceTimersByTime(150);
    changeIn(0, 'two.txt');
    vi.advanceTimersByTime(149);
    changeIn(0, 'one.txt');
    await settle();
    expect(events).toEqual([]);

    // A batch does not restart with each change, so a long copy still updates the list.
    vi.advanceTimersByTime(1);
    await until(() => events.length === 1);
    expect(events).toEqual([{ path: a() }]);

    // The next change starts a new batch.
    changeIn(0, 'three.txt');
    vi.advanceTimersByTime(300);
    await until(() => events.length === 2);
    await settle();
    expect(events).toEqual([{ path: a() }, { path: a() }]);
  });

  it('ignores changes to items whose names start with a dot', async () => {
    await watcher.watch(a());

    changeIn(0, '.DS_Store');
    changeIn(0, '.git');
    vi.advanceTimersByTime(1000);
    await settle();

    expect(events).toEqual([]);
  });

  it('reports a change whose item the OS does not name', async () => {
    await watcher.watch(a());

    changeIn(0, null);
    vi.advanceTimersByTime(300);

    await until(() => events.length === 1);
  });

  it('reports a change named after a hidden watched folder, which may be the folder itself', async () => {
    const hidden = join(root, '.Trash');
    await mkdir(hidden);
    await watcher.watch(hidden);

    changeIn(0, '.Trash');
    vi.advanceTimersByTime(300);

    await until(() => events.length === 1);
    expect(events).toEqual([{ path: hidden }]);
  });

  it('keeps the running watch when the same path comes again', async () => {
    await watcher.watch(a());
    await watcher.watch(a());
    await watcher.watch(`${a()}/`);

    expect(fake.started).toHaveLength(1);
    expect(fake.started[0]?.closed).toBe(false);
  });

  it('ends the previous watch when another folder comes, and reports only the new one', async () => {
    await watcher.watch(a());
    changeIn(0, 'pending.txt');
    await watcher.watch(b());

    expect(fake.started.map((record) => [record.path, record.closed])).toEqual([
      [a(), true],
      [b(), false],
    ]);
    // A batch of the old folder, and a late change from its watch, both stay silent.
    changeIn(0, 'late.txt');
    vi.advanceTimersByTime(1000);
    await settle();
    expect(events).toEqual([]);

    changeIn(1, 'new.txt');
    vi.advanceTimersByTime(300);
    await until(() => events.length === 1);
    expect(events).toEqual([{ path: b() }]);
  });

  it('sends one event and stops when the watched folder is gone at the end of a batch', async () => {
    await watcher.watch(a());

    await rm(a(), { recursive: true });
    changeIn(0, 'a');
    vi.advanceTimersByTime(300);
    await until(() => events.length === 1);

    expect(watcher.watchedPath).toBeNull();
    expect(fake.started[0]?.closed).toBe(true);
    changeIn(0, 'a');
    vi.advanceTimersByTime(5000);
    await settle();
    expect(events).toEqual([{ path: a() }]);
  });

  it('notices a moved folder without any change event, as on Windows', async () => {
    await watcher.watch(a());

    await rename(a(), join(root, 'moved'));
    vi.advanceTimersByTime(1000);
    await until(() => events.length === 1);

    expect(watcher.watchedPath).toBeNull();
    vi.advanceTimersByTime(5000);
    await settle();
    expect(events).toEqual([{ path: a() }]);
  });

  it('treats another folder created at the same path as the watched folder gone', async () => {
    await watcher.watch(a());

    await rm(a(), { recursive: true });
    await mkdir(a());
    vi.advanceTimersByTime(1000);
    await until(() => events.length === 1);

    expect(watcher.watchedPath).toBeNull();
  });

  it('reports a failed OS watch only when the folder is gone, and stops either way', async () => {
    await watcher.watch(a());
    fake.started[0]?.error(new Error('EPERM'));
    await until(() => watcher.watchedPath === null);
    await settle();
    expect(events).toEqual([]);

    await watcher.watch(b());
    await rm(b(), { recursive: true });
    fake.started[1]?.error(new Error('EPERM'));
    await until(() => events.length === 1);
    expect(events).toEqual([{ path: b() }]);
  });

  it('fails with not-found or invalid-input, after ending the previous watch', async () => {
    await writeFile(join(root, 'file.txt'), '');
    await watcher.watch(a());

    await expect(watcher.watch(join(root, 'missing'))).resolves.toMatchObject({
      ok: false,
      error: { code: 'not-found', path: join(root, 'missing') },
    });
    expect(fake.started[0]?.closed).toBe(true);
    expect(watcher.watchedPath).toBeNull();

    await expect(watcher.watch(join(root, 'file.txt'))).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    await expect(watcher.watch('relative/path')).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
  });

  it('fails with internal when the OS cannot watch the folder', async () => {
    const refusing = new FolderWatcher(() => undefined, {
      watch: () => {
        throw Object.assign(new Error('watch failed'), { code: 'EMFILE' });
      },
    });

    await expect(refusing.watch(a())).resolves.toMatchObject({
      ok: false,
      error: { code: 'internal' },
    });
  });

  it('gives up a watch still starting when a newer one replaces it', async () => {
    const first = watcher.watch(a());
    const second = watcher.watch(b());

    await expect(first).resolves.toMatchObject({ ok: false, error: { code: 'cancelled' } });
    await expect(second).resolves.toEqual({ ok: true, value: null });
    expect(fake.started.map((record) => record.path)).toEqual([b()]);
    expect(watcher.watchedPath).toBe(b());
  });
});

/**
 * The real `fs.watch` on a temporary folder. macOS (FSEvents) may still deliver
 * a change made just before the watch started, so each test first waits until
 * the watch is quiet. Waits for an event are bounded by a generous timeout;
 * only the "no event" checks wait a fixed time.
 */
describe('FolderWatcher on the real file system', () => {
  let root: string;
  let folder: string;
  let events: { change: FolderChange; at: number }[];
  /** Every change the OS reported, before the watcher filters and batches them. */
  let raw: { name: string | null; at: number }[];
  let watcher: FolderWatcher;

  /** The real `fs.watch`, recording when each change arrives from the OS. */
  const recordingWatch: WatchFolderFn = (path, onChange, onError) =>
    watchWithFs(
      path,
      (name) => {
        raw.push({ name, at: performance.now() });
        onChange(name);
      },
      onError,
    );

  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  /** Waits until nothing arrived for `ms` (more than a batch), then forgets what did. */
  async function quiet(ms = 700): Promise<void> {
    for (;;) {
      const count = events.length;
      await sleep(ms);
      if (events.length === count) break;
    }
    events = [];
  }

  /** The times of one change, in ms from its start. */
  interface Step {
    /** The file system call returned. */
    done: number;
    /** The OS changes that arrived until the event, with the item names. */
    os: { name: string | null; at: number }[];
    /** The watcher's event. */
    event: number;
  }

  /** Runs a change and resolves with the times of its file system call and event. */
  async function eventAfter(change: () => Promise<void>): Promise<Step> {
    const count = events.length;
    const rawCount = raw.length;
    const start = performance.now();
    await change();
    const done = performance.now() - start;
    await vi.waitFor(
      () => {
        expect(events.length).toBeGreaterThan(count);
      },
      { timeout: 5000, interval: 10 },
    );
    const event = (events[count]?.at ?? Infinity) - start;
    const os = raw
      .slice(rawCount)
      .filter(({ at }) => at - start <= event)
      .map(({ name, at }) => ({ name, at: Math.round(at - start) }));
    return { done: Math.round(done), os, event: Math.round(event) };
  }

  beforeEach(async () => {
    root = await tempFolder();
    folder = join(root, 'watched');
    await mkdir(join(folder, 'sub'), { recursive: true });
    await writeFile(join(folder, 'before.txt'), 'x');
    events = [];
    raw = [];
    watcher = new FolderWatcher((change) => events.push({ change, at: performance.now() }), {
      watch: recordingWatch,
    });
  });

  afterEach(async () => {
    watcher.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  it('reports a created, renamed, changed, and deleted item within a second each', async () => {
    await expect(watcher.watch(folder)).resolves.toEqual({ ok: true, value: null });
    await quiet();

    // A pause between changes keeps each in its own batch. It is not part of the time measured.
    const steps: Record<string, Step> = {};
    steps.create = await eventAfter(() => writeFile(join(folder, '새 문서.txt'), 'a'));
    await sleep(400);
    steps.rename = await eventAfter(() =>
      rename(join(folder, '새 문서.txt'), join(folder, 'renamed.txt')),
    );
    await sleep(400);
    steps.change = await eventAfter(() => appendFile(join(folder, 'renamed.txt'), 'b'));
    await sleep(400);
    steps.delete = await eventAfter(() => rm(join(folder, 'renamed.txt')));

    // On a failure the message shows which change was late and where the time went.
    const report = JSON.stringify(steps);
    if (process.env.AIF_WATCH_DIAG) console.log(`folder-watcher steps ${report}`);
    expect(Object.keys(steps)).toHaveLength(4);
    expect(Math.max(...Object.values(steps).map(({ event }) => event)), report).toBeLessThan(1000);
    expect(events.every(({ change }) => change.path === folder)).toBe(true);
  });

  it('merges a burst of changes into one event', async () => {
    // A batch of 1 s rather than 300 ms. Writing the 20 files took 50 to 130 ms on
    // the Windows CI runner, but now and then more than 300 ms under load, which
    // split the burst into two events (AIF-60). This test checks the merging, not
    // the length of the batch.
    watcher.stop();
    watcher = new FolderWatcher((change) => events.push({ change, at: performance.now() }), {
      batchMs: 1000,
    });
    await watcher.watch(folder);
    await quiet(1300);

    for (let i = 0; i < 20; i++) await writeFile(join(folder, `burst-${String(i)}.txt`), 'x');
    await vi.waitFor(
      () => {
        expect(events.length).toBeGreaterThan(0);
      },
      { timeout: 3000 },
    );
    // Longer than a batch, so a second one would have been sent by now.
    await sleep(1300);

    expect(events).toHaveLength(1);
  });

  it('sends nothing when only items whose names start with a dot change', async () => {
    await watcher.watch(folder);
    await quiet();

    await writeFile(join(folder, '.DS_Store'), 'x');
    await mkdir(join(folder, '.git'));
    await appendFile(join(folder, '.DS_Store'), 'y');
    await rm(join(folder, '.DS_Store'));
    await sleep(1000);
    expect(events).toEqual([]);

    // The watch is still alive.
    await eventAfter(() => writeFile(join(folder, 'visible.txt'), 'x'));
  });

  // Windows updates a subfolder's own time when its contents change, which is a
  // change right inside the watched folder and is reported.
  it.skipIf(process.platform === 'win32')('does not look inside subfolders', async () => {
    await watcher.watch(folder);
    await quiet();

    await writeFile(join(folder, 'sub', 'deep.txt'), 'x');
    await appendFile(join(folder, 'sub', 'deep.txt'), 'y');
    await sleep(1000);

    expect(events).toEqual([]);
  });

  it('stops reporting the previous folder after switching to another', async () => {
    const other = join(root, 'other');
    await mkdir(other);
    await watcher.watch(folder);
    await watcher.watch(other);
    await quiet();

    await writeFile(join(folder, 'old.txt'), 'x');
    await sleep(1000);
    expect(events).toEqual([]);

    await eventAfter(() => writeFile(join(other, 'new.txt'), 'x'));
    expect(events.map(({ change }) => change)).toEqual([{ path: other }]);
  });

  it('sends one event and stops when the watched folder is deleted', async () => {
    await watcher.watch(folder);
    await quiet();

    await eventAfter(() => rm(folder, { recursive: true, maxRetries: 5 }));
    await vi.waitFor(() => {
      expect(watcher.watchedPath).toBeNull();
    });
    // Making the folder again at the same path does not revive the watch.
    await mkdir(folder);
    await writeFile(join(folder, 'again.txt'), 'x');
    await sleep(1500);

    expect(events.map(({ change }) => change)).toEqual([{ path: folder }]);
  });

  it('sends one event and stops when the watched folder is moved', async () => {
    await watcher.watch(folder);
    await quiet();

    await eventAfter(() => rename(folder, join(root, 'moved')));
    await vi.waitFor(() => {
      expect(watcher.watchedPath).toBeNull();
    });
    await writeFile(join(root, 'moved', 'after.txt'), 'x');
    await sleep(1500);

    expect(events.map(({ change }) => change)).toEqual([{ path: folder }]);
  });
});
