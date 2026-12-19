import { mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IndexEvent } from '../../../src/shared/search-scope';
import { IndexingEngine } from '../../../src/workers/indexing/engine';
import {
  nodeFileSystem,
  type FileStat,
  type FileSystem,
} from '../../../src/workers/indexing/file-system';
import { IndexStore } from '../../../src/workers/indexing/index-store';
import { Harness } from './engine-helpers';
import { REAL_FILES_TIMEOUT_MS } from '../../real-files-timeout';

vi.setConfig({ testTimeout: REAL_FILES_TIMEOUT_MS, hookTimeout: REAL_FILES_TIMEOUT_MS });

// AIF-34: the search scope entries (include and exclude), the "포함한 항목"
// list, taking items out, cleaning up deleted included items, and following
// the file changes the app makes.

let harness: Harness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

function open(options: ConstructorParameters<typeof Harness>[0] = {}): Harness {
  harness = new Harness(options);
  return harness;
}

async function includeAndWait(h: Harness, path: string) {
  const job = await h.engine.include(path);
  return { job, end: await h.settled(job.id) };
}

async function refreshAndWait(h: Harness) {
  const job = h.engine.refresh();
  return { job, end: await h.settled(job.id) };
}

describe('the prototype rules: covered, requestIndex, unregister', () => {
  it('lets the nearest included or excluded item above decide, the item itself included', () => {
    const h = open();
    const { store } = h;
    store.includeScope(h.path('A'));
    store.excludeScope(h.path('A', 'B'));
    store.includeScope(h.path('A', 'B', 'C'));

    expect(store.inScope(h.path('A', 'a.md'))).toBe(true);
    expect(store.inScope(h.path('A', 'B'))).toBe(false);
    expect(store.inScope(h.path('A', 'B', 'b.md'))).toBe(false);
    expect(store.inScope(h.path('A', 'B', 'C'))).toBe(true);
    expect(store.inScope(h.path('A', 'B', 'C', 'c.md'))).toBe(true);
    // A name that only starts like an included folder is not under it.
    expect(store.inScope(h.path('AB', 'x.md'))).toBe(false);
    expect(store.inScope(h.path('x.md'))).toBe(false);
  });

  it('keeps an exclusion under a folder included after it, and lists it under every included item above', async () => {
    const h = open();
    h.write('A/top.md', '상위 문서');
    h.write('A/B/open.md', '공개 문서');
    h.write('A/B/C/secret.md', '비밀 문서');
    await includeAndWait(h, h.path('A', 'B'));
    h.engine.exclude(h.path('A', 'B', 'C'));

    await includeAndWait(h, h.path('A'));

    expect(h.engine.includedItems()).toEqual([
      { path: h.path('A'), excludedPaths: [h.path('A', 'B', 'C')] },
      { path: h.path('A', 'B'), excludedPaths: [h.path('A', 'B', 'C')] },
    ]);
    expect(h.found('문서')).toEqual([h.path('A', 'B', 'open.md'), h.path('A', 'top.md')]);
    expect(h.found('비밀')).toEqual([]);
  });

  it('includes an excluded item again only from the item itself', async () => {
    const h = open();
    h.write('A/B/secret.md', '비밀 문서');
    await includeAndWait(h, h.path('A'));
    h.engine.exclude(h.path('A', 'B'));
    expect(h.engine.includedItems()).toEqual([
      { path: h.path('A'), excludedPaths: [h.path('A', 'B')] },
    ]);

    await includeAndWait(h, h.path('A', 'B'));

    // requestIndex drops the item's own exclusion and adds no entry: `A` covers it.
    expect(h.engine.includedItems()).toEqual([{ path: h.path('A'), excludedPaths: [] }]);
    expect(h.found('비밀')).toEqual([h.path('A', 'B', 'secret.md')]);
  });

  it('keeps the included items, their exclusions, and the index after an app restart', async () => {
    const h = open();
    h.write('A/a.md', '첫 문서');
    h.write('A/B/b.md', '둘째 문서');
    await includeAndWait(h, h.path('A'));
    h.engine.exclude(h.path('A', 'B'));
    const items = h.engine.includedItems();

    h.restart();

    expect(h.engine.includedItems()).toEqual(items);
    expect(h.found('문서')).toEqual([h.path('A', 'a.md')]);
  });
});

