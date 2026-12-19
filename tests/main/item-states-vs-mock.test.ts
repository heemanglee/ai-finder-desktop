import { writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IndexingWorker } from '../../src/main/indexing-worker';
import { registerSearchScopeIpc } from '../../src/main/search-scope-ipc';
import { MockSearchScope } from '../../src/preload/mock/search-scope';
import { MockTree, type MockNode } from '../../src/preload/mock/tree';
import { IPC } from '../../src/shared/ipc-channels';
import type { Result } from '../../src/shared/result';
import type { IndexEvent, IndexJob, ItemSearchState } from '../../src/shared/search-scope';
import { nodeFileSystem, type FileSystem } from '../../src/workers/indexing/file-system';
import { Harness } from '../workers/indexing/engine-helpers';
import { REAL_FILES_TIMEOUT_MS } from '../real-files-timeout';
import { InProcessWorker } from './in-process-worker';

vi.setConfig({ testTimeout: REAL_FILES_TIMEOUT_MS, hookTimeout: REAL_FILES_TIMEOUT_MS });

// The same files on both sides. Names are ASCII so the mock's Korean collation
// and the worker's code point order give the same processing order:
// a/b/c/deep.md, a/note.txt, fail.md, lock.md, z/last.md.
const FILES: Record<string, string> = {
  'docs/a/b/c/deep.md': '두 폴더 아래의 문서',
  'docs/a/note.txt': '메모',
  'docs/fail.md': '곧 비워질 문서',
  'docs/lock.md': '곧 다른 프로그램이 잠글 문서',
  'docs/z/last.md': '마지막 문서',
  'docs/pics/photo.png': 'not a document',
  'outside/other.md': '검색 대상 밖의 문서',
};
const FOLDERS = ['', 'docs', 'docs/a', 'docs/a/b', 'docs/a/b/c', 'docs/empty', 'docs/pics'];
const MORE_FOLDERS = ['docs/z', 'outside'];
/** Every path compared, relative to the top folder, and one that does not exist. */
const PATHS = [...FOLDERS, ...MORE_FOLDERS, ...Object.keys(FILES), 'docs/missing.md'];

type Marks = Record<string, ItemSearchState>;
const CHECKPOINTS = [
  'before including',
  'scanning the included folder',
  'two documents processed, the third in progress',
  'published',
  'refreshed after one document emptied and one locked',
  'refreshed after the lock ended, its text back to the published one',
  'docs/a taken out',
  'docs taken out',
] as const;
type Run = Record<(typeof CHECKPOINTS)[number], Marks>;

// The scenario leaves out the two cases where main and the mock differ on
// purpose (MVP spec, "`itemStates` main 구현에서 정한 세부" 6):
// - an empty document is `queued` in main until the worker reads it, and
//   `failed` in the mock from the scan on. The empty document is compared only
//   after the job publishes.
// - a locked document whose file did not change is not read again by main, so
//   it stays `indexed`; the mock skips it at every scan. lock.md is locked only
//   while its file differs from the published one.
const LOCKED_TEXT = '잠기기 전에 고친 내용';

