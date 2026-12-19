import { symlinkSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readEntry } from '../../../src/main/file-ops/file-entry';
import { setScopeUpdateHandler } from '../../../src/main/scope-updates';
import { TextFiles } from '../../../src/main/text/text-files';
import { registerTextIpc, savedChange } from '../../../src/main/text/text-ipc';
import type { FileEntry, TextFile } from '../../../src/shared/files';
import { IPC } from '../../../src/shared/ipc-channels';
import type { IndexEvent } from '../../../src/shared/search-scope';
import type { Result } from '../../../src/shared/result';
import type { FileChange } from '../../../src/workers/indexing/protocol';
import { Harness } from '../../workers/indexing/engine-helpers';
import { value } from '../file-ops/helpers';
import { REAL_FILES_TIMEOUT_MS } from '../../real-files-timeout';

vi.setConfig({ testTimeout: REAL_FILES_TIMEOUT_MS, hookTimeout: REAL_FILES_TIMEOUT_MS });

// AIF-57: an editor save reaches the search scope with the FileIds it
// replaced, and the index moves the document to the new id.

type Handler = (event: unknown, ...args: unknown[]) => unknown;

const electron = vi.hoisted(() => ({ handlers: new Map<string, Handler>() }));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, listener: Handler) => {
      electron.handlers.set(channel, listener);
    },
  },
}));

let h: Harness;
let texts: TextFiles;

// The engine imports pdfjs, whose first load is slow on Windows CI runners.
beforeAll(async () => {
  await import('pdfjs-dist/legacy/build/pdf.mjs');
}, 60_000);

beforeEach(() => {
  h = new Harness();
  texts = new TextFiles({ platform: process.platform });
});

afterEach(async () => {
  setScopeUpdateHandler(undefined);
  await h.close();
});

async function includeAndWait(path: string) {
  const job = await h.engine.include(path);
  await h.settled(job.id);
}

async function save(path: string, text: string): Promise<FileEntry> {
  const read = value(await texts.readText(path));
  return value(await texts.writeText({ ...read, text }));
}

/** Saves through the editor and passes the save to the engine, as `registerTextIpc` does. */
async function saveAndFollow(path: string, text: string) {
  const changes: FileChange[] = [];
  const stop = texts.onSaved((saved) => changes.push(savedChange(saved)));
  const entry = await save(path, text);
  stop();
  const [change] = changes;
  if (!change) throw new Error('Expected a save notice');
  return { entry, change, job: h.engine.fileChanged(change) };
}

function scanFinished(jobId: string) {
  return h
    .eventsOf(jobId)
    .find((e): e is Extract<IndexEvent, { type: 'scan-finished' }> => e.type === 'scan-finished');
}

describe('an editor save in the search scope', () => {
  it('leaves one index entry under the new FileId and none under the old one', async () => {
    const path = h.write('A/memo.md', '저장 전 메모');
    await includeAndWait(h.path('A'));
    const oldId = (await readEntry(path)).id;
    expect(h.store.liveFile(oldId)).toBeDefined();

    const { entry, job } = await saveAndFollow(path, '저장 후 메모');
    if (!job) throw new Error('Expected a job');
    expect(await h.settled(job.id)).toMatchObject({ type: 'published' });

    expect(entry.id).not.toBe(oldId);
    expect(h.store.liveFile(oldId)).toBeUndefined();
    expect(h.store.liveFile(entry.id)).toMatchObject({ path });
    expect(h.store.liveFilesUnder(null)).toHaveLength(1);
    expect(scanFinished(job.id)).toMatchObject({ total: 1, removed: 0 });
    expect(h.found('저장 후')).toEqual([path]);
    expect(h.found('저장 전')).toEqual([]);
  });

  it('records the id change before the job publishes', async () => {
    const path = h.write('A/memo.md', '저장 전 메모');
    await includeAndWait(h.path('A'));
    const oldId = (await readEntry(path)).id;

    const { entry, job } = await saveAndFollow(path, '저장 후 메모');

    expect(h.store.currentFileId(oldId)).toBe(entry.id);
    if (job) await h.settled(job.id);
  });

  it('finds the newest id from the first one after two saves (a → b → c)', async () => {
    const path = h.write('A/memo.md', '첫 내용');
    await includeAndWait(h.path('A'));
    const a = (await readEntry(path)).id;

    const first = await saveAndFollow(path, '두 번째 내용');
    const second = await saveAndFollow(path, '세 번째 내용');
    for (const { job } of [first, second]) if (job) await h.settled(job.id);

    const b = first.entry.id;
    const c = second.entry.id;
    expect(h.store.currentFileId(a)).toBe(c);
    expect(h.store.currentFileId(b)).toBe(c);
    expect(h.store.currentFileId(c)).toBe(c);
    expect(h.store.liveFilesUnder(null).map((file) => file.fileKey)).toEqual([c]);
    expect(h.found('세 번째')).toEqual([path]);
  });
});

