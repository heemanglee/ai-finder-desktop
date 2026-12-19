import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IndexingWorker } from '../../src/main/indexing-worker';
import { requestScopeUpdate } from '../../src/main/scope-updates';
import { registerSearchScopeIpc } from '../../src/main/search-scope-ipc';
import { IPC } from '../../src/shared/ipc-channels';
import type { Result } from '../../src/shared/result';
import type { IndexEvent, IndexJob } from '../../src/shared/search-scope';
import { FakeProcess } from './fake-worker-process';

type Handler = (event: unknown, ...args: unknown[]) => unknown;

// Absolute on the OS the tests run on: `/docs` on macOS, `C:\docs` on Windows.
const DOCS = resolve('/docs');
const MISSING = resolve('/missing');
const BIG = resolve('/big');
const HOME = resolve('/Users/kim');

const job = (id: string, status: IndexJob['status'] = 'waiting'): IndexJob => ({
  id,
  rootPath: DOCS,
  status,
  total: 0,
  done: 0,
  currentPath: null,
  removed: 0,
  other: 0,
  skipped: [],
});

function setup({ embeddingReady = true }: { embeddingReady?: boolean } = {}) {
  const handlers = new Map<string, Handler>();
  const processes: FakeProcess[] = [];
  const worker = new IndexingWorker(() => {
    const child = new FakeProcess();
    processes.push(child);
    return child;
  });
  const broadcasts: [string, IndexEvent][] = [];
  const mirror = registerSearchScopeIpc(
    {
      handle: (channel, listener) => {
        handlers.set(channel, listener);
      },
    },
    worker,
    (channel, payload) => broadcasts.push([channel, payload]),
    () => Promise.resolve(embeddingReady),
    // The app treats every OS other than Windows (such as the Linux CI runner) as macOS.
    { platform: process.platform === 'win32' ? 'win32' : 'darwin', home: HOME },
  );

  /** Calls a handler the way ipcRenderer.invoke would. */
  const invoke = (channel: string, ...args: unknown[]) => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`No handler for ${channel}`);
    return Promise.resolve(handler({}, ...args)) as Promise<Result<unknown>>;
  };

  /** The worker process, answering its last request with `result`. */
  const answer = (result: Result<unknown>) => {
    const child = processes.at(-1);
    if (!child) throw new Error('The worker was not started.');
    child.send({ type: 'response', id: child.lastRequestId(), result });
  };

  const event = (payload: IndexEvent) => {
    processes.at(-1)?.send({ type: 'event', event: payload });
  };

  return { handlers, processes, broadcasts, mirror, invoke, answer, event };
}

afterEach(() => {
  vi.restoreAllMocks();
});

/** Lets `include` and `refresh` finish their model check, after which the worker has the request. */
const modelChecked = () => new Promise((resolve) => setImmediate(resolve));

