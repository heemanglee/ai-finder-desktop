import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ItemSearchState } from '../../../src/shared/search-scope';
import { nodeFileSystem, type FileSystem } from '../../../src/workers/indexing/file-system';
import { MAX_TEXT_FILE_BYTES } from '../../../src/workers/indexing/limits';
import { Harness } from './engine-helpers';
import { REAL_FILES_TIMEOUT_MS } from '../../real-files-timeout';

vi.setConfig({ testTimeout: REAL_FILES_TIMEOUT_MS, hookTimeout: REAL_FILES_TIMEOUT_MS });

let harness: Harness;

afterEach(async () => {
  await harness.close();
});

/** A promise and the function that settles it. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

/** Marks of paths relative to the harness root. `/` at the end asks for a folder. */
function marks(relative: string[]): Record<string, ItemSearchState | undefined> {
  const items = relative.map((rel) => ({
    path: rel === '' ? harness.root : harness.path(rel.replace(/\/$/, '')),
    folder: rel === '' || rel.endsWith('/'),
  }));
  const states = harness.engine.itemStates(items);
  return Object.fromEntries(relative.map((rel, i) => [rel, states[items[i]?.path ?? '']]));
}

/**
 * Lets every embedding through but the `n`th (1-based) and later ones, which
 * wait until `release()`. `reached` resolves when the `n`th call comes.
 */
function holdEmbeddingFrom(n: number) {
  const reached = gate();
  const release = gate();
  const embed = harness.embedder.embed.bind(harness.embedder);
  let calls = 0;
  vi.spyOn(harness.embedder, 'embed').mockImplementation(async (texts) => {
    calls += 1;
    if (calls >= n) {
      reached.open();
      await release.opened;
    }
    return embed(texts);
  });
  return { reached: reached.opened, release: release.open };
}

/** A file system whose next `readdir` of `folder` after `arm()` waits until `release()`. */
function holdReaddir(folder: () => string) {
  const reached = gate();
  const release = gate();
  let armed = false;
  const fs: FileSystem = {
    ...nodeFileSystem,
    async readdir(path) {
      if (armed && path === folder()) {
        armed = false;
        reached.open();
        await release.opened;
      }
      return nodeFileSystem.readdir(path);
    },
  };
  const arm = () => {
    armed = true;
  };
  return { fs, arm, reached: reached.opened, release: release.open };
}

const indexed = { state: 'indexed' } as const;
const busy = { state: 'busy' } as const;