describe('taking an item out of the search scope', () => {
  it('deletes only the index no other included item covers', async () => {
    const h = open();
    h.write('A/a.md', '회의록 가');
    h.write('A/B/b.md', '회의록 나');
    h.write('C/c.md', '회의록 다');
    await includeAndWait(h, h.path('A', 'B'));
    await includeAndWait(h, h.path('A'));
    await includeAndWait(h, h.path('C'));

    h.engine.exclude(h.path('A'));

    // `A/B` was included on its own and `C` is another included item.
    expect(h.found('회의록')).toEqual([h.path('A', 'B', 'b.md'), h.path('C', 'c.md')]);
    expect(h.engine.includedItems().map((item) => item.path)).toEqual([
      h.path('A', 'B'),
      h.path('C'),
    ]);
  });

  it('records an exclusion when an included folder above still covers the item', async () => {
    const h = open();
    h.write('A/a.md', '회의록 가');
    h.write('A/B/b.md', '회의록 나');
    await includeAndWait(h, h.path('A'));

    h.engine.exclude(h.path('A', 'B'));

    expect(h.store.scopeEntries()).toEqual([
      { path: h.path('A'), kind: 'include' },
      { path: h.path('A', 'B'), kind: 'exclude' },
    ]);
    expect(h.found('회의록')).toEqual([h.path('A', 'a.md')]);
  });

  it('cancels the jobs for the item and inside it', async () => {
    const h = open();
    h.write('A/a.md', '회의록 가');
    h.write('B/b.md', '회의록 나');
    const first = await h.engine.include(h.path('B'));
    const waiting = await h.engine.include(h.path('A'));

    h.engine.exclude(h.path('A'));

    expect(await h.settled(waiting.id)).toMatchObject({ type: 'cancelled' });
    expect(await h.settled(first.id)).toMatchObject({ type: 'published' });
    expect(h.store.scopeEntries()).toEqual([{ path: h.path('B'), kind: 'include' }]);
    expect(h.found('회의록')).toEqual([h.path('B', 'b.md')]);
  });

  it('does not publish what a running job read inside the item before it was taken out', async () => {
    const h = open();
    h.write('R/A/a.md', '가 문서');
    h.write('R/B/b.md', '나 문서');
    // Hold the first embedding, which is `R/A/a.md` (documents run in path order).
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const embed = h.embedder.embed.bind(h.embedder);
    let calls = 0;
    h.embedder.embed = async (texts) => {
      if (calls++ === 0) await held;
      return embed(texts);
    };
    const job = await h.engine.include(h.path('R'));
    await h.next('document-started', job.id);

    h.engine.exclude(h.path('R', 'A'));
    release();

    expect(await h.settled(job.id)).toMatchObject({ type: 'published' });
    expect(h.found('문서')).toEqual([h.path('R', 'B', 'b.md')]);
    expect(h.store.counts().staged).toBe(0);
  });

  it('takes out an included item that no longer exists', async () => {
    const h = open();
    h.write('A/a.md', '회의록');
    await includeAndWait(h, h.path('A'));
    rmSync(h.path('A'), { recursive: true });

    h.engine.exclude(h.path('A'));

    expect(h.engine.includedItems()).toEqual([]);
    expect(h.found('회의록')).toEqual([]);
  });
});

