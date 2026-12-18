import { describe, expect, it } from 'vitest';
import {
  activeJob,
  applyIndexEvent,
  crumbs,
  includedKind,
  includedRows,
  isLive,
  jobCovers,
  jobDetail,
  jobOverlaps,
  jobPercent,
  jobStateLabel,
  jobTitle,
  REFRESH_TITLE,
} from '../../src/renderer/search-scope/jobs';
import type { FileId } from '../../src/shared/files';
import type { IndexJob } from '../../src/shared/search-scope';

// The job card texts of the popover and the panel notice (prototype `jobStateLabel`,
// `jobDetail`), and the failed job of MVP spec "검색 대상 반영 화면: 호출 실패와 실패한 작업".

function job(fields: Partial<IndexJob> = {}): IndexJob {
  return {
    id: 'job-1',
    rootPath: '/홈/여행',
    status: 'waiting',
    total: 0,
    done: 0,
    currentPath: null,
    removed: 0,
    other: 0,
    skipped: [],
    ...fields,
  };
}

const fileId = (id: string) => id as FileId;

describe('a failed job', () => {
  const failed = job({ status: 'failed', total: 3, done: 1 });

  it('reads 실패 with the previous scope kept, and its bar stays empty', () => {
    expect(jobStateLabel(failed)).toBe('실패');
    expect(jobDetail(failed)).toBe('반영하지 못했어요. 이전 검색 대상 상태를 그대로 써요.');
    expect(jobPercent(failed)).toBe(0);
  });

  it('has ended: no cancel ×, and it does not hold the toolbar spinner', () => {
    expect(isLive(failed)).toBe(false);
    expect(activeJob([failed])).toBeUndefined();
  });

  it('comes from the failed event, whose message is not kept for the screen', () => {
    const running = job({ status: 'running', total: 3, done: 1, currentPath: '/홈/여행/a.md' });
    const [after] = applyIndexEvent([running], {
      type: 'failed',
      jobId: 'job-1',
      message: 'worker stopped',
    });
    expect(after).toEqual({ ...running, status: 'failed', currentPath: null });
  });
});

describe('job texts', () => {
  it('follows the prototype for each state', () => {
    expect(jobStateLabel(job())).toBe('대기 중');
    expect(jobDetail(job())).toBe('앞선 작업이 끝나면 시작해요.');
    expect(jobStateLabel(job({ status: 'scanning' }))).toBe('파일 찾는 중');
    expect(jobStateLabel(job({ status: 'awaiting-confirmation', total: 2400 }))).toBe('확인 대기');
    expect(jobDetail(job({ status: 'awaiting-confirmation', total: 2400 }))).toBe(
      '문서 2,400개를 포함할지 확인을 기다리고 있어요.',
    );
    const running = job({ status: 'running', total: 3, done: 1, currentPath: '/홈/여행/a.txt' });
    expect(jobStateLabel(running)).toBe('1/3 완료');
    expect(jobPercent(running)).toBe(33);
    expect(jobDetail(running)).toBe('‘a.txt’ 본문을 읽고 있어요.');
    expect(jobStateLabel(job({ status: 'cancelled' }))).toBe('취소됨');
    expect(jobDetail(job({ status: 'cancelled' }))).toBe(
      '취소했어요. 이전 검색 대상 상태를 그대로 써요.',
    );
  });

  it('sums up a finished job', () => {
    expect(jobDetail(job({ status: 'done', total: 3, other: 1 }))).toBe(
      '문서 3개를 검색 대상에 포함했어요. 그 밖의 파일 1개는 파일명으로만 찾아요.',
    );
    expect(jobDetail(job({ status: 'done', removed: 2, other: 4 }))).toBe(
      '바뀐 문서가 없어 다시 처리하지 않았어요. 없어진 문서 2개를 검색에서 뺐어요. 그 밖의 파일 4개는 파일명으로만 찾아요.',
    );
    expect(jobPercent(job({ status: 'done' }))).toBe(100);
  });

  it('titles a refresh of the whole scope 검색 대상 새로 고침', () => {
    expect(REFRESH_TITLE).toBe('검색 대상 새로 고침');
    expect(jobTitle(job({ rootPath: null }))).toBe(REFRESH_TITLE);
    expect(jobTitle(job())).toBe('여행');
  });
});