/** The scenario on the mock preload's search scope, with its timers: scan 400 ms, 600 ms per document. */
function runMock(): Run {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const tree = new MockTree();
    const top = tree.addFolder(null, 'top');
    const trash = tree.addFolder(null, 'Trash');
    const nodes = new Map<string, MockNode>([['', top]]);
    for (const rel of [...FOLDERS, ...MORE_FOLDERS].filter(Boolean).sort()) {
      const parent = nodes.get(rel.split('/').slice(0, -1).join('/'));
      if (!parent) throw new Error(`No parent for ${rel}`);
      nodes.set(rel, tree.addFolder(parent.id, rel.split('/').at(-1) ?? rel));
    }
    for (const [rel, body] of Object.entries(FILES)) {
      const parent = nodes.get(rel.split('/').slice(0, -1).join('/'));
      if (!parent) throw new Error(`No parent for ${rel}`);
      const name = rel.split('/').at(-1) ?? rel;
      nodes.set(rel, tree.addFile(parent.id, name, body.length, '2026-12-01T03:00:00.000Z', body));
    }
    const unavailable = new Set<string>();
    const scope = new MockSearchScope(
      tree,
      trash.id,
      [],
      { scanMs: 400, documentMs: 600, confirmationThreshold: 2000 },
      unavailable,
    );
    const abs = (rel: string) => (rel ? `/top/${rel}` : '/top');
    // The mock preload's `itemStates`: a path it cannot find is unmarked.
    const marks = (): Marks =>
      Object.fromEntries(
        PATHS.map((rel) => {
          const node = tree.find(abs(rel));
          return [rel, node ? scope.itemState(node) : null];
        }),
      );
    const run: Partial<Run> = {};

    run['before including'] = marks();
    const included = scope.include(abs('docs'));
    if (!included.ok) throw new Error(included.error.message);
    run['scanning the included folder'] = marks();
    vi.advanceTimersByTime(400 + 2 * 600);
    run['two documents processed, the third in progress'] = marks();
    vi.runAllTimers();
    run.published = marks();

    const fail = nodes.get('docs/fail.md');
    const lock = nodes.get('docs/lock.md');
    if (!fail || !lock) throw new Error('Missing sample files.');
    fail.body = '';
    lock.body = LOCKED_TEXT;
    unavailable.add(abs('docs/lock.md'));
    scope.refresh();
    vi.runAllTimers();
    run['refreshed after one document emptied and one locked'] = marks();

    // The lock ends and the file holds the published text again: the job does
    // not process it, and publishing clears its problem.
    lock.body = FILES['docs/lock.md'] ?? '';
    unavailable.delete(abs('docs/lock.md'));
    const started: string[] = [];
    const stopListening = scope.onEvent((event) => {
      if (event.type === 'document-started') started.push(event.path);
    });
    scope.refresh();
    vi.runAllTimers();
    stopListening();
    if (started.length > 0) throw new Error(`The mock processed ${started.join(', ')} again.`);
    run['refreshed after the lock ended, its text back to the published one'] = marks();

    scope.exclude(abs('docs/a'));
    run['docs/a taken out'] = marks();
    scope.exclude(abs('docs'));
    run['docs taken out'] = marks();
    return run as Run;
  } finally {
    vi.useRealTimers();
  }
}

