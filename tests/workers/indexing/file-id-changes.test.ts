import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { IndexEvent } from '../../../src/shared/search-scope';
import { nodeFileSystem } from '../../../src/workers/indexing/file-system';
import { Harness } from './engine-helpers';
import { REAL_FILES_TIMEOUT_MS } from '../../real-files-timeout';

vi.setConfig({ testTimeout: REAL_FILES_TIMEOUT_MS, hookTimeout: REAL_FILES_TIMEOUT_MS });

// AIF-57: a file replaced at the same path (a save that renames a temporary
// file over the original) keeps its place in the index under its new FileId.

let h: Harness;

beforeAll(async () => {
  await import('pdfjs-dist/legacy/build/pdf.mjs');
}, 60_000);

afterEach(async () => {
  await h.close();
});

async function includeAndWait(path: string) {
  const job = await h.engine.include(path);
  await h.settled(job.id);
}

async function refreshAndWait() {
  const job = h.engine.refresh();
  const end = await h.settled(job.id);
  const scan = h
    .eventsOf(job.id)
    .find((e): e is Extract<IndexEvent, { type: 'scan-finished' }> => e.type === 'scan-finished');
  return { job, end, scan };
}

async function keyOf(path: string): Promise<string> {
  return (await nodeFileSystem.lstat(path)).key;
}

/** Writes the text to a temporary file next to `path` and renames it over `path`, as many editors save. */
function replaceAtPath(path: string, text: string): void {
  const temp = join(path, '..', '.save-temp');
  writeFileSync(temp, text);
  renameSync(temp, path);
}

describe('a file replaced at the same path outside the app', () => {
  it('is the same file on refresh: its entry takes the new id, without a removal', async () => {
    h = new Harness();
    const path = h.write('A/memo.md', '바꾸기 전 내용');
    await includeAndWait(h.path('A'));
    const oldKey = await keyOf(path);

    replaceAtPath(path, '바꾼 뒤 내용');
    const newKey = await keyOf(path);
    expect(newKey).not.toBe(oldKey);
    const { end, scan } = await refreshAndWait();

    expect(end).toMatchObject({ type: 'published' });
    expect(scan).toMatchObject({ total: 1, removed: 0 });
    expect(h.store.liveFile(oldKey)).toBeUndefined();
    expect(h.store.liveFile(newKey)).toMatchObject({ path });
    expect(h.store.liveFilesUnder(null)).toHaveLength(1);
    expect(h.store.currentFileId(oldKey)).toBe(newKey);
    expect(h.found('바꾼 뒤')).toEqual([path]);
    expect(h.found('바꾸기 전')).toEqual([]);
  });

  it('only changes the id when the text is the same', async () => {
    h = new Harness();
    const path = h.write('A/memo.md', '같은 내용');
    await includeAndWait(h.path('A'));
    const oldKey = await keyOf(path);
    const embedded = h.embedder.texts.length;
    const chunkId = h.store.maxChunkId();

    replaceAtPath(path, '같은 내용');
    const newKey = await keyOf(path);
    const { scan } = await refreshAndWait();

    expect(scan).toMatchObject({ total: 0, removed: 0 });
    expect(h.embedder.texts.length).toBe(embedded);
    expect(h.store.maxChunkId()).toBe(chunkId);
    expect(h.store.liveFile(newKey)).toMatchObject({ path });
    expect(h.store.liveFile(oldKey)).toBeUndefined();
    expect(h.store.currentFileId(oldKey)).toBe(newKey);

    // The next refresh finds nothing to do.
    expect((await refreshAndWait()).scan).toMatchObject({ total: 0, removed: 0 });
  });
});

describe('a new file at another path', () => {
  it('is not linked to a deleted file with the same name', async () => {
    h = new Harness();
    const old = h.write('A/memo.md', '지운 파일');
    await includeAndWait(h.path('A'));
    const oldKey = await keyOf(old);

    rmSync(old);
    const created = h.write('A/sub/memo.md', '새로 만든 파일');
    const newKey = await keyOf(created);
    const { scan } = await refreshAndWait();

    expect(scan).toMatchObject({ total: 1, removed: 1 });
    expect(h.store.liveFile(oldKey)).toBeUndefined();
    expect(h.store.liveFile(newKey)).toMatchObject({ path: created });
    expect(h.store.currentFileId(oldKey)).toBe(oldKey);
  });
});

describe('id change records', () => {
  it('point every old id at the newest one, so one lookup is enough', () => {
    h = new Harness();
    h.store.recordFileIdChange('1:1', '1:2');
    h.store.recordFileIdChange('1:2', '1:3');

    expect(h.store.currentFileId('1:1')).toBe('1:3');
    expect(h.store.currentFileId('1:2')).toBe('1:3');
    expect(h.store.currentFileId('1:3')).toBe('1:3');
    expect(h.store.currentFileId('9:9')).toBe('9:9');
  });

  it('drop a record from an id the OS gave to a file again', () => {
    h = new Harness();
    h.store.recordFileIdChange('1:1', '1:2');
    // The file with id 1:2 is saved and gets 1:1, a number the OS reused.
    h.store.recordFileIdChange('1:2', '1:1');

    expect(h.store.currentFileId('1:1')).toBe('1:1');
    expect(h.store.currentFileId('1:2')).toBe('1:1');
  });

  it('survive a restart', () => {
    h = new Harness();
    h.store.recordFileIdChange('1:1', '1:2');
    h.restart();

    expect(h.store.currentFileId('1:1')).toBe('1:2');
  });
});