describe('search scope job calls in main', () => {
  it('registers the job calls of the preload API', () => {
    const { handlers } = setup();
    expect([...handlers.keys()].sort()).toEqual(
      [
        IPC.searchScope.include,
        IPC.searchScope.exclude,
        IPC.searchScope.refresh,
        IPC.searchScope.cancelJob,
        IPC.searchScope.confirmJob,
        IPC.searchScope.jobs,
        IPC.searchScope.includedItems,
        IPC.searchScope.itemStates,
      ].sort(),
    );
  });

  it('rejects invalid input without starting the worker', async () => {
    const { invoke, processes } = setup();
    for (const [channel, input] of [
      [IPC.searchScope.include, ''],
      [IPC.searchScope.include, 42],
      [IPC.searchScope.cancelJob, ''],
      [IPC.searchScope.confirmJob, undefined],
    ] as const) {
      await expect(invoke(channel, input)).resolves.toMatchObject({
        ok: false,
        error: { code: 'invalid-input' },
      });
    }
    expect(processes).toHaveLength(0);
  });

  it('sends a valid include to the worker and remembers the job it returns', async () => {
    const { invoke, answer, processes, mirror } = setup();
    const reply = invoke(IPC.searchScope.include, DOCS);
    await modelChecked();
    expect(processes[0]?.sent).toEqual([{ type: 'request', id: 1, method: 'include', path: DOCS }]);
    answer({ ok: true, value: job('a') });
    await expect(reply).resolves.toEqual({ ok: true, value: job('a') });
    expect(mirror.has('a')).toBe(true);
  });

  it('passes worker errors through unchanged', async () => {
    const { invoke, answer } = setup();
    const reply = invoke(IPC.searchScope.include, MISSING);
    await modelChecked();
    answer({ ok: false, error: { code: 'not-found', message: `${MISSING} does not exist.` } });
    await expect(reply).resolves.toEqual({
      ok: false,
      error: { code: 'not-found', message: `${MISSING} does not exist.` },
    });
  });

  it('forwards worker events to the windows and answers jobs() from them', async () => {
    const { invoke, answer, event, broadcasts, processes } = setup();
    const reply = invoke(IPC.searchScope.refresh);
    await modelChecked();
    answer({ ok: true, value: job('a') });
    await reply;

    event({ type: 'scan-started', jobId: 'a' });
    event({ type: 'document-moved', fileId: 'f' as never, fromPath: '/a', toPath: '/b' });
    expect(broadcasts).toEqual([
      [IPC.searchScope.event, { type: 'scan-started', jobId: 'a' }],
      [
        IPC.searchScope.event,
        { type: 'document-moved', fileId: 'f', fromPath: '/a', toPath: '/b' },
      ],
    ]);

    const sentBefore = processes[0]?.sent.length;
    await expect(invoke(IPC.searchScope.jobs)).resolves.toEqual({
      ok: true,
      value: [job('a', 'scanning')],
    });
    // jobs() does not wake or ask the worker.
    expect(processes[0]?.sent.length).toBe(sentBefore);
  });

  it('answers jobs() before the worker ever started', async () => {
    const { invoke, processes } = setup();
    await expect(invoke(IPC.searchScope.jobs)).resolves.toEqual({ ok: true, value: [] });
    expect(processes).toHaveLength(0);
  });

  it('returns not-found for jobs it does not know', async () => {
    const { invoke, processes } = setup();
    for (const channel of [IPC.searchScope.cancelJob, IPC.searchScope.confirmJob])
      await expect(invoke(channel, 'nope')).resolves.toMatchObject({
        ok: false,
        error: { code: 'not-found' },
      });
    expect(processes).toHaveLength(0);
  });

  it('confirms and cancels live jobs through the worker', async () => {
    const { invoke, answer, event, processes } = setup();
    const included = invoke(IPC.searchScope.include, BIG);
    await modelChecked();
    answer({ ok: true, value: job('a') });
    await included;
    event({ type: 'confirmation-required', jobId: 'a', total: 2500 });

    const confirmed = invoke(IPC.searchScope.confirmJob, 'a');
    expect(processes[0]?.sent.at(-1)).toMatchObject({ method: 'confirmJob', jobId: 'a' });
    answer({ ok: true, value: job('a', 'running') });
    await expect(confirmed).resolves.toEqual({ ok: true, value: job('a', 'running') });

    const cancelled = invoke(IPC.searchScope.cancelJob, 'a');
    expect(processes[0]?.sent.at(-1)).toMatchObject({ method: 'cancelJob', jobId: 'a' });
    answer({ ok: true, value: null });
    await expect(cancelled).resolves.toEqual({ ok: true, value: null });
  });

  it('settles calls on finished jobs in main without waking the worker', async () => {
    const { invoke, answer, event, processes } = setup();
    const included = invoke(IPC.searchScope.include, DOCS);
    await modelChecked();
    answer({ ok: true, value: job('a') });
    await included;
    event({ type: 'cancelled', jobId: 'a' });
    // The worker went idle and exited.
    processes[0]?.send({ type: 'idle' });
    processes[0]?.exit(0);

    await expect(invoke(IPC.searchScope.cancelJob, 'a')).resolves.toEqual({
      ok: true,
      value: null,
    });
    await expect(invoke(IPC.searchScope.confirmJob, 'a')).resolves.toMatchObject({
      ok: false,
      error: { code: 'cancelled' },
    });
    expect(processes).toHaveLength(1);
  });

  it('fails live jobs and tells the windows when the worker crashes', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { invoke, answer, event, processes, broadcasts } = setup();
    const included = invoke(IPC.searchScope.include, DOCS);
    await modelChecked();
    answer({ ok: true, value: job('a') });
    await included;
    event({ type: 'scan-started', jobId: 'a' });

    processes[0]?.exit(1);
    expect(broadcasts.at(-1)).toEqual([
      IPC.searchScope.event,
      { type: 'failed', jobId: 'a', message: 'The indexing worker stopped.' },
    ]);
    await expect(invoke(IPC.searchScope.jobs)).resolves.toMatchObject({
      value: [{ id: 'a', status: 'failed' }],
    });
  });

  it('does not fail jobs when the worker exits after going idle', async () => {
    const { invoke, answer, event, processes, broadcasts } = setup();
    const included = invoke(IPC.searchScope.include, DOCS);
    await modelChecked();
    answer({ ok: true, value: job('a') });
    await included;
    event({ type: 'published', jobId: 'a', indexVersion: 1 });
    const before = broadcasts.length;

    processes[0]?.send({ type: 'idle' });
    processes[0]?.exit(0);
    expect(broadcasts).toHaveLength(before);
  });
});