describe('marks next to names in the worker', () => {
  it('marks a folder indexed when a published file is anywhere below it, two folders down or more', async () => {
    harness = new Harness();
    harness.write('A/B/C/deep.md', '깊은 곳의 문서');
    harness.write('A/pics/photo.png', 'not a document');
    harness.write('A/empty.md', '');
    harness.mkdir('A/nothing');
    harness.write('other/out.md', '검색 대상 밖');
    const job = await harness.engine.include(harness.path('A'));
    await harness.settled(job.id);

    expect(
      marks(['', 'A/', 'A/B/', 'A/B/C/', 'A/B/C/deep.md', 'A/pics/', 'A/nothing/', 'other/']),
    ).toEqual({
      '': indexed,
      'A/': indexed,
      'A/B/': indexed,
      'A/B/C/': indexed,
      'A/B/C/deep.md': indexed,
      'A/pics/': null,
      'A/nothing/': null,
      'other/': null,
    });
    // A folder whose only document could not be indexed is not indexed.
    expect(marks(['A/empty.md', 'other/out.md'])).toEqual({
      'A/empty.md': { state: 'failed', reason: 'empty' },
      'other/out.md': null,
    });
  });

  it('does not mark a folder indexed by a published file whose path only starts with the folder name', async () => {
    harness = new Harness();
    harness.write('A-notes/x.md', '이름이 A로 시작하는 다른 폴더');
    harness.mkdir('A');
    const job = await harness.engine.include(harness.path('A-notes'));
    await harness.settled(job.id);
    expect(marks(['A/', 'A-notes/'])).toEqual({ 'A/': null, 'A-notes/': indexed });
  });

  it('marks queued, busy, and processed files and busy folders while a job runs, and nothing indexed before it publishes', async () => {
    harness = new Harness();
    harness.write('docs/a/b/first.md', '첫 번째 문서');
    harness.write('docs/a/second.md', '두 번째 문서');
    harness.write('docs/c/third.md', '세 번째 문서');
    harness.write('docs/d/fourth.md', '네 번째 문서');
    const { reached, release } = holdEmbeddingFrom(3);
    const job = await harness.engine.include(harness.path('docs'));
    await reached;

    // Path order: a/b/first, a/second, c/third, d/fourth. Two are done, the third waits for its embedding.
    expect(
      marks([
        'docs/a/b/first.md',
        'docs/a/second.md',
        'docs/c/third.md',
        'docs/d/fourth.md',
        'docs/',
        'docs/a/',
        'docs/a/b/',
        'docs/c/',
        'docs/d/',
        '',
      ]),
    ).toEqual({
      'docs/a/b/first.md': { state: 'processed' },
      'docs/a/second.md': { state: 'processed' },
      'docs/c/third.md': busy,
      'docs/d/fourth.md': { state: 'queued' },
      // The job's root, and every folder above a document still to process.
      'docs/': busy,
      'docs/a/': null,
      'docs/a/b/': null,
      'docs/c/': busy,
      'docs/d/': busy,
      '': busy,
    });
    expect(harness.store.counts().files).toBe(0);

    release();
    await harness.settled(job.id);
    expect(marks(['docs/a/b/first.md', 'docs/a/', 'docs/', ''])).toEqual({
      'docs/a/b/first.md': indexed,
      'docs/a/': indexed,
      'docs/': indexed,
      '': indexed,
    });
  });

  it('shows a document skipped while processing as failed during the job, not as processed', async () => {
    harness = new Harness();
    harness.write('docs/a.md', '');
    harness.write('docs/b.md', '본문');
    harness.write('docs/c.md', '본문 둘');
    const { reached, release } = holdEmbeddingFrom(2);
    const job = await harness.engine.include(harness.path('docs'));
    await reached;
    expect(marks(['docs/a.md', 'docs/b.md', 'docs/c.md'])).toEqual({
      'docs/a.md': { state: 'failed', reason: 'empty' },
      'docs/b.md': { state: 'processed' },
      'docs/c.md': busy,
    });
    release();
    await harness.settled(job.id);
  });

  it('marks the included folder busy while it is scanned, and only folders', async () => {
    const hold = holdReaddir(() => harness.path('docs'));
    harness = new Harness({ fs: hold.fs });
    harness.write('docs/a/one.md', '하나');
    harness.write('two.md', '둘');
    hold.arm();
    const job = await harness.engine.include(harness.path('docs'));
    await hold.reached;
    expect(marks(['docs/', 'docs/a/', 'docs/a/one.md', ''])).toEqual({
      'docs/': busy,
      'docs/a/': null,
      'docs/a/one.md': null,
      '': null,
    });
    hold.release();
    await harness.settled(job.id);

    // A file included on its own is not marked busy while it is scanned.
    const file = await harness.engine.include(harness.path('two.md'));
    expect(marks(['two.md'])).toEqual({ 'two.md': null });
    await harness.settled(file.id);
    expect(marks(['two.md'])).toEqual({ 'two.md': indexed });
  });

  it('marks every included item busy while a refresh of the whole search scope is scanned', async () => {
    const hold = holdReaddir(() => harness.path('B'));
    harness = new Harness({ fs: hold.fs });
    harness.write('A/one.md', '하나');
    harness.write('B/two.md', '둘');
    harness.mkdir('C');
    for (const folder of ['A', 'B']) {
      const job = await harness.engine.include(harness.path(folder));
      await harness.settled(job.id);
    }
    hold.arm();
    const job = harness.engine.refresh();
    await hold.reached;
    expect(marks(['A/', 'B/', 'C/', ''])).toEqual({
      'A/': busy,
      'B/': busy,
      'C/': null,
      // The folder above the included items is not part of the refresh itself.
      '': indexed,
    });
    hold.release();
    await harness.settled(job.id);
  });

  it('keeps the root busy after its last document until the job publishes', async () => {
    harness = new Harness();
    harness.write('docs/sub/only.md', '하나뿐인 문서');
    let seen: Record<string, ItemSearchState | undefined> | undefined;
    harness.on((event) => {
      // Read before the engine goes on from its yield after the document to publishing.
      if (event.type === 'document-finished')
        setImmediate(() => {
          seen = marks(['docs/', 'docs/sub/', 'docs/sub/only.md']);
        });
    });
    const job = await harness.engine.include(harness.path('docs'));
    await harness.settled(job.id);
    expect(seen).toEqual({
      'docs/': busy,
      'docs/sub/': null,
      'docs/sub/only.md': { state: 'processed' },
    });
  });

  it('shows a skip found by the scan while the job waits for confirmation, and drops it when the cancel takes the folder out', async () => {
    harness = new Harness({ confirmationThreshold: 1 });
    harness.write('big/one.md', '하나');
    harness.write('big/two.md', '둘');
    harness.write('big/huge.md', 'a'.repeat(MAX_TEXT_FILE_BYTES + 1));
    const job = await harness.engine.include(harness.path('big'));
    await harness.next('confirmation-required', job.id);
    expect(marks(['big/huge.md', 'big/one.md'])).toEqual({
      'big/huge.md': { state: 'failed', reason: 'too-large' },
      'big/one.md': null,
    });
    harness.engine.cancel(job.id);
    await harness.settled(job.id);
    expect(marks(['big/huge.md'])).toEqual({ 'big/huge.md': null });
  });

  it('marks the folder busy while the job waits for the large folder confirmation', async () => {
    harness = new Harness({ confirmationThreshold: 1 });
    harness.write('big/one.md', '하나');
    harness.write('big/two.md', '둘');
    const job = await harness.engine.include(harness.path('big'));
    await harness.next('confirmation-required', job.id);
    expect(marks(['big/', 'big/one.md'])).toEqual({ 'big/': busy, 'big/one.md': null });
    harness.engine.cancel(job.id);
    await harness.settled(job.id);
    expect(marks(['big/', 'big/one.md'])).toEqual({ 'big/': null, 'big/one.md': null });
  });

  it('shows the reason a file could not be read over its published text, until a later job reads it', async () => {
    let locked = '';
    harness = new Harness({
      fs: {
        ...nodeFileSystem,
        readFile: (path) =>
          path === locked
            ? Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' }))
            : nodeFileSystem.readFile(path),
      },
    });
    const memo = harness.write('docs/memo.md', '처음 내용');
    const first = await harness.engine.include(harness.path('docs'));
    await harness.settled(first.id);

    writeFileSync(memo, '고친 내용이 더 길다');
    locked = memo;
    const second = harness.engine.refresh();
    await harness.settled(second.id);
    expect(marks(['docs/memo.md', 'docs/'])).toEqual({
      'docs/memo.md': { state: 'failed', reason: 'temporarily-unavailable' },
      'docs/': indexed,
    });

    locked = '';
    const third = harness.engine.refresh();
    await harness.settled(third.id);
    expect(marks(['docs/memo.md'])).toEqual({ 'docs/memo.md': indexed });
  });

  it('keeps a lasting skip from the published skip records after the worker restarts', async () => {
    harness = new Harness();
    harness.write('docs/empty.md', '   ');
    const job = await harness.engine.include(harness.path('docs'));
    await harness.settled(job.id);
    harness.restart();
    expect(marks(['docs/empty.md', 'docs/'])).toEqual({
      'docs/empty.md': { state: 'failed', reason: 'empty' },
      'docs/': null,
    });
  });

  it('drops the failure of a file taken out of the search scope', async () => {
    harness = new Harness();
    harness.write('docs/sub/empty.md', '');
    harness.write('docs/ok.md', '본문');
    const job = await harness.engine.include(harness.path('docs'));
    await harness.settled(job.id);
    expect(marks(['docs/sub/empty.md'])).toEqual({
      'docs/sub/empty.md': { state: 'failed', reason: 'empty' },
    });

    harness.engine.exclude(harness.path('docs', 'sub'));
    expect(marks(['docs/sub/empty.md', 'docs/sub/', 'docs/'])).toEqual({
      'docs/sub/empty.md': null,
      'docs/sub/': null,
      'docs/': indexed,
    });
  });

  it('does not bring back the failure of a file taken out when it is included again, before the new scan finds it', async () => {
    const hold = holdReaddir(() => harness.path('docs', 'sub'));
    harness = new Harness({ fs: hold.fs });
    harness.write('docs/sub/empty.md', '');
    const first = await harness.engine.include(harness.path('docs'));
    await harness.settled(first.id);
    harness.engine.exclude(harness.path('docs', 'sub'));

    hold.arm();
    const again = await harness.engine.include(harness.path('docs', 'sub'));
    await hold.reached;
    expect(marks(['docs/sub/', 'docs/sub/empty.md'])).toEqual({
      'docs/sub/': busy,
      'docs/sub/empty.md': null,
    });
    hold.release();
    await harness.settled(again.id);
    expect(marks(['docs/sub/empty.md'])).toEqual({
      'docs/sub/empty.md': { state: 'failed', reason: 'empty' },
    });
  });

  it('forgets an earlier failure once a job over the file publishes without it', async () => {
    harness = new Harness();
    const memo = harness.write('docs/memo.md', '');
    const first = await harness.engine.include(harness.path('docs'));
    await harness.settled(first.id);
    expect(marks(['docs/memo.md'])).toEqual({
      'docs/memo.md': { state: 'failed', reason: 'empty' },
    });

    mkdirSync(dirname(memo), { recursive: true });
    writeFileSync(memo, '이제 본문이 있다');
    const second = harness.engine.refresh();
    await harness.settled(second.id);
    expect(marks(['docs/memo.md'])).toEqual({ 'docs/memo.md': indexed });
  });
});
