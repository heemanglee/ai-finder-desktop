import { describe, expect, it } from 'vitest';
import { JobMirror } from '../../src/main/job-mirror';
import type { FileId } from '../../src/shared/files';
import type { IndexEvent, IndexJob } from '../../src/shared/search-scope';

const id = (value: string) => value as FileId;

function queued(id: string, rootPath: string | null = '/docs'): IndexEvent {
  return {
    type: 'job-queued',
    job: {
      id,
      rootPath,
      status: 'waiting',
      total: 0,
      done: 0,
      currentPath: null,
      removed: 0,
      other: 0,
      skipped: [],
    },
  };
}

function only(mirror: JobMirror): IndexJob {
  const [job] = mirror.jobs();
  if (!job) throw new Error('No job.');
  return job;
}

describe("main's copy of the jobs", () => {
  it('follows a job from queued to published', () => {
    const mirror = new JobMirror();
    const steps: IndexEvent[] = [
      queued('a'),
      { type: 'scan-started', jobId: 'a' },
      {
        type: 'scan-finished',
        jobId: 'a',
        total: 2,
        removed: 1,
        other: 3,
        skipped: [{ fileId: id('f0'), path: '/docs/scan.pdf', reason: 'no-text-layer' }],
      },
      { type: 'document-started', jobId: 'a', fileId: id('f1'), path: '/docs/a.md' },
    ];
    for (const event of steps) mirror.apply(event);
    expect(only(mirror)).toMatchObject({
      status: 'running',
      total: 2,
      removed: 1,
      other: 3,
      currentPath: '/docs/a.md',
      done: 0,
    });

    mirror.apply({ type: 'document-finished', jobId: 'a', fileId: id('f1'), path: '/docs/a.md' });
    mirror.apply({ type: 'document-started', jobId: 'a', fileId: id('f2'), path: '/docs/b.md' });
    mirror.apply({
      type: 'document-skipped',
      jobId: 'a',
      fileId: id('f2'),
      path: '/docs/b.md',
      reason: 'temporarily-unavailable',
    });
    mirror.apply({ type: 'published', jobId: 'a', indexVersion: 2 });

    expect(only(mirror)).toMatchObject({ status: 'done', done: 2, currentPath: null });
    expect(only(mirror).skipped.map((s) => s.reason)).toEqual([
      'no-text-layer',
      'temporarily-unavailable',
    ]);
    expect(mirror.isLive('a')).toBe(false);
  });

  it('records the large folder confirmation step', () => {
    const mirror = new JobMirror();
    mirror.apply(queued('a'));
    mirror.apply({ type: 'confirmation-required', jobId: 'a', total: 2500 });
    expect(only(mirror)).toMatchObject({ status: 'awaiting-confirmation', total: 2500 });
    expect(mirror.isLive('a')).toBe(true);

    mirror.apply({ type: 'cancelled', jobId: 'a' });
    expect(only(mirror).status).toBe('cancelled');
    expect(mirror.isLive('a')).toBe(false);
  });

  it('lists jobs newest first and takes replies over older state', () => {
    const mirror = new JobMirror();
    mirror.apply(queued('a'));
    mirror.apply(queued('b', null));
    expect(mirror.jobs().map((job) => job.id)).toEqual(['b', 'a']);

    // A merged refresh is announced again with a wider range.
    mirror.apply(queued('b', '/'));
    expect(mirror.jobs().map((job) => [job.id, job.rootPath])).toEqual([
      ['b', '/'],
      ['a', '/docs'],
    ]);

    mirror.upsert({ ...only(mirror), status: 'running' });
    expect(mirror.jobs()[0]?.status).toBe('running');
  });

  it('keeps the progress of a confirmed job when the confirm reply arrives after its first document', () => {
    const mirror = new JobMirror();
    mirror.apply(queued('a'));
    mirror.apply({ type: 'scan-started', jobId: 'a' });
    mirror.apply({ type: 'confirmation-required', jobId: 'a', total: 2500 });
    const reply = { ...only(mirror), status: 'running' as const };
    mirror.apply({ type: 'document-started', jobId: 'a', fileId: id('f1'), path: '/docs/a.md' });
    mirror.apply({ type: 'document-finished', jobId: 'a', fileId: id('f1'), path: '/docs/a.md' });
    mirror.apply({ type: 'document-started', jobId: 'a', fileId: id('f2'), path: '/docs/b.md' });

    mirror.upsert(reply);

    expect(only(mirror)).toMatchObject({
      status: 'running',
      total: 2500,
      done: 1,
      currentPath: '/docs/b.md',
    });
  });

  it('does not move a finished job back with a late reply', () => {
    const mirror = new JobMirror();
    mirror.apply(queued('a'));
    const reply = { ...only(mirror), status: 'scanning' as const };
    mirror.apply({ type: 'published', jobId: 'a', indexVersion: 1 });

    mirror.upsert(reply);

    expect(only(mirror).status).toBe('done');
    expect(mirror.isLive('a')).toBe(false);
  });

  it('keeps the 50 newest jobs', () => {
    const mirror = new JobMirror();
    for (let i = 0; i < 60; i++) mirror.apply(queued(`job-${String(i)}`));
    expect(mirror.jobs()).toHaveLength(50);
    expect(mirror.has('job-59')).toBe(true);
    expect(mirror.has('job-9')).toBe(false);
  });

  it('ignores events of unknown jobs and moves, which are not job state', () => {
    const mirror = new JobMirror();
    mirror.apply({ type: 'scan-started', jobId: 'unknown' });
    mirror.apply({
      type: 'document-moved',
      fileId: id('f1'),
      fromPath: '/docs/a.md',
      toPath: '/docs/b.md',
    });
    expect(mirror.jobs()).toEqual([]);
  });

  it('hands out copies, so callers cannot change its state', () => {
    const mirror = new JobMirror();
    mirror.apply(queued('a'));
    const copy = only(mirror);
    copy.status = 'done';
    copy.skipped.push({ fileId: id('x'), path: '/x', reason: 'empty' });
    expect(only(mirror)).toMatchObject({ status: 'waiting', skipped: [] });
  });

  it('fails every live job when the worker stops unexpectedly', () => {
    const mirror = new JobMirror();
    mirror.apply(queued('done'));
    mirror.apply({ type: 'published', jobId: 'done', indexVersion: 1 });
    mirror.apply(queued('running'));
    mirror.apply({ type: 'scan-started', jobId: 'running' });
    mirror.apply(queued('waiting'));

    const events = mirror.failLive('The indexing worker stopped.');
    expect(events).toEqual([
      { type: 'failed', jobId: 'waiting', message: 'The indexing worker stopped.' },
      { type: 'failed', jobId: 'running', message: 'The indexing worker stopped.' },
    ]);
    expect(mirror.jobs().map((job) => job.status)).toEqual(['failed', 'failed', 'done']);
  });
});