describe('search scope entries in main (AIF-34)', () => {
  it('rejects an item in the trash with invalid-input without starting a job or the worker', async () => {
    const { invoke, processes } = setup();
    // macOS: `~/.Trash`. Windows: `<drive>:\$Recycle.Bin`. Also after `..` is resolved.
    const inTrash =
      process.platform === 'win32'
        ? [
            'C:\\$Recycle.Bin\\S-1-5-21\\메모.md',
            'D:\\$RECYCLE.BIN',
            'C:\\Users\\..\\$Recycle.Bin\\x',
          ]
        : [`${HOME}/.Trash/메모.md`, `${HOME}/.Trash`, `${HOME}/Documents/../.Trash/x`];
    for (const path of inTrash)
      await expect(invoke(IPC.searchScope.include, path), path).resolves.toMatchObject({
        ok: false,
        error: { code: 'invalid-input' },
      });
    // No include request reached the worker, so the scope entries are unchanged.
    expect(processes).toHaveLength(0);
    await expect(invoke(IPC.searchScope.jobs)).resolves.toEqual({ ok: true, value: [] });
  });

  it('rejects relative paths in include and exclude without starting the worker', async () => {
    const { invoke, processes } = setup();
    const relative =
      process.platform === 'win32' ? ['C:a', '\\a', 'docs\\a.md', '..'] : ['docs/a.md', '..', '.'];
    for (const path of relative)
      for (const channel of [IPC.searchScope.include, IPC.searchScope.exclude])
        await expect(invoke(channel, path), `${channel} ${path}`).resolves.toMatchObject({
          ok: false,
          error: { code: 'invalid-input' },
        });
    expect(processes).toHaveLength(0);
  });

  it('sends the normalized path to the worker', async () => {
    const { invoke, answer, processes } = setup();
    const reply = invoke(IPC.searchScope.include, resolve('/docs/sub/..'));
    await modelChecked();
    expect(processes[0]?.sent.at(-1)).toMatchObject({ method: 'include', path: DOCS });
    answer({ ok: true, value: job('a') });
    await reply;
  });

  it('forwards exclude and includedItems to the worker', async () => {
    const { invoke, answer, processes } = setup();
    const excluded = invoke(IPC.searchScope.exclude, DOCS);
    expect(processes[0]?.sent.at(-1)).toMatchObject({ method: 'exclude', path: DOCS });
    answer({ ok: true, value: null });
    await expect(excluded).resolves.toEqual({ ok: true, value: null });

    const items = [{ path: BIG, excludedPaths: [resolve('/big/private')] }];
    const listed = invoke(IPC.searchScope.includedItems);
    expect(processes[0]?.sent.at(-1)).toMatchObject({ method: 'includedItems' });
    answer({ ok: true, value: items });
    await expect(listed).resolves.toEqual({ ok: true, value: items });
  });

  it('sends file changes to the worker and remembers the job it queues', async () => {
    const { answer, processes, mirror } = setup();
    const change = {
      type: 'moved' as const,
      moves: [{ fromPath: resolve('/docs/a.md'), toPath: resolve('/docs/b.md') }],
    };

    requestScopeUpdate(change);
    expect(processes[0]?.sent.at(-1)).toMatchObject({ method: 'fileChanged', change });
    answer({ ok: true, value: job('moved') });
    await vi.waitFor(() => {
      expect(mirror.has('moved')).toBe(true);
    });

    // A change outside the search scope queues nothing.
    requestScopeUpdate({ type: 'created', paths: [resolve('/elsewhere/c.md')] });
    answer({ ok: true, value: null });
    await Promise.resolve();
    expect(mirror.jobs().map((j) => j.id)).toEqual(['moved']);
  });
});

