import { useEffect, useState } from 'react';
import type { SidebarPlace } from '../../shared/files';
import type { IncludedItem, IndexJob, ItemSearchState } from '../../shared/search-scope';
import { aiFinder } from '../api';
import { Icon } from '../Icon';
import { isInTrash } from '../menu/menu-model';
import { inSearchScope } from '../menu/search-scope-menu';
import { useBrowserStore } from '../store/browser-store';
import { useSearchScopeStore } from '../store/search-scope-store';
import { JobBar } from './Activity';
import { isLive, jobOverlaps, jobStateLabel, jobTitle } from './jobs';

/** The panel button's name, which also titles the notice of a failed call. */
const INCLUDE = '검색 대상에 포함';

/** Reads the folder's own mark again whenever the marks change. `undefined` until it is known. */
function useFolderMark(folder: string): ItemSearchState | undefined {
  const version = useSearchScopeStore((state) => state.marksVersion);
  const [mark, setMark] = useState<{ folder: string; state: ItemSearchState }>();
  useEffect(() => {
    let current = true;
    aiFinder()
      .searchScope.itemStates([folder])
      .then((result) => {
        if (current && result.ok) setMark({ folder, state: result.value[folder] ?? null });
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [folder, version]);
  return mark?.folder === folder ? mark.state : undefined;
}

/** What the panel notice shows: a job's progress, the prompt to include the folder, or nothing. */
export type NoticeContent = { kind: 'progress'; job: IndexJob } | { kind: 'prompt' } | null;

/**
 * The prototype's `renderIndexNotice`: the progress of a job that has not
 * ended and touches the folder, otherwise the prompt for a folder outside the
 * search scope with nothing searchable in it (its own mark is not ✦) and not
 * in the trash. Nothing while the included items or the folder's mark are
 * still unknown.
 */
export function noticeContent(
  folder: string,
  scope: {
    jobs: readonly IndexJob[];
    included: readonly IncludedItem[];
    loaded: boolean;
    places: readonly SidebarPlace[];
    mark: ItemSearchState | undefined;
  },
): NoticeContent {
  const job = scope.jobs.find((candidate) => isLive(candidate) && jobOverlaps(candidate, folder));
  if (job) return { kind: 'progress', job };
  const { mark } = scope;
  const prompt =
    scope.loaded &&
    mark !== undefined &&
    (mark === null || mark.state !== 'indexed') &&
    !inSearchScope(folder, scope.included) &&
    !isInTrash(folder, scope.places);
  return prompt ? { kind: 'prompt' } : null;
}

/**
 * The panel notice under the folder line (prototype `renderIndexNotice`): the
 * progress of a job that touches the folder the panel asks about, or, for a
 * folder outside the search scope with nothing searchable in it, a prompt with
 * "검색 대상에 포함". That button does not open the popover: the notice shows
 * the progress.
 */
export function IndexNotice({ folder }: { folder: string }) {
  const jobs = useSearchScopeStore((state) => state.jobs);
  const included = useSearchScopeStore((state) => state.included);
  const loaded = useSearchScopeStore((state) => state.loaded);
  const places = useBrowserStore((state) => state.places);
  const mark = useFolderMark(folder);

  const content = noticeContent(folder, { jobs, included, loaded, places, mark });
  if (content?.kind === 'progress') {
    const { job } = content;
    return (
      <div id="index-notice" className="index-notice">
        <p className="notice-title">{`‘${jobTitle(job)}’ 검색 대상에 포함하는 중 · ${jobStateLabel(job)}`}</p>
        <JobBar job={job} />
        <p>끝나면 새 문서도 답변 근거로 써요. 그동안은 이전 상태로 찾아요.</p>
      </div>
    );
  }
  if (!content) return <div id="index-notice" className="index-notice" hidden></div>;
  return (
    <div id="index-notice" className="index-notice">
      <p>이 폴더는 아직 검색 대상이 아니에요. 지금은 파일명으로만 찾아요.</p>
      <button
        type="button"
        className="notice-action"
        onClick={() =>
          void useSearchScopeStore.getState().include(folder, { title: INCLUDE, reveal: false })
        }
      >
        <Icon name="sparkle" />
        {INCLUDE}
      </button>
    </div>
  );
}