describe('applyIndexEvent', () => {
  it('puts a queued job first and follows its documents', () => {
    const older = job({ id: 'job-0', status: 'done' });
    let jobs = applyIndexEvent([older], { type: 'job-queued', job: job() });
    expect(jobs.map((item) => item.id)).toEqual(['job-1', 'job-0']);

    jobs = applyIndexEvent(jobs, { type: 'scan-started', jobId: 'job-1' });
    jobs = applyIndexEvent(jobs, {
      type: 'scan-finished',
      jobId: 'job-1',
      total: 2,
      removed: 0,
      other: 1,
      skipped: [],
    });
    jobs = applyIndexEvent(jobs, {
      type: 'document-started',
      jobId: 'job-1',
      fileId: fileId('a'),
      path: '/홈/여행/a.md',
    });
    jobs = applyIndexEvent(jobs, {
      type: 'document-skipped',
      jobId: 'job-1',
      fileId: fileId('a'),
      path: '/홈/여행/a.md',
      reason: 'temporarily-unavailable',
    });
    expect(jobs[0]).toMatchObject({
      status: 'running',
      total: 2,
      done: 1,
      other: 1,
      skipped: [{ path: '/홈/여행/a.md', reason: 'temporarily-unavailable' }],
    });
    jobs = applyIndexEvent(jobs, { type: 'published', jobId: 'job-1', indexVersion: 3 });
    expect(jobs[0]).toMatchObject({ status: 'done', done: 2 });
    // Ended jobs stay in the list.
    expect(jobs).toHaveLength(2);
  });

  it('keeps the 50 newest jobs, as main does', () => {
    const many = Array.from({ length: 50 }, (_, index) => job({ id: `old-${String(index)}` }));
    const jobs = applyIndexEvent(many, { type: 'job-queued', job: job({ id: 'new' }) });
    expect(jobs).toHaveLength(50);
    expect(jobs[0]?.id).toBe('new');
    expect(jobs.at(-1)?.id).toBe('old-48');
  });

  it('waits for confirmation with the count', () => {
    const [after] = applyIndexEvent([job({ status: 'scanning' })], {
      type: 'confirmation-required',
      jobId: 'job-1',
      total: 2400,
    });
    expect(after).toMatchObject({ status: 'awaiting-confirmation', total: 2400 });
  });
});

describe('where a job applies', () => {
  const included = [{ path: '/홈/ai-finder', excludedPaths: ['/홈/ai-finder/CLAUDE.md'] }];

  it('covers its item and what is inside it, or the whole scope for a refresh', () => {
    expect(jobCovers(job(), '/홈/여행/a.md', included)).toBe(true);
    expect(jobCovers(job(), '/홈/여행 2', included)).toBe(false);
    const refresh = job({ rootPath: null });
    expect(jobCovers(refresh, '/홈/ai-finder/AGENTS.md', included)).toBe(true);
    expect(jobCovers(refresh, '/홈/ai-finder/CLAUDE.md', included)).toBe(false);
  });

  it('overlaps a folder above or below its item', () => {
    expect(jobOverlaps(job(), '/홈')).toBe(true);
    expect(jobOverlaps(job(), '/홈/여행/사진')).toBe(true);
    expect(jobOverlaps(job(), '/홈/ai-finder')).toBe(false);
    expect(jobOverlaps(job({ rootPath: null }), '/홈/ai-finder')).toBe(true);
  });
});

describe('included items', () => {
  it('sorts by path and puts each exclusion under its nearest included item', () => {
    const rows = includedRows([
      { path: '/홈/b', excludedPaths: [] },
      {
        path: '/홈/a',
        excludedPaths: ['/홈/a/x', '/홈/a/inner/y'],
      },
      { path: '/홈/a/inner', excludedPaths: ['/홈/a/inner/y'] },
    ]);
    expect(rows).toEqual([
      { path: '/홈/a', excludedPaths: ['/홈/a/x'] },
      { path: '/홈/a/inner', excludedPaths: ['/홈/a/inner/y'] },
      { path: '/홈/b', excludedPaths: [] },
    ]);
  });

  it('writes paths from the home folder and tells files by their type', () => {
    expect(crumbs('/Users/me/ai-finder/CLAUDE.md', '/Users/me')).toBe('me › ai-finder › CLAUDE.md');
    expect(crumbs('/Volumes/USB/docs', '/Users/me')).toBe('Volumes › USB › docs');
    expect(includedKind('/홈/여행')).toBe('folder');
    expect(includedKind('/홈/메모.md')).toBe('file');
  });
});
