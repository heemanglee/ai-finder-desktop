// AIF-60 diagnostic only. Not for merging. Runs with AIF_DIAG=1 alongside the full suite.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rm } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { FolderWatcher } from '../../src/main/files/folder-watcher';
import { readSystemHiddenNamesWithDir } from '../../src/main/files/hidden';
import type { FileSystem } from '../../src/workers/indexing/file-system';
import { nodeFileSystem } from '../../src/workers/indexing/file-system';
import { Harness } from '../workers/indexing/engine-helpers';

const on = process.env.AIF_DIAG === '1';
const log = (...parts: unknown[]) => {
  console.log('AIF_DIAG', JSON.stringify(parts));
};
const now = () => performance.now();

describe.runIf(on)('AIF-60 diagnostics', () => {
  it('mtime and ctime granularity of a quick rewrite', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aif-diag-'));
    const file = join(dir, 'a.md');
    let sameM = 0;
    let sameC = 0;
    let sameBoth = 0;
    const deltas = new Set<string>();
    for (let i = 0; i < 300; i++) {
      writeFileSync(file, 'v1');
      const a = statSync(file, { bigint: true });
      writeFileSync(file, 'v2');
      const b = statSync(file, { bigint: true });
      if (a.mtimeNs === b.mtimeNs) sameM++;
      if (a.ctimeNs === b.ctimeNs) sameC++;
      if (a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs) sameBoth++;
      if (a.mtimeNs !== b.mtimeNs) deltas.add(String((b.mtimeNs - a.mtimeNs) / 1000n) + 'us');
    }
    log('mtime', { sameM, sameC, sameBoth, of: 300, deltas: [...deltas].slice(0, 20) });
    rmSync(dir, { recursive: true, force: true });
  });

  it('rename and remove of a folder whose files were just written and read', async () => {
    const renames: number[] = [];
    const removals: number[] = [];
    for (let i = 0; i < 60; i++) {
      const dir = mkdtempSync(join(tmpdir(), 'aif-diag-'));
      const a = join(dir, 'mnt', 'drive');
      mkdirSync(join(a, 'sub'), { recursive: true });
      writeFileSync(join(a, 'a.md'), '외장 드라이브 문서 하나');
      writeFileSync(join(a, 'sub', 'b.md'), '외장 드라이브 문서 둘');
      readFileSync(join(a, 'a.md'));
      readFileSync(join(a, 'sub', 'b.md'));
      let t = now();
      renameSync(join(dir, 'mnt'), join(dir, 'unplugged'));
      renames.push(Math.round(now() - t));
      t = now();
      await rm(join(dir, 'unplugged'), { recursive: true, maxRetries: 5 });
      removals.push(Math.round(now() - t));
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
    const stats = (v: number[]) => {
      const s = [...v].sort((x, y) => x - y);
      return {
        p50: s[Math.floor(s.length / 2)],
        p95: s[Math.floor(s.length * 0.95)],
        max: s.at(-1),
        over500: s.filter((x) => x > 500).length,
      };
    };
    log('rename-loop', { rename: stats(renames), rm: stats(removals) });
  }, 120_000);

  it('cmd dir spawn time while the suite runs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aif-diag-'));
    const times: number[] = [];
    const end = now() + 25_000;
    while (now() < end) {
      const t = now();
      await readSystemHiddenNamesWithDir([dir], 60_000);
      times.push(Math.round(now() - t));
      await new Promise((r) => setTimeout(r, 50));
    }
    const s = [...times].sort((x, y) => x - y);
    log('cmd-sampler', {
      n: s.length,
      p50: s[Math.floor(s.length / 2)],
      p95: s[Math.floor(s.length * 0.95)],
      max: s.at(-1),
      over1000: s.filter((x) => x > 1000).length,
      over2000: s.filter((x) => x > 2000).length,
    });
    rmSync(dir, { recursive: true, force: true });
  }, 120_000);

  it('cmd dir spawn time', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aif-diag-'));
    const times: number[] = [];
    for (let i = 0; i < 10; i++) {
      const t = now();
      await readSystemHiddenNamesWithDir([dir], 60_000);
      times.push(Math.round(now() - t));
    }
    log('cmd-dir', times);
    rmSync(dir, { recursive: true, force: true });
  }, 120_000);

  it('drive disconnected phases', async () => {
    for (let round = 0; round < 3; round++) {
      const slow: string[] = [];
      const timed =
        <A extends unknown[], R>(name: string, f: (...a: A) => Promise<R>) =>
        async (...a: A): Promise<R> => {
          const t = now();
          try {
            return await f(...a);
          } finally {
            const ms = now() - t;
            if (ms > 50) slow.push(`${name} ${String(a[0])} ${String(Math.round(ms))}`);
          }
        };
      const fs: FileSystem = {
        lstat: timed('lstat', (p: string) => nodeFileSystem.lstat(p)),
        readdir: timed('readdir', (p: string) => nodeFileSystem.readdir(p)),
        readFile: timed('readFile', (p: string) => nodeFileSystem.readFile(p)),
      };
      const marks: Record<string, number> = {};
      let t = now();
      const mark = (k: string) => {
        marks[k] = Math.round(now() - t);
        t = now();
      };
      const h = new Harness({ fs });
      mark('harness');
      h.write('mnt/drive/a.md', '외장 드라이브 문서 하나');
      h.write('mnt/drive/sub/b.md', '외장 드라이브 문서 둘');
      mark('write');
      const inc = await h.engine.include(h.path('mnt', 'drive'));
      await h.settled(inc.id);
      mark('include');
      renameSync(h.path('mnt'), h.path('unplugged'));
      mark('rename1');
      const r1 = h.engine.refresh();
      await h.settled(r1.id);
      mark('refresh1');
      renameSync(h.path('unplugged'), h.path('mnt'));
      mark('rename2');
      const r2 = h.engine.refresh();
      await h.settled(r2.id);
      mark('refresh2');
      h.close();
      mark('close');
      log('drive', round, marks, slow);
    }
  }, 120_000);

  it('deleted watched folder state over time', async () => {
    for (let round = 0; round < 3; round++) {
      const root = mkdtempSync(join(tmpdir(), 'aif-diag-'));
      const folder = join(root, 'watched');
      mkdirSync(join(folder, 'sub'), { recursive: true });
      writeFileSync(join(folder, 'before.txt'), 'x');
      const trace: string[] = [];
      const start = { at: 0 };
      const watcher = new FolderWatcher(() =>
        trace.push(`event@${String(Math.round(now() - start.at))}`),
      );
      await watcher.watch(folder);
      await new Promise((r) => setTimeout(r, 700));
      start.at = now();
      let rmError = '';
      try {
        await rm(folder, { recursive: true, maxRetries: 5 });
      } catch (error) {
        rmError = String(error);
      }
      trace.push(`rm-done@${String(Math.round(now() - start.at))} ${rmError}`);
      let last = '';
      while (now() - start.at < 4000) {
        let state: string;
        try {
          const st = statSync(folder, { bigint: true });
          state = `exists ino=${String(st.ino)}`;
        } catch (error) {
          state = `stat-error ${String((error as { code?: string }).code)}`;
        }
        state += ` watching=${String(watcher.watchedPath !== null)}`;
        if (state !== last) trace.push(`${state}@${String(Math.round(now() - start.at))}`);
        last = state;
        await new Promise((r) => setTimeout(r, 25));
      }
      log('delete-trace', round, trace);
      watcher.stop();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  }, 60_000);

  it('folder watcher moved and deleted', async () => {
    for (const kind of ['moved', 'deleted', 'burst'] as const) {
      const root = mkdtempSync(join(tmpdir(), 'aif-diag-'));
      const folder = join(root, 'watched');
      mkdirSync(join(folder, 'sub'), { recursive: true });
      writeFileSync(join(folder, 'before.txt'), 'x');
      const events: number[] = [];
      const watcher = new FolderWatcher(() => events.push(now()));
      await watcher.watch(folder);
      await new Promise((r) => setTimeout(r, 700));
      events.length = 0;
      const start = now();
      if (kind === 'moved') renameSync(folder, join(root, 'moved'));
      else if (kind === 'deleted') rmSync(folder, { recursive: true, maxRetries: 5 });
      else for (let i = 0; i < 20; i++) writeFileSync(join(folder, `b-${String(i)}.txt`), 'x');
      const changeMs = Math.round(now() - start);
      const deadline = now() + 8000;
      while (events.length === 0 && now() < deadline) await new Promise((r) => setTimeout(r, 10));
      await new Promise((r) => setTimeout(r, 1000));
      log('watch', kind, {
        changeMs,
        firstEventMs: events[0] === undefined ? null : Math.round(events[0] - start),
        events: events.map((e) => Math.round(e - start)),
        stopped: watcher.watchedPath === null,
      });
      watcher.stop();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
    expect(true).toBe(true);
  }, 60_000);
});
