import { useEffect, useLayoutEffect, useRef } from 'react';
import type { SidebarPlace } from '../../shared/files';
import type { IncludedItem, IndexJob } from '../../shared/search-scope';
import { FileIcon } from '../FileIcon';
import { Icon } from '../Icon';
import { useBrowserStore } from '../store/browser-store';
import { useMenuStore } from '../store/menu-store';
import { useSearchScopeStore } from '../store/search-scope-store';
import {
  activeJob,
  baseName,
  crumbs,
  includedKind,
  includedRows,
  isLive,
  jobDetail,
  jobPercent,
  jobStateLabel,
  jobTitle,
  visibleIncluded,
  type IncludedRow,
} from './jobs';
import { SKIP_REASONS } from '../SearchMark';

// The toolbar's search scope status button and its popover (screen contract
// "반영 상태 표시", "포함한 항목 목록"). Element ids and classes follow the
// prototype's index.html so finder.css applies unchanged.

/** The included items outside the trash, which the button and the popover go by. */
const useShownIncluded = () => {
  const included = useSearchScopeStore((state) => state.included);
  const places = useBrowserStore((state) => state.places);
  return visibleIncluded(included, places);
};

/** The home place, where crumbs start. */
const useHomePath = () =>
  useBrowserStore((state) => state.places.find((place) => place.role === 'home')?.path);