/** A promise and the function that settles it. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

let harness: Harness | undefined;
let worker: IndexingWorker | undefined;

afterEach(async () => {
  worker?.stop();
  worker = undefined;
  await new Promise((resolve) => setTimeout(resolve, 20));
  await harness?.close();
  harness = undefined;
});

/** The same scenario through main's IPC handlers and the real worker host, on real files. */
async function runMain(): Promise<Run> {
  const h = new Harness();
  harness = h;
  for (const rel of FOLDERS) h.mkdir(rel);
  for (const rel of MORE_FOLDERS) h.mkdir(rel);
  for (const [rel, body] of Object.entries(FILES)) h.write(rel, body);
  const abs = (rel: string) => (rel ? h.path(...rel.split('/')) : h.root);

  // Holds the scan of docs once, and the third embedding, so the checkpoints
  // in the middle of the job are reached on purpose.
  const scanHeld = gate();
  const scanRelease = gate();
  let holdScan = true;
  let locked = '';
  const fs: FileSystem = {
    ...nodeFileSystem,
    async readdir(path) {
      if (holdScan && path === abs('docs')) {
        holdScan = false;
        scanHeld.open();
        await scanRelease.opened;
      }
      return nodeFileSystem.readdir(path);
    },
    readFile: (path) =>
      path === locked
        ? Promise.reject(Object.assign(new Error('locked'), { code: 'EBUSY' }))
        : nodeFileSystem.readFile(path),
  };
  const embedHeld = gate();
  const embedRelease = gate();
  const embed = h.embedder.embed.bind(h.embedder);
  let embeddings = 0;
  const embedder = {
    embed: async (texts: string[]) => {
      embeddings += 1;
      if (embeddings === 3) {
        embedHeld.open();
        await embedRelease.opened;
      }
      return embed(texts);
    },
  };

  worker = new IndexingWorker(() => new InProcessWorker({ store: h.store, embedder, fs }));
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const events: IndexEvent[] = [];
  const waiters: (() => void)[] = [];
  registerSearchScopeIpc(
    { handle: (channel, listener) => handlers.set(channel, listener) },
    worker,
    (_channel, event) => {
      events.push(event);
      for (const wake of waiters.splice(0)) wake();
    },
    () => Promise.resolve(true),
  );
  const invoke = async <T>(channel: string, ...args: unknown[]): Promise<T> => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`No handler for ${channel}`);
    const result = (await handler({}, ...args)) as Result<T>;
    if (!result.ok) throw new Error(`${channel} failed: ${result.error.message}`);
    return result.value;
  };
  const published = async (jobId: string) => {
    while (!events.some((e) => e.type === 'published' && e.jobId === jobId))
      await new Promise<void>((resolve) => waiters.push(resolve));
  };
  const marks = async (): Promise<Marks> => {
    const states = await invoke<Marks>(IPC.searchScope.itemStates, PATHS.map(abs));
    return Object.fromEntries(PATHS.map((rel) => [rel, states[abs(rel)] ?? null]));
  };
  const run: Partial<Run> = {};

  run['before including'] = await marks();
  const included = await invoke<IndexJob>(IPC.searchScope.include, abs('docs'));
  await scanHeld.opened;
  run['scanning the included folder'] = await marks();
  scanRelease.open();
  await embedHeld.opened;
  run['two documents processed, the third in progress'] = await marks();
  embedRelease.open();
  await published(included.id);
  run.published = await marks();

  writeFileSync(abs('docs/fail.md'), '');
  writeFileSync(abs('docs/lock.md'), LOCKED_TEXT);
  locked = abs('docs/lock.md');
  const refreshed = await invoke<IndexJob>(IPC.searchScope.refresh);
  await published(refreshed.id);
  run['refreshed after one document emptied and one locked'] = await marks();

  // Writing the published text back changes the file's time, so the worker
  // reads it, finds the published text, and does not process it.
  writeFileSync(abs('docs/lock.md'), FILES['docs/lock.md'] ?? '');
  locked = '';
  const unlocked = await invoke<IndexJob>(IPC.searchScope.refresh);
  await published(unlocked.id);
  const processed = events.flatMap((e) =>
    e.type === 'document-started' && e.jobId === unlocked.id ? [e.path] : [],
  );
  if (processed.length > 0) throw new Error(`The worker processed ${processed.join(', ')} again.`);
  run['refreshed after the lock ended, its text back to the published one'] = await marks();

  await invoke(IPC.searchScope.exclude, abs('docs/a'));
  run['docs/a taken out'] = await marks();
  await invoke(IPC.searchScope.exclude, abs('docs'));
  run['docs taken out'] = await marks();
  return run as Run;
}

describe('marks next to names: the mock preload and main give the same result', () => {
  it('includes, runs, publishes, fails some files, and takes items out', async () => {
    const mock = runMock();
    const main = await runMain();

    for (const checkpoint of CHECKPOINTS)
      expect({ checkpoint, marks: main[checkpoint] }).toEqual({
        checkpoint,
        marks: mock[checkpoint],
      });

    // The scenario passes through every mark.
    const seen = new Set(
      Object.values(main).flatMap((marks) =>
        Object.values(marks).map((mark) => (mark ? mark.state : 'none')),
      ),
    );
    expect([...seen].sort()).toEqual(
      ['busy', 'failed', 'indexed', 'none', 'processed', 'queued'].sort(),
    );
    expect(main['refreshed after one document emptied and one locked']).toMatchObject({
      'docs/fail.md': { state: 'failed', reason: 'empty' },
      'docs/lock.md': { state: 'failed', reason: 'temporarily-unavailable' },
      'docs/a/b': { state: 'indexed' },
      'docs/empty': null,
    });
    expect(
      main['refreshed after the lock ended, its text back to the published one'],
    ).toMatchObject({
      'docs/fail.md': { state: 'failed', reason: 'empty' },
      'docs/lock.md': { state: 'indexed' },
    });
  });
});