describe('model check before search scope jobs (AIF-37)', () => {
  it('fails include and refresh with model-not-installed without making a job or starting the worker', async () => {
    const { invoke, processes, mirror } = setup({ embeddingReady: false });
    for (const [channel, args] of [
      [IPC.searchScope.include, [DOCS]],
      [IPC.searchScope.refresh, []],
    ] as const)
      await expect(invoke(channel, ...args), channel).resolves.toMatchObject({
        ok: false,
        error: { code: 'model-not-installed' },
      });
    expect(processes).toHaveLength(0);
    expect(mirror.jobs()).toEqual([]);
  });

  it('checks the input before the model', async () => {
    const { invoke } = setup({ embeddingReady: false });
    const inTrash = process.platform === 'win32' ? 'C:\\$Recycle.Bin\\x' : `${HOME}/.Trash/x`;
    for (const input of ['', 'docs/a.md', inTrash])
      await expect(invoke(IPC.searchScope.include, input), input).resolves.toMatchObject({
        ok: false,
        error: { code: 'invalid-input' },
      });
  });

  it('checks the model before the item, so a missing item still reports the model', async () => {
    const { invoke, processes } = setup({ embeddingReady: false });
    await expect(invoke(IPC.searchScope.include, MISSING)).resolves.toMatchObject({
      ok: false,
      error: { code: 'model-not-installed' },
    });
    expect(processes).toHaveLength(0);
  });

  it('does not check the model for exclude and confirmJob', async () => {
    const { invoke, answer, processes } = setup({ embeddingReady: false });
    const excluded = invoke(IPC.searchScope.exclude, DOCS);
    expect(processes[0]?.sent.at(-1)).toMatchObject({ method: 'exclude', path: DOCS });
    answer({ ok: true, value: null });
    await expect(excluded).resolves.toEqual({ ok: true, value: null });
    // An unknown job is settled by main; the point is that the model is not what fails it.
    await expect(invoke(IPC.searchScope.confirmJob, 'nope')).resolves.toMatchObject({
      ok: false,
      error: { code: 'not-found' },
    });
  });

  it('answers internal when the model folder cannot be checked', async () => {
    const handlers = new Map<string, Handler>();
    const worker = new IndexingWorker(() => new FakeProcess());
    registerSearchScopeIpc(
      { handle: (channel, listener) => void handlers.set(channel, listener) },
      worker,
      () => undefined,
      () => Promise.reject(new Error('EACCES: models')),
    );
    await expect(
      Promise.resolve(handlers.get(IPC.searchScope.refresh)?.({})),
    ).resolves.toMatchObject({ ok: false, error: { code: 'internal' } });
  });
});