describe('an included item that no longer exists', () => {
  it('leaves the scope and the index on refresh when the folder above it is still there', async () => {
    const h = open();
    h.write('docs/A/a.md', '지워질 문서');
    h.write('docs/A/B/b.md', '지워질 하위 문서');
    h.write('docs/C/c.md', '남을 문서');
    await includeAndWait(h, h.path('docs', 'A'));
    await includeAndWait(h, h.path('docs', 'C'));
    h.engine.exclude(h.path('docs', 'A', 'B'));
    rmSync(h.path('docs', 'A'), { recursive: true });

    const { job, end } = await refreshAndWait(h);

    // No new event or error: the cleanup is published with the job.
    expect(end).toMatchObject({ type: 'published' });
    expect(h.eventsOf(job.id).map((e) => e.type)).toEqual([
      'job-queued',
      'scan-started',
      'scan-finished',
      'published',
    ]);
    expect(h.engine.includedItems()).toEqual([{ path: h.path('docs', 'C'), excludedPaths: [] }]);
    expect(h.found('문서')).toEqual([h.path('docs', 'C', 'c.md')]);
    // The exclusion stays, so the folder stays out if it comes back under another included item.
    expect(h.store.scopeEntries()).toContainEqual({
      path: h.path('docs', 'A', 'B'),
      kind: 'exclude',
    });
  });

  it('counts an item renamed outside the app as deleted', async () => {
    const h = open();
    h.write('docs/A/a.md', '이름 바뀐 문서');
    await includeAndWait(h, h.path('docs', 'A'));
    renameSync(h.path('docs', 'A'), h.path('docs', 'A2'));

    await refreshAndWait(h);

    expect(h.engine.includedItems()).toEqual([]);
    expect(h.found('문서')).toEqual([]);
  });

  it('keeps the item and its index when the folder above it is gone too', async () => {
    const h = open();
    h.write('mnt/usb/a.md', '외장 문서');
    await includeAndWait(h, h.path('mnt', 'usb'));
    renameSync(h.path('mnt'), h.path('mnt-gone'));

    const { job } = await refreshAndWait(h);

    expect(h.engine.includedItems()).toEqual([{ path: h.path('mnt', 'usb'), excludedPaths: [] }]);
    expect(h.found('외장')).toEqual([h.path('mnt', 'usb', 'a.md')]);
    expect(h.eventsOf(job.id).find((e) => e.type === 'scan-finished')).toMatchObject({
      skipped: [{ path: h.path('mnt', 'usb', 'a.md'), reason: 'temporarily-unavailable' }],
    });
  });

  it('keeps the item when the folder above it cannot be read', async () => {
    const denied = new Set<string>();
    const fs: FileSystem = {
      ...nodeFileSystem,
      readdir: (path) =>
        denied.has(path)
          ? Promise.reject(Object.assign(new Error('denied'), { code: 'EACCES' }))
          : nodeFileSystem.readdir(path),
    };
    const h = open({ fs });
    h.write('locked/A/a.md', '잠긴 문서');
    await includeAndWait(h, h.path('locked', 'A'));
    rmSync(h.path('locked', 'A'), { recursive: true });
    denied.add(h.path('locked'));

    await refreshAndWait(h);

    expect(h.engine.includedItems().map((item) => item.path)).toEqual([h.path('locked', 'A')]);
    expect(h.found('잠긴')).toEqual([h.path('locked', 'A', 'a.md')]);
  });

  it('is cleaned up by including it again, which refreshes it', async () => {
    const h = open();
    h.write('docs/A/a.md', '다시 포함할 문서');
    await includeAndWait(h, h.path('docs', 'A'));
    rmSync(h.path('docs', 'A'), { recursive: true });

    const { end } = await includeAndWait(h, h.path('docs', 'A'));

    expect(end).toMatchObject({ type: 'published' });
    expect(h.engine.includedItems()).toEqual([]);
    expect(h.found('문서')).toEqual([]);
  });

  it('drops the included items under it with it', async () => {
    const h = open();
    h.write('docs/A/.notes/n.md', '숨김 메모');
    h.write('docs/A/a.md', '보이는 메모');
    await includeAndWait(h, h.path('docs', 'A'));
    // A hidden folder is skipped by the scan of `A`, so it is included on its own.
    await includeAndWait(h, h.path('docs', 'A', '.notes'));
    expect(h.found('메모')).toHaveLength(2);
    rmSync(h.path('docs', 'A'), { recursive: true });

    await refreshAndWait(h);

    expect(h.engine.includedItems()).toEqual([]);
    expect(h.found('메모')).toEqual([]);
  });

  it('is left alone while the job that would clean it up is cancelled', async () => {
    const h = open();
    h.write('docs/A/a.md', '취소 문서');
    await includeAndWait(h, h.path('docs', 'A'));
    rmSync(h.path('docs', 'A'), { recursive: true });

    const job = h.engine.refresh();
    h.engine.cancel(job.id);
    await h.settled(job.id);

    expect(h.engine.includedItems().map((item) => item.path)).toEqual([h.path('docs', 'A')]);
    expect(h.found('취소')).toEqual([h.path('docs', 'A', 'a.md')]);
  });
});

/**
 * A file system in memory, so drive and volume tops (`/Volumes/USB`, `D:\`,
 * `\\server\share`) can be tested on any OS.
 */
class MemoryFs implements FileSystem {
  private readonly nodes = new Map<string, { key: string; data?: Uint8Array }>();
  private count = 0;

  constructor(private readonly path: typeof posix) {}

  folder(path: string): void {
    this.nodes.set(path, { key: `m:${String(++this.count)}` });
  }

  file(path: string, text: string): void {
    this.nodes.set(path, { key: `m:${String(++this.count)}`, data: Buffer.from(text) });
  }

