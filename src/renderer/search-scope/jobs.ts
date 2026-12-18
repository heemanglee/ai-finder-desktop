import type { SidebarPlace } from '../../shared/files';
import type { IncludedItem, IndexEvent, IndexJob, JobStatus } from '../../shared/search-scope';
import { columnFolders, pathSteps } from '../format';
import { isInTrash, isSameOrInside } from '../menu/menu-model';
import { inSearchScope, isSearchableFile } from '../menu/search-scope-menu';

// What the search scope popover, the toolbar button, and the panel notice show
// for the jobs (screen contract "반영 상태 표시", MVP spec "검색 대상 반영 화면:
// 호출 실패와 실패한 작업"). The wording follows the prototype's `jobStateLabel`
// and `jobDetail`. Screen text never says "인덱싱".

/** The title of a job that refreshes the whole search scope (`rootPath` null). */
export const REFRESH_TITLE = '검색 대상 새로 고침';

/** Jobs that have not ended. Their card has the cancel ×. */
const LIVE: readonly JobStatus[] = ['waiting', 'scanning', 'awaiting-confirmation', 'running'];

export function isLive(job: IndexJob): boolean {
  return LIVE.includes(job.status);
}

/**
 * The job that holds the queue: scanning, waiting for confirmation, or running.
 * Jobs run one at a time in the order they were requested.
 */
export function activeJob(jobs: readonly IndexJob[]): IndexJob | undefined {
  return jobs.find(
    (job) =>
      job.status === 'scanning' ||
      job.status === 'awaiting-confirmation' ||
      job.status === 'running',
  );
}

/** The name of a path's last step. */
export function baseName(path: string): string {
  return pathSteps(path).at(-1)?.name ?? path;
}

export function jobTitle(job: IndexJob): string {
  return job.rootPath === null ? REFRESH_TITLE : baseName(job.rootPath);
}

/**
 * The folders that lead to an item, from the home folder when it is inside it:
 * `홈 › ai-finder`. The popover writes paths this way, as the prototype does.
 */
export function crumbs(path: string, homePath: string | undefined): string {
  return columnFolders(path, homePath)
    .map((step) => step.name)
    .join(' › ');
}

/**
 * Whether an included item is a file. Only TXT, Markdown, and PDF files can be
 * included (the worker refuses others), so any other name is a folder.
 */
export function includedKind(path: string): 'file' | 'folder' {
  return isSearchableFile(baseName(path)) ? 'file' : 'folder';
}

/** The progress bar's value, 0 to 100. */
export function jobPercent(job: IndexJob): number {
  if (job.status === 'done') return 100;
  if (job.status !== 'running') return 0;
  return job.total ? Math.round((job.done / job.total) * 100) : 100;
}

export function jobStateLabel(job: IndexJob): string {
  switch (job.status) {
    case 'waiting':
      return '대기 중';
    case 'scanning':
      return '파일 찾는 중';
    case 'awaiting-confirmation':
      return '확인 대기';
    case 'running':
      return `${String(job.done)}/${String(job.total)} 완료`;
    case 'done':
      return '완료';
    case 'cancelled':
      return '취소됨';
    case 'failed':
      return '실패';
  }
}

/** Thousands with commas, as in "문서 2,400개". */
export function count(value: number): string {
  return value.toLocaleString('ko-KR');
}

export function jobDetail(job: IndexJob): string {
  switch (job.status) {
    case 'waiting':
      return '앞선 작업이 끝나면 시작해요.';
    case 'scanning':
      return '하위 폴더까지 TXT·Markdown·PDF 문서를 찾고 있어요.';
    case 'awaiting-confirmation':
      return `문서 ${count(job.total)}개를 포함할지 확인을 기다리고 있어요.`;
    case 'running':
      return job.currentPath === null ? '' : `‘${baseName(job.currentPath)}’ 본문을 읽고 있어요.`;
    case 'cancelled':
      return '취소했어요. 이전 검색 대상 상태를 그대로 써요.';
    case 'failed':
      return '반영하지 못했어요. 이전 검색 대상 상태를 그대로 써요.';
    case 'done': {
      const parts = [
        job.total
          ? `문서 ${String(job.total)}개를 검색 대상에 포함했어요.`
          : '바뀐 문서가 없어 다시 처리하지 않았어요.',
      ];
      if (job.removed) parts.push(`없어진 문서 ${String(job.removed)}개를 검색에서 뺐어요.`);
      if (job.other) parts.push(`그 밖의 파일 ${String(job.other)}개는 파일명으로만 찾아요.`);
      return parts.join(' ');
    }
  }
}