describe('an editor save outside the search scope', () => {
  it('records the id change and queues no job', async () => {
    h.write('A/memo.md', '검색 대상');
    const outside = h.write('B/note.md', '저장 전');
    await includeAndWait(h.path('A'));
    const oldId = (await readEntry(outside)).id;
    const before = h.events.length;

    const { entry, job } = await saveAndFollow(outside, '저장 후');

    expect(job).toBeNull();
    expect(h.events.length).toBe(before);
    expect(h.store.currentFileId(oldId)).toBe(entry.id);
  });
});

describe.skipIf(process.platform === 'win32')('saving a symbolic link', () => {
  // Creating symbolic links on Windows needs a privilege the CI runner may not have.
  it('moves the index entry of the file it points to', async () => {
    const original = h.write('A/original.md', '원본 저장 전');
    h.mkdir('B');
    const link = h.path('B', 'link.md');
    symlinkSync(original, link);
    await includeAndWait(h.path('A'));
    const originalId = (await readEntry(original)).id;
    const linkId = (await readEntry(link)).id;

    const { change, job } = await saveAndFollow(link, '원본 저장 후');
    if (!job) throw new Error('Expected a job for the file the link points to');
    await h.settled(job.id);

    const newId = (await readEntry(original)).id;
    expect(newId).not.toBe(originalId);
    expect((await readEntry(link)).id).toBe(linkId);
    expect(change).toEqual({
      type: 'changed',
      paths: [link],
      idChanges: [{ previousId: originalId, fileId: newId }],
    });
    expect(h.store.currentFileId(originalId)).toBe(newId);
    expect(h.store.liveFile(originalId)).toBeUndefined();
    expect(h.store.liveFile(newId)).toMatchObject({ path: original });
    expect(h.found('저장 후')).toEqual([original]);
  });
});

describe('registerTextIpc', () => {
  function invoke<T>(channel: string, ...args: unknown[]): Promise<Result<T>> {
    const handler = electron.handlers.get(channel);
    if (!handler) throw new Error(`No handler for ${channel}`);
    return Promise.resolve(handler({}, ...args) as Result<T>);
  }

  async function saveThroughIpc(path: string, text: string): Promise<FileEntry> {
    const read = value(await invoke<TextFile>(IPC.files.readText, path));
    return value(await invoke<FileEntry>(IPC.files.writeText, { ...read, text }));
  }

  beforeEach(() => {
    electron.handlers.clear();
    registerTextIpc();
  });

  it('asks for one search scope update with the saved path, and the worker queues a job for a file in the search scope', async () => {
    const path = h.write('A/memo.md', '저장 전');
    await includeAndWait(h.path('A'));
    const oldId = (await readEntry(path)).id;
    const changes: FileChange[] = [];
    const jobs: ReturnType<typeof h.engine.fileChanged>[] = [];
    setScopeUpdateHandler((change) => {
      changes.push(change);
      jobs.push(h.engine.fileChanged(change));
    });

    const entry = await saveThroughIpc(path, '저장 후');

    expect(changes).toEqual([
      { type: 'changed', paths: [path], idChanges: [{ previousId: oldId, fileId: entry.id }] },
    ]);
    const [job] = jobs;
    if (!job) throw new Error('Expected a job');
    await h.settled(job.id);
    expect(h.store.liveFile(entry.id)).toMatchObject({ path });
  });

  it('asks for one update for a file outside the search scope, and the worker queues no job', async () => {
    h.write('A/memo.md', '검색 대상');
    const outside = h.write('B/note.md', '저장 전');
    await includeAndWait(h.path('A'));
    const oldId = (await readEntry(outside)).id;
    const before = h.events.length;
    const jobs: ReturnType<typeof h.engine.fileChanged>[] = [];
    const handler = vi.fn((change: FileChange) => {
      jobs.push(h.engine.fileChanged(change));
    });
    setScopeUpdateHandler(handler);

    const entry = await saveThroughIpc(outside, '저장 후');

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({
      type: 'changed',
      paths: [outside],
      idChanges: [{ previousId: oldId, fileId: entry.id }],
    });
    expect(jobs).toEqual([null]);
    expect(h.events.length).toBe(before);
    expect(h.store.currentFileId(oldId)).toBe(entry.id);
  });
});