  /** Removes the item and everything under it, as when a drive is unplugged. */
  remove(path: string): void {
    for (const key of [...this.nodes.keys()])
      if (
        key === path ||
        key.startsWith(path.endsWith(this.path.sep) ? path : path + this.path.sep)
      )
        this.nodes.delete(key);
  }

  lstat(path: string): Promise<FileStat> {
    const node = this.nodes.get(path);
    if (!node) return Promise.reject(missing(path));
    return Promise.resolve({
      key: node.key,
      isFile: node.data !== undefined,
      isDirectory: node.data === undefined,
      isSymbolicLink: false,
      size: node.data?.length ?? 0,
      modifiedMs: 1,
    });
  }

  readdir(path: string): Promise<string[]> {
    const node = this.nodes.get(path);
    if (!node) return Promise.reject(missing(path));
    return Promise.resolve(
      [...this.nodes.keys()]
        .filter((key) => key !== path && this.path.dirname(key) === path)
        .map((key) => this.path.basename(key)),
    );
  }

  readFile(path: string): Promise<Uint8Array> {
    const data = this.nodes.get(path)?.data;
    return data ? Promise.resolve(data) : Promise.reject(missing(path));
  }
}

function missing(path: string): Error {
  return Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
}

describe('an included item at the top of a drive or volume', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function setUp(platform: 'darwin' | 'win32') {
    const dir = mkdtempSync(join(tmpdir(), 'aif-volume-'));
    dirs.push(dir);
    const path = platform === 'win32' ? win32 : posix;
    const fs = new MemoryFs(path);
    const store = new IndexStore(join(dir, 'index.db'), {
      dimensions: 8,
      separator: platform === 'win32' ? '\\' : '/',
    });
    const events: IndexEvent[] = [];
    const engine = new IndexingEngine({
      store,
      fs,
      platform,
      home: platform === 'win32' ? 'C:\\Users\\kim' : '/Users/kim',
      embedder: {
        embed: (texts) => Promise.resolve(texts.map(() => new Float32Array(8).fill(0.5))),
      },
      emit: (event) => events.push(event),
    });
    const settled = (jobId: string) =>
      new Promise<void>((resolve) => {
        const timer = setInterval(() => {
          if (events.some((e) => e.type === 'published' && e.jobId === jobId)) {
            clearInterval(timer);
            resolve();
          }
        }, 1);
      });
    const close = () => {
      store.close();
    };
    return { fs, store, engine, settled, close };
  }

  it.each([
    ['darwin', '/Volumes', '/Volumes/USB', '/Volumes/USB/a.md'],
    ['win32', null, 'D:\\', 'D:\\a.md'],
    ['win32', null, '\\\\server\\share\\', '\\\\server\\share\\a.md'],
  ] as const)(
    'keeps %s %s when it disappears, even though the folder above may remain',
    async (platform, above, root, file) => {
      const { fs, store, engine, settled, close } = setUp(platform);
      try {
        if (above) fs.folder(above);
        fs.folder(root);
        fs.file(file, '외장 드라이브 문서');
        await settled((await engine.include(root)).id);
        expect(store.keywordSearch(['드라이브']).map((hit) => hit.path)).toEqual([file]);

        fs.remove(root);
        await settled(engine.refresh().id);

        expect(engine.includedItems()).toEqual([{ path: root, excludedPaths: [] }]);
        expect(store.keywordSearch(['드라이브']).map((hit) => hit.path)).toEqual([file]);
      } finally {
        close();
      }
    },
  );

  it.each([
    ['darwin', '/Volumes/USB', '/Volumes/USB/work'],
    ['win32', 'D:\\', 'D:\\work'],
  ] as const)(
    'cleans up %s %s whose folder above is still there',
    async (platform, above, root) => {
      const { fs, store, engine, settled, close } = setUp(platform);
      try {
        if (platform === 'darwin') fs.folder('/Volumes');
        fs.folder(above);
        fs.folder(root);
        fs.file(platform === 'win32' ? `${root}\\a.md` : `${root}/a.md`, '지워질 문서');
        await settled((await engine.include(root)).id);

        fs.remove(root);
        await settled(engine.refresh().id);

        expect(engine.includedItems()).toEqual([]);
        expect(store.keywordSearch(['문서'])).toEqual([]);
      } finally {
        close();
      }
    },
  );
});