/** A job's progress bar, in the popover and in the panel notice. */
export function JobBar({ job }: { job: IndexJob }) {
  const percent = jobPercent(job);
  const indeterminate = job.status === 'waiting' || job.status === 'scanning';
  return (
    <div
      className={indeterminate ? 'job-bar indeterminate' : 'job-bar'}
      role="progressbar"
      aria-label={`‘${jobTitle(job)}’ 반영 진행률`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
    >
      <span style={{ width: `${String(percent)}%` }}></span>
    </div>
  );
}

/**
 * The status button. It shows while anything is included: a progress ring
 * while a job processes documents, a spinner while one scans, waits, or waits
 * for confirmation, and ✦ otherwise.
 */
export function ActivityButton() {
  const jobs = useSearchScopeStore((state) => state.jobs);
  const shown = useShownIncluded().length > 0;
  const open = useSearchScopeStore((state) => state.popoverOpen);
  const toggle = useSearchScopeStore((state) => state.togglePopover);
  const closePopover = useSearchScopeStore((state) => state.closePopover);
  // The popover goes with the button, as the prototype's `renderActivity` closes it.
  useEffect(() => {
    if (!shown && open) closePopover();
  }, [shown, open, closePopover]);
  const running = activeJob(jobs);
  const title = running ? `검색 대상 반영 중 · ${jobTitle(running)}` : '검색 대상 반영 상태';
  let symbol;
  if (running?.status === 'running') {
    symbol = (
      <svg className="ring" viewBox="0 0 20 20" aria-hidden="true">
        <circle className="ring-track" cx="10" cy="10" r="7" />
        <circle
          className="ring-bar"
          cx="10"
          cy="10"
          r="7"
          pathLength={100}
          strokeDasharray={`${String(jobPercent(running))} 100`}
        />
      </svg>
    );
  } else if (running || jobs.some(isLive)) {
    symbol = <span className="spinner"></span>;
  } else {
    symbol = <Icon name="sparkle" />;
  }
  return (
    <div className="capsule" id="activity-capsule" hidden={!shown}>
      <button
        id="activity"
        type="button"
        className="icon-button"
        aria-label="검색 대상 반영 상태"
        aria-controls="activity-pop"
        aria-expanded={open}
        title={title}
        onClick={toggle}
      >
        {symbol}
      </button>
    </div>
  );
}

function JobCard({ job, homePath }: { job: IndexJob; homePath: string | undefined }) {
  const title = jobTitle(job);
  const { cancelJob } = useSearchScopeStore.getState();
  return (
    <div className={`job ${job.status}`}>
      <div className="job-head">
        {job.rootPath === null ? (
          <Icon name="sparkle" />
        ) : (
          <FileIcon name={title} kind={includedKind(job.rootPath)} size={18} />
        )}
        <strong>{title}</strong>
        <span className="job-state">{jobStateLabel(job)}</span>
        {isLive(job) && (
          <button
            type="button"
            className="icon-button"
            aria-label={`‘${title}’ 반영 취소`}
            title={`‘${title}’ 반영 취소`}
            onClick={() => void cancelJob(job.id)}
          >
            <Icon name="close" />
          </button>
        )}
      </div>
      <p className="job-path">
        {job.rootPath === null ? '등록한 검색 대상 전체' : crumbs(job.rootPath, homePath)}
      </p>
      <JobBar job={job} />
      <p className="job-detail">{jobDetail(job)}</p>
      {job.skipped.length > 0 && (
        <ul className="job-issues">
          {job.skipped.map((skip) => (
            <li key={skip.path}>
              <Icon name="warn" />
              <span>{`${baseName(skip.path)} — ${SKIP_REASONS[skip.reason]}`}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function IncludedItemRow({ row, homePath }: { row: IncludedRow; homePath: string | undefined }) {
  const name = baseName(row.path);
  const open = useSearchScopeStore((state) => state.openExclusions.includes(row.path));
  const { reveal, confirmExclude, toggleExclusions } = useSearchScopeStore.getState();
  const kind = includedKind(row.path);
  const label = crumbs(row.path, homePath);
  return (
    <li className="included-item" aria-label={label}>
      <div className="included-head">
        <FileIcon name={name} kind={kind} size={18} />
        <strong>{name}</strong>
      </div>
      <p className="job-path">{label}</p>
      <div className="included-actions">
        <button
          type="button"
          aria-label={`‘${name}’ 위치로 이동`}
          onClick={() => void reveal(row.path)}
        >
          <Icon name="reveal" />
          위치로 이동
        </button>
        <button
          type="button"
          aria-label={`‘${name}’ 검색 대상에서 제거`}
          onClick={() => {
            confirmExclude({ path: row.path, name, kind });
          }}
        >
          <Icon name="close" />
          검색 대상에서 제거
        </button>
      </div>
      {row.excludedPaths.length > 0 && (
        <>
          <button
            type="button"
            className="exclusions-toggle"
            aria-expanded={open}
            onClick={() => {
              toggleExclusions(row.path);
            }}
          >
            <Icon name="disclosure" />
            {`제외한 항목 ${String(row.excludedPaths.length)}개`}
          </button>
          {open && (
            <ul className="exclusions">
              {row.excludedPaths.map((path) => (
                <li key={path}>{crumbs(path, homePath)}</li>
              ))}
            </ul>
          )}
        </>
      )}
    </li>
  );
}

/**
 * The job cards, newest first as `searchScope.jobs()` gives them. Ended jobs
 * (완료, 취소됨, 실패) stay. With no job at all, a line says so.
 */
export function JobCards({ jobs, homePath }: { jobs: IndexJob[]; homePath: string | undefined }) {
  return (
    <div id="jobs">
      {jobs.length ? (
        jobs.map((job) => <JobCard key={job.id} job={job} homePath={homePath} />)
      ) : (
        <p className="jobs-empty">진행 중인 작업이 없어요.</p>
      )}
    </div>
  );
}

/** The "포함한 항목" list, leaving out what is in the trash (prototype `includedItems`). */
export function IncludedList({
  included,
  places,
  homePath,
}: {
  included: readonly IncludedItem[];
  places: readonly SidebarPlace[];
  homePath: string | undefined;
}) {
  return (
    <ul id="included" className="included" role="list" aria-label="포함한 항목">
      {includedRows(visibleIncluded(included, places)).map((row) => (
        <IncludedItemRow key={row.path} row={row} homePath={homePath} />
      ))}
    </ul>
  );
}

/** Clicks inside these keep the popover open: itself, its button, the menu, and dialogs. */
const KEEPS_POPOVER = '#activity-pop, #activity, #menu, dialog';

/**
 * The popover: the jobs newest first, ended ones included, then the included
 * items. It scrolls inside when it is taller than its limit. A click outside,
 * Esc, or the status button closes it.
 */
export function ActivityPopover() {
  const open = useSearchScopeStore((state) => state.popoverOpen);
  const jobs = useSearchScopeStore((state) => state.jobs);
  const included = useSearchScopeStore((state) => state.included);
  const places = useBrowserStore((state) => state.places);
  const closePopover = useSearchScopeStore((state) => state.closePopover);
  const homePath = useHomePath();
  const ref = useRef<HTMLDivElement>(null);

  // Under the status button, its right edge on the button's right edge, as in the prototype.
  useLayoutEffect(() => {
    const node = ref.current;
    const button = document.getElementById('activity');
    if (!open || !node || !button) return;
    const rect = button.getBoundingClientRect();
    node.style.top = `${String(rect.bottom + 8)}px`;
    node.style.left = `${String(Math.max(8, rect.right - node.offsetWidth))}px`;
  });

  useEffect(() => {
    if (!open) return;
    // The path at the time of the click decides: a click can redraw what it landed on.
    const onClick = (event: Event) => {
      const path = event.composedPath();
      const inside = path.some((node) => node instanceof Element && node.matches(KEEPS_POPOVER));
      if (!inside) closePopover();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      // Esc in a dialog over the popover closes only the dialog. The dialog
      // closes itself on keydown and stops the key there (Dialog.tsx), as it
      // has left the store by the time this listener would run.
      if (event.key === 'Escape' && !useMenuStore.getState().dialog) closePopover();
    };
    document.addEventListener('click', onClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('click', onClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, closePopover]);

  return (
    <div
      id="activity-pop"
      ref={ref}
      className="activity-pop"
      role="dialog"
      aria-label="검색 대상 반영 진행 상황"
      hidden={!open}
    >
      <h2>검색 대상 반영</h2>
      <JobCards jobs={jobs} homePath={homePath} />
      <h2 className="included-title">포함한 항목</h2>
      <IncludedList included={included} places={places} homePath={homePath} />
      <small className="activity-foot">
        반영하는 동안에도 다른 폴더를 둘러보고 질문할 수 있어요.
      </small>
    </div>
  );
}