/**
 * Whether a live job will process the item: the job's item and what is inside
 * it, or anything in the search scope for a refresh of the whole scope. The
 * item menu shows "검색 대상에 포함하는 중…" for it.
 */
export function jobCovers(job: IndexJob, path: string, included: readonly IncludedItem[]): boolean {
  return job.rootPath === null ? inSearchScope(path, included) : isSameOrInside(path, job.rootPath);
}

/**
 * Whether a job touches a folder: a refresh of the whole scope, a job on the
 * folder or above it, or a job on something inside it. The panel shows its
 * progress for the folder it asks about.
 */
export function jobOverlaps(job: IndexJob, folder: string): boolean {
  return (
    job.rootPath === null ||
    isSameOrInside(folder, job.rootPath) ||
    isSameOrInside(job.rootPath, folder)
  );
}

/**
 * How many jobs main keeps, newest first (`KEPT_JOBS` in the worker's engine.ts
 * and src/main/job-mirror.ts). The list follows events, so it keeps the same
 * number and stays what `searchScope.jobs()` would return.
 */
const KEPT_JOBS = 50;

/**
 * Applies a progress event to the jobs, newest first. Main sends one event per
 * document, so the popover follows them without asking for the jobs again.
 * Events of a job the list does not have yet are left for the next `jobs()` read.
 */
export function applyIndexEvent(jobs: readonly IndexJob[], event: IndexEvent): IndexJob[] {
  if (event.type === 'job-queued') {
    return [event.job, ...jobs.filter((job) => job.id !== event.job.id)].slice(0, KEPT_JOBS);
  }
  if (event.type === 'document-moved') return [...jobs];
  const update = (change: (job: IndexJob) => IndexJob) =>
    jobs.map((job) => (job.id === event.jobId ? change(job) : job));
  switch (event.type) {
    case 'scan-started':
      return update((job) => ({ ...job, status: 'scanning' }));
    case 'scan-finished':
      return update((job) => ({
        ...job,
        total: event.total,
        removed: event.removed,
        other: event.other,
        skipped: event.skipped,
      }));
    case 'confirmation-required':
      return update((job) => ({ ...job, status: 'awaiting-confirmation', total: event.total }));
    case 'document-started':
      return update((job) => ({ ...job, status: 'running', currentPath: event.path }));
    case 'document-finished':
      return update((job) => ({ ...job, done: job.done + 1 }));
    case 'document-skipped':
      return update((job) => ({
        ...job,
        done: job.done + 1,
        skipped: [
          ...job.skipped.filter((skip) => skip.path !== event.path),
          { fileId: event.fileId, path: event.path, reason: event.reason },
        ],
      }));
    case 'published':
      return update((job) => ({ ...job, status: 'done', done: job.total, currentPath: null }));
    case 'cancelled':
      return update((job) => ({ ...job, status: 'cancelled', currentPath: null }));
    case 'failed':
      return update((job) => ({ ...job, status: 'failed', currentPath: null }));
  }
}

/** An included item with the excluded paths whose nearest included ancestor it is. */
export interface IncludedRow {
  path: string;
  excludedPaths: string[];
}

/**
 * The included items the screen shows: those in the trash and the excluded paths
 * in the trash left out, as the prototype's `includedItems` and `exclusionsOf` do.
 * Main returns them all (MVP spec "독립 검증에서 정한 동작"). The status button
 * and the popover go by this list. Without a `trash` place (Windows) nothing is left out.
 */
export function visibleIncluded(
  included: readonly IncludedItem[],
  places: readonly SidebarPlace[],
): IncludedItem[] {
  return included
    .filter((item) => !isInTrash(item.path, places))
    .map((item) => ({
      ...item,
      excludedPaths: item.excludedPaths.filter((path) => !isInTrash(path, places)),
    }));
}

/**
 * The "포함한 항목" rows in path order. Each excluded path goes under its nearest
 * included ancestor only, as the prototype's `exclusionsOf` does.
 */
export function includedRows(included: readonly IncludedItem[]): IncludedRow[] {
  const byPath = (a: string, b: string) => a.localeCompare(b, 'ko');
  const roots = included.map((item) => item.path).sort(byPath);
  const excluded = [...new Set(included.flatMap((item) => item.excludedPaths))].sort(byPath);
  return roots.map((root) => ({
    path: root,
    excludedPaths: excluded.filter((path) => {
      const holders = roots.filter((other) => other !== path && isSameOrInside(path, other));
      const nearest = holders.reduce<string | undefined>(
        (best, other) => (best === undefined || other.length > best.length ? other : best),
        undefined,
      );
      return nearest === root;
    }),
  }));
}