describe('following file changes made in the app', () => {
  it('changes only the path of a file renamed in the search scope', async () => {
    const h = open();
    h.write('A/plan.md', '여름 휴가 계획');
    await includeAndWait(h, h.path('A'));
    const embedded = h.embedder.texts.length;
    renameSync(h.path('A', 'plan.md'), h.path('A', 'trip.md'));

    const job = h.engine.fileChanged({
      type: 'moved',
      moves: [{ fromPath: h.path('A', 'plan.md'), toPath: h.path('A', 'trip.md') }],
    });

    expect(job).toMatchObject({ rootPath: h.path('A') });
    if (!job) return;
    await h.settled(job.id);
    expect(h.eventsOf(job.id).map((e) => e.type)).not.toContain('document-started');
    expect(h.events).toContainEqual(
      expect.objectContaining({
        type: 'document-moved',
        fromPath: h.path('A', 'plan.md'),
        toPath: h.path('A', 'trip.md'),
      }),
    );
    expect(h.embedder.texts.length).toBe(embedded);
    expect(h.found('휴가')).toEqual([h.path('A', 'trip.md')]);
  });

  it('keeps an included folder renamed in the app, with what was excluded inside it', async () => {
    const h = open();
    h.write('docs/A/a.md', '프로젝트 문서');
    h.write('docs/A/private/p.md', '개인 문서');
    await includeAndWait(h, h.path('docs', 'A'));
    h.engine.exclude(h.path('docs', 'A', 'private'));
    const embedded = h.embedder.texts.length;
    renameSync(h.path('docs', 'A'), h.path('docs', 'B'));

    const job = h.engine.fileChanged({
      type: 'moved',
      moves: [{ fromPath: h.path('docs', 'A'), toPath: h.path('docs', 'B') }],
    });
    if (!job) throw new Error('Expected a job');
    await h.settled(job.id);

    expect(h.engine.includedItems()).toEqual([
      { path: h.path('docs', 'B'), excludedPaths: [h.path('docs', 'B', 'private')] },
    ]);
    expect(h.found('문서')).toEqual([h.path('docs', 'B', 'a.md')]);
    expect(h.embedder.texts.length).toBe(embedded);
  });

  it('removes the index of a file moved out of the search scope', async () => {
    const h = open();
    h.write('A/a.md', '옮길 문서');
    h.mkdir('outside');
    await includeAndWait(h, h.path('A'));
    renameSync(h.path('A', 'a.md'), h.path('outside', 'a.md'));

    const job = h.engine.fileChanged({
      type: 'moved',
      moves: [{ fromPath: h.path('A', 'a.md'), toPath: h.path('outside', 'a.md') }],
    });
    if (!job) throw new Error('Expected a job');
    await h.settled(job.id);

    expect(h.found('문서')).toEqual([]);
  });

  it('processes a file moved into the search scope from outside', async () => {
    const h = open();
    h.write('outside/a.md', '들어온 문서');
    h.mkdir('A');
    await includeAndWait(h, h.path('A'));
    renameSync(h.path('outside', 'a.md'), h.path('A', 'a.md'));

    const job = h.engine.fileChanged({
      type: 'moved',
      moves: [{ fromPath: h.path('outside', 'a.md'), toPath: h.path('A', 'a.md') }],
    });
    if (!job) throw new Error('Expected a job');
    await h.settled(job.id);

    expect(h.found('들어온')).toEqual([h.path('A', 'a.md')]);
  });

  it('drops an included item sent to the trash without checking the folder above it', async () => {
    // The folder above cannot be read, so a refresh would keep the item as on a
    // disconnected drive. Trashing it in the app cleans it up anyway.
    const denied = new Set<string>();
    const fs: FileSystem = {
      ...nodeFileSystem,
      readdir: (path) =>
        denied.has(path)
          ? Promise.reject(Object.assign(new Error('denied'), { code: 'EACCES' }))
          : nodeFileSystem.readdir(path),
    };
    const h = open({ fs });
    h.write('docs/A/a.md', '버린 문서');
    h.write('docs/C/c.md', '남은 문서');
    await includeAndWait(h, h.path('docs', 'A'));
    await includeAndWait(h, h.path('docs', 'C'));
    // Stand-in for the OS trash, outside the search scope.
    mkdirSync(join(h.dir, 'trash'));
    renameSync(h.path('docs', 'A'), join(h.dir, 'trash', 'A'));
    denied.add(h.path('docs'));

    const job = h.engine.fileChanged({ type: 'trashed', paths: [h.path('docs', 'A')] });
    if (!job) throw new Error('Expected a job');
    await h.settled(job.id);

    expect(h.engine.includedItems().map((item) => item.path)).toEqual([h.path('docs', 'C')]);
    expect(h.found('문서')).toEqual([h.path('docs', 'C', 'c.md')]);
  });

  it('removes the index of a folder inside an included folder sent to the trash', async () => {
    const h = open();
    h.write('A/a.md', '남은 문서');
    h.write('A/old/b.md', '버린 문서');
    await includeAndWait(h, h.path('A'));
    rmSync(h.path('A', 'old'), { recursive: true });

    const job = h.engine.fileChanged({ type: 'trashed', paths: [h.path('A', 'old')] });
    if (!job) throw new Error('Expected a job');
    await h.settled(job.id);

    expect(h.found('문서')).toEqual([h.path('A', 'a.md')]);
    expect(h.engine.includedItems()).toEqual([{ path: h.path('A'), excludedPaths: [] }]);
  });

  it('cancels the jobs for an item sent to the trash', async () => {
    const h = open();
    h.write('B/b.md', '먼저');
    h.write('A/a.md', '나중');
    const first = await h.engine.include(h.path('B'));
    const waiting = await h.engine.include(h.path('A'));
    rmSync(h.path('A'), { recursive: true });

    const cleanup = h.engine.fileChanged({ type: 'trashed', paths: [h.path('A')] });

    expect(await h.settled(waiting.id)).toMatchObject({ type: 'cancelled' });
    await h.settled(first.id);
    if (cleanup) await h.settled(cleanup.id);
  });

  it('processes a new file and a saved file in the search scope', async () => {
    const h = open();
    h.write('A/a.md', '저장 전 문서');
    await includeAndWait(h, h.path('A'));

    h.write('A/a.md', '저장 후 문서');
    h.write('A/new.md', '새 문서');
    const saved = h.engine.fileChanged({ type: 'changed', paths: [h.path('A', 'a.md')] });
    const created = h.engine.fileChanged({ type: 'created', paths: [h.path('A', 'new.md')] });
    if (!saved || !created) throw new Error('Expected jobs');
    await h.settled(saved.id);
    await h.settled(created.id);

    expect(saved.rootPath).toBe(h.path('A', 'a.md'));
    expect(h.found('저장')).toEqual([h.path('A', 'a.md')]);
    expect(h.found('저장 후')).toEqual([h.path('A', 'a.md')]);
    expect(h.found('새 문서')).toEqual([h.path('A', 'new.md')]);
  });

  it('queues nothing for changes outside the search scope', async () => {
    const h = open();
    h.write('A/a.md', '문서');
    h.write('elsewhere/x.md', '다른 곳');
    await includeAndWait(h, h.path('A'));
    const before = h.events.length;

    expect(h.engine.fileChanged({ type: 'created', paths: [h.path('elsewhere', 'x.md')] })).toBe(
      null,
    );
    expect(
      h.engine.fileChanged({
        type: 'moved',
        moves: [{ fromPath: h.path('elsewhere', 'x.md'), toPath: h.path('elsewhere', 'y.md') }],
      }),
    ).toBe(null);
    expect(h.engine.fileChanged({ type: 'trashed', paths: [h.path('elsewhere')] })).toBe(null);
    expect(h.events.length).toBe(before);
  });
});

