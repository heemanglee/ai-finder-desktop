import { create } from 'zustand';
import type { FileEntry } from '../../shared/files';
import type { ApiError, Result } from '../../shared/result';
import type { IncludedItem, IndexEvent, IndexJob } from '../../shared/search-scope';
import { aiFinder } from '../api';
import { pathSteps } from '../format';
import { confirmJobFailure, modelNeededText, searchScopeFailure } from '../menu/failure-text';
import { showFailureNotice } from '../menu/failure-notice';
import { modelSizeLine } from '../panel/model-notice';
import { applyIndexEvent, baseName, count, visibleIncluded } from '../search-scope/jobs';
import { refreshMarks } from '../search-scope/marks';
import { focusItem } from '../views/focus-item';
import { useBrowserStore } from './browser-store';
import { useMenuStore } from './menu-store';
import { modelsTotalBytes, useModelStore } from './model-store';
import { useUiStore } from './ui-store';
import { useViewStore } from './view-store';

// The search scope as the screen shows it (screen contract "반영 상태 표시",
// "포함한 항목 목록", "큰 폴더 확인", MVP spec "검색 대상 반영 화면: 호출 실패와
// 실패한 작업"): the jobs main keeps, newest first, the included items, and
// whether the popover under the toolbar button is open. Progress events from
// main update the jobs here and the marks next to names (search-scope/marks.ts).

interface SearchScopeState {
  /** `searchScope.jobs()`, newest first. Ended jobs stay: the renderer never drops one. */
  jobs: IndexJob[];
  included: IncludedItem[];
  /** Whether the included items have been read once. Until then the panel notice waits. */
  loaded: boolean;
  /** Whether the popover under the toolbar's status button is open. */
  popoverOpen: boolean;
  /** Included items whose "제외한 항목 n개" is expanded. */
  openExclusions: string[];
  /** Counts mark reads, so a view that reads its own mark knows to read it again. */
  marksVersion: number;
  /** Subscribes to progress events and reads the jobs and included items. Returns the unsubscribe. */
  start: () => () => void;
  receive: (event: IndexEvent) => void;
  openPopover: () => void;
  closePopover: () => void;
  togglePopover: () => void;
  toggleExclusions: (path: string) => void;
  /**
   * "검색 대상에 포함" from the item menu, the empty area menu ("이 폴더를 검색
   * 대상에 포함"), or the panel notice. `title` names the notice of a failure.
   * Requests from a menu open the popover; the panel shows progress itself.
   */
  include: (path: string, options: { title: string; reveal: boolean }) => Promise<void>;
  /** "검색 대상 새로 고침" from the empty area menu. */
  refresh: () => Promise<void>;
  /** Asks before removing an item from the search scope. Files are not deleted. */
  confirmExclude: (entry: Pick<FileEntry, 'path' | 'name' | 'kind'>) => void;
  cancelJob: (jobId: string) => Promise<void>;
  /** "위치로 이동": closes the popover, opens the folder that holds the item, and selects it. */
  reveal: (path: string) => Promise<void>;
  /**
   * Puts included items read elsewhere (the right-click menus) into the store,
   * so the button and the popover show the same items as the menu.
   */
  setIncluded: (included: IncludedItem[]) => void;
  /**
   * Reads the included items again after a file operation that changes paths
   * (rename, move, move to the trash). A failed read keeps the items shown.
   */
  reloadIncluded: () => Promise<void>;
}

/** Runs a preload call. A call main has no handler for rejects, which counts as `internal`. */
async function settle<T>(call: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await call();
  } catch (error) {
    const failure: ApiError = { code: 'internal', message: String(error) };
    return { ok: false, error: failure };
  }
}

/** The dialog tag of a job's large folder confirmation. */
const confirmTag = (jobId: string) => `confirm-job:${jobId}`;

/** Events after which the search scope or the published index may differ. */
const SCOPE_CHANGES: readonly IndexEvent['type'][] = [
  'job-queued',
  'published',
  'cancelled',
  'failed',
];