describe('marks next to names in main', () => {
  let dir: string;
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const folderWithItems = () => {
    dir = mkdtempSync(join(tmpdir(), 'aif-item-states-'));
    mkdirSync(join(dir, 'folder'));
    writeFileSync(join(dir, 'memo.md'), '메모');
    // A junction needs no administrator rights on Windows.
    symlinkSync(join(dir, 'folder'), join(dir, 'folder link'), 'junction');
    symlinkSync(join(dir, 'gone'), join(dir, 'broken link'), 'junction');
    return dir;
  };

  it('rejects a list with a relative path or a value that is not a path, without starting the worker', async () => {
    const root = folderWithItems();
    const { invoke, processes } = setup();
    for (const input of [
      [join(root, 'memo.md'), 'docs/a.md'],
      [''],
      [42],
      join(root, 'memo.md'),
      undefined,
    ])
      await expect(invoke(IPC.searchScope.itemStates, input)).resolves.toMatchObject({
        ok: false,
        error: { code: 'invalid-input' },
      });
    expect(processes).toHaveLength(0);
  });

  it('answers an empty list, and items that do not exist, without waking the worker', async () => {
    const root = folderWithItems();
    const { invoke, processes } = setup();
    await expect(invoke(IPC.searchScope.itemStates, [])).resolves.toEqual({ ok: true, value: {} });
    const missing = [join(root, 'nope.md'), join(root, 'nope', 'deeper')];
    await expect(invoke(IPC.searchScope.itemStates, missing)).resolves.toEqual({
      ok: true,
      value: { [missing[0] ?? '']: null, [missing[1] ?? '']: null },
    });
    expect(processes).toHaveLength(0);
  });

  it("asks the worker with each item's kind as the list shows it, and answers by the paths it was given", async () => {
    const root = folderWithItems();
    const { invoke, processes, answer } = setup();
    const asked = [
      join(root, 'folder'),
      join(root, 'memo.md'),
      join(root, 'folder link'),
      join(root, 'broken link'),
      join(root, 'nope.md'),
      // Not normalized: main checks the item at the resolved path and answers under this key.
      [join(root, 'folder'), '..', 'memo.md'].join(sep),
    ];
    const reply = invoke(IPC.searchScope.itemStates, asked);
    await vi.waitFor(() => {
      expect(processes[0]?.sent).toHaveLength(1);
    });
    expect(processes[0]?.sent[0]).toEqual({
      type: 'request',
      id: 1,
      method: 'itemStates',
      items: [
        { path: join(root, 'folder'), folder: true },
        { path: join(root, 'memo.md'), folder: false },
        // A link to a folder is marked as a folder; a broken link as a file.
        { path: join(root, 'folder link'), folder: true },
        { path: join(root, 'broken link'), folder: false },
        { path: join(root, 'memo.md'), folder: false },
      ],
    });
    answer({
      ok: true,
      value: {
        [join(root, 'folder')]: { state: 'indexed' },
        [join(root, 'memo.md')]: { state: 'failed', reason: 'empty' },
        [join(root, 'folder link')]: null,
        [join(root, 'broken link')]: null,
      },
    });
    await expect(reply).resolves.toEqual({
      ok: true,
      value: {
        [asked[0] ?? '']: { state: 'indexed' },
        [asked[1] ?? '']: { state: 'failed', reason: 'empty' },
        [asked[2] ?? '']: null,
        [asked[3] ?? '']: null,
        [asked[4] ?? '']: null,
        [asked[5] ?? '']: { state: 'failed', reason: 'empty' },
      },
    });
  });

  it('passes a worker failure through', async () => {
    const root = folderWithItems();
    const { invoke, processes, answer } = setup();
    const reply = invoke(IPC.searchScope.itemStates, [join(root, 'memo.md')]);
    await vi.waitFor(() => {
      expect(processes[0]?.sent).toHaveLength(1);
    });
    answer({ ok: false, error: { code: 'internal', message: 'The indexing worker stopped.' } });
    await expect(reply).resolves.toEqual({
      ok: false,
      error: { code: 'internal', message: 'The indexing worker stopped.' },
    });
  });
});