describe('the OS trash and folders named like one', () => {
  it('rejects including an item in the trash without a job or a scope entry', async () => {
    const h = open();
    const trashed =
      process.platform === 'win32'
        ? 'C:\\$Recycle.Bin\\S-1-5-21\\메모.md'
        : h.write('.Trash/메모.md', '휴지통');

    await expect(h.engine.include(trashed)).rejects.toMatchObject({ code: 'invalid-input' });

    expect(h.events).toEqual([]);
    expect(h.engine.includedItems()).toEqual([]);
  });

  it('scans folders that only look like a trash, and skips hidden ones as hidden items', async () => {
    const h = open();
    // Not the OS trash: `$Recycle.Bin` below a drive's top, and the old `RECYCLER` name.
    h.write('A/$Recycle.Bin/a.md', '이름만 휴지통 가');
    h.write('A/RECYCLER/b.md', '이름만 휴지통 나');
    // An external drive's `.Trashes` is skipped because it is hidden.
    h.write('A/.Trashes/501/c.md', '이름만 휴지통 다');

    await includeAndWait(h, h.path('A'));

    expect(h.found('휴지통')).toEqual([
      h.path('A', '$Recycle.Bin', 'a.md'),
      h.path('A', 'RECYCLER', 'b.md'),
    ]);
  });
});