export const useSearchScopeStore = create<SearchScopeState>()((set, get) => {
  /** The included items the button and the popover show: none in the trash (prototype `includedItems`). */
  const shownIncluded = () => visibleIncluded(get().included, useBrowserStore.getState().places);

  const readIncluded = async () => {
    const result = await settle(() => aiFinder().searchScope.includedItems());
    if (result.ok) get().setIncluded(result.value);
  };

  /**
   * Reads the jobs once at the start. A job already waiting for confirmation
   * (its event came before this window listened) gets its dialog now.
   */
  const readJobs = async () => {
    const result = await settle(() => aiFinder().searchScope.jobs());
    if (!result.ok) return;
    set({ jobs: result.value });
    const waiting = result.value.find((job) => job.status === 'awaiting-confirmation');
    if (waiting) askToConfirm(waiting.id, waiting.total);
  };

  /** Reads the jobs again after a confirmation that no longer applies. It asks nothing. */
  const reloadJobs = async () => {
    const result = await settle(() => aiFinder().searchScope.jobs());
    if (result.ok) set({ jobs: result.value });
  };

  const readMarks = async () => {
    await refreshMarks();
    set((state) => ({ marksVersion: state.marksVersion + 1 }));
  };

  /** Puts a job main returned into the list, in case its `job-queued` event has not come. */
  const keep = (job: IndexJob) => {
    set((state) =>
      state.jobs.some((known) => known.id === job.id) ? {} : { jobs: [job, ...state.jobs] },
    );
  };

  /** Shows a failed call in a notice titled with what was pressed. Nothing for `cancelled`. */
  const showFailure = (
    title: string,
    call: 'include' | 'refresh',
    error: ApiError,
    path: string | null,
  ) => {
    // `invalid-input` does not happen in normal use: the menus leave such items out.
    if (error.code === 'invalid-input') console.warn(`searchScope.${call}:`, error.message);
    if (error.code === 'model-not-installed') {
      showModelNeeded(title, call);
      return;
    }
    const failure = searchScopeFailure(call, error.code);
    if (failure.text === null) return;
    const closed = failure.refresh ? () => void reloadAround(path) : undefined;
    showFailureNotice(title, failure.text, error.code, closed);
  };

  /**
   * The notice of an include or refresh without the embedding model (MVP spec
   * "모델 없이 검색 대상에 포함할 때"): "모델 내려받기" closes it, opens the panel
   * if it is closed, and starts the download, whose progress the panel shows.
   */
  const showModelNeeded = (title: string, call: 'include' | 'refresh') => {
    useMenuStore.getState().showDialog({
      kind: 'notice',
      title,
      text: [modelNeededText(call), modelSizeLine(modelsTotalBytes())],
      action: {
        label: '모델 내려받기',
        run: () => {
          const ui = useUiStore.getState();
          if (!ui.panelOpen) ui.togglePanel();
          void useModelStore.getState().install();
        },
      },
    });
  };

  /** Reads the open folder again, and the folder that holds `path` if it is expanded in the list. */
  const reloadAround = async (path: string | null) => {
    const browser = useBrowserStore.getState();
    const current = browser.view?.folder.path;
    const parent = path === null ? undefined : pathSteps(path).at(-2)?.path;
    const view = useViewStore.getState();
    if (parent !== undefined && parent !== current && parent in view.expanded) {
      await view.setExpanded({ path: parent }, true);
    }
    if (current !== undefined) await browser.openFolder(current);
  };

  /**
   * The large folder confirmation (screen contract "큰 폴더 확인"). A failed 포함
   * shows its text under the dialog text and keeps the dialog, and 포함 again
   * retries. `cancelled` closes it without a text (MVP spec "독립 검증에서 정한 동작").
   */
  const askToConfirm = (jobId: string, total: number) => {
    const job = get().jobs.find((candidate) => candidate.id === jobId);
    const name = job?.rootPath ? baseName(job.rootPath) : '';
    // Whether the last 포함 failed with `not-found`: then 취소 reads the jobs again.
    let notFound = false;
    useMenuStore.getState().showDialog({
      kind: 'confirm',
      title: `문서 ${count(total)}개를 검색 대상에 포함할까요?`,
      text: `‘${name}’ 폴더와 하위 폴더에서 찾은 TXT, Markdown, PDF 문서예요. 포함하면 본문을 읽어 답변 근거로 써요.`,
      okLabel: '포함',
      labelled: true,
      tag: confirmTag(jobId),
      submit: async () => {
        const result = await settle(() => aiFinder().searchScope.confirmJob(jobId));
        if (result.ok) {
          set((state) => ({
            jobs: state.jobs.map((known) => (known.id === jobId ? result.value : known)),
          }));
          return null;
        }
        // `invalid-input` does not happen in normal use: the job id comes from main.
        if (result.error.code === 'invalid-input') {
          console.warn('searchScope.confirmJob:', result.error.message);
        }
        const failure = confirmJobFailure(result.error.code);
        if (failure.kind === 'close') {
          void reloadJobs();
          return null;
        }
        notFound = failure.notFound;
        return failure.text;
      },
      cancelled: () => {
        if (!notFound) {
          void get().cancelJob(jobId);
          return;
        }
        // Main no longer knows the job, so cancelling it may fail too. The dialog closes anyway.
        void get()
          .cancelJob(jobId)
          .then(() => reloadJobs());
      },
    });
  };

  return {
    jobs: [],
    included: [],
    loaded: false,
    popoverOpen: false,
    openExclusions: [],
    marksVersion: 0,
    start: () => {
      const unsubscribe = aiFinder().searchScope.onEvent((event) => {
        get().receive(event);
      });
      void readJobs();
      void readIncluded();
      return unsubscribe;
    },
    receive: (event) => {
      set((state) => ({ jobs: applyIndexEvent(state.jobs, event) }));
      if (event.type === 'confirmation-required') askToConfirm(event.jobId, event.total);
      if (event.type === 'cancelled' || event.type === 'failed' || event.type === 'published') {
        useMenuStore.getState().closeDialogTagged(confirmTag(event.jobId));
      }
      if (SCOPE_CHANGES.includes(event.type)) void readIncluded();
      void readMarks();
    },
    openPopover: () => {
      if (shownIncluded().length) set({ popoverOpen: true });
    },
    closePopover: () => {
      set({ popoverOpen: false });
    },
    togglePopover: () => {
      if (get().popoverOpen) get().closePopover();
      else get().openPopover();
    },
    toggleExclusions: (path) => {
      set((state) => ({
        openExclusions: state.openExclusions.includes(path)
          ? state.openExclusions.filter((open) => open !== path)
          : [...state.openExclusions, path],
      }));
    },
    include: async (path, { title, reveal }) => {
      const result = await settle(() => aiFinder().searchScope.include(path));
      if (!result.ok) {
        showFailure(title, 'include', result.error, path);
        return;
      }
      keep(result.value);
      await readIncluded();
      if (reveal) get().openPopover();
      await readMarks();
    },
    refresh: async () => {
      const result = await settle(() => aiFinder().searchScope.refresh());
      if (!result.ok) {
        showFailure('검색 대상 새로 고침', 'refresh', result.error, null);
        return;
      }
      keep(result.value);
      get().openPopover();
      await readMarks();
    },
    confirmExclude: (entry) => {
      const text = `‘${entry.name}’${entry.kind === 'folder' ? '과 하위 항목의' : '의'} 본문을 더 이상 답변 근거로 쓰지 않아요. 파일 자체는 지우지 않아요.`;
      useMenuStore.getState().showDialog({
        kind: 'confirm',
        title: '검색 대상에서 제거',
        text,
        submit: async () => {
          const result = await settle(() => aiFinder().searchScope.exclude(entry.path));
          if (!result.ok) {
            if (result.error.code === 'invalid-input') {
              console.warn('searchScope.exclude:', result.error.message);
            }
            // Confirming again retries. `cancelled` shows nothing and keeps the dialog.
            return searchScopeFailure('exclude', result.error.code).text ?? '';
          }
          await readIncluded();
          await readMarks();
          return null;
        },
      });
    },
    cancelJob: async (jobId) => {
      await settle(() => aiFinder().searchScope.cancelJob(jobId));
    },
    reveal: async (path) => {
      get().closePopover();
      const parent = pathSteps(path).at(-2)?.path;
      const browser = useBrowserStore.getState();
      if (parent === undefined) {
        await browser.openFolder(path);
        return;
      }
      await browser.openFolder(parent);
      if (useBrowserStore.getState().view?.folder.path !== parent) return;
      useViewStore.getState().select(path);
      // The file view draws the folder after this store update.
      await new Promise((resolve) => setTimeout(resolve, 0));
      focusItem(path);
    },
    setIncluded: (included) => {
      set({ included, loaded: true });
      // The status button and the popover go away with the last included item outside the trash.
      if (!shownIncluded().length && get().popoverOpen) set({ popoverOpen: false });
    },
    reloadIncluded: readIncluded,
  };
});
