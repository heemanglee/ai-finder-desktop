import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../../src/preload/mock';
import { openAreaMenu, openItemMenu } from '../../src/renderer/menu/commands';
import { BUSY_HINT, BUSY_LABEL } from '../../src/renderer/menu/search-scope-menu';
import { IncludedList, JobCards } from '../../src/renderer/search-scope/Activity';
import { visibleIncluded } from '../../src/renderer/search-scope/jobs';
import { noticeContent } from '../../src/renderer/search-scope/IndexNotice';
import { useBrowserStore } from '../../src/renderer/store/browser-store';
import { useMenuStore } from '../../src/renderer/store/menu-store';
import { useModelStore } from '../../src/renderer/store/model-store';
import { useSearchScopeStore } from '../../src/renderer/store/search-scope-store';
import { useUiStore } from '../../src/renderer/store/ui-store';
import type { AiFinderApi } from '../../src/shared/api';
import type { FileEntry, SidebarPlace } from '../../src/shared/files';
import type { ApiErrorCode, Result } from '../../src/shared/result';
import type { IndexJob } from '../../src/shared/search-scope';

// The search scope screen with the mock preload, failing on purpose (MVP spec
// "검색 대상 반영 화면: 호출 실패와 실패한 작업", AIF-35). These states have no
// reference image, so the tests here check them.

const HOME = '/홈';
const TRAVEL = '/홈/여행';
const PROJECT = '/홈/ai-finder';

const fail = (code: ApiErrorCode): Promise<Result<never>> =>
  Promise.resolve({ ok: false, error: { code, message: `${code} from main` } });

let api: AiFinderApi;
let unsubscribe: () => void;

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2026-12-06T10:00:00+09:00') });
  api = createMockApi();
  vi.stubGlobal('window', { aiFinder: api });
  vi.stubGlobal('document', { querySelector: () => null, getElementById: () => null });
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  useMenuStore.setState({ menu: null, dialog: null });
  useSearchScopeStore.setState({
    jobs: [],
    included: [],
    loaded: false,
    popoverOpen: false,
    openExclusions: [],
  });
  unsubscribe = useSearchScopeStore.getState().start();
  await useBrowserStore.getState().start();
  await vi.advanceTimersByTimeAsync(0);
});

afterEach(() => {
  unsubscribe();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const store = () => useSearchScopeStore.getState();
const dialog = () => useMenuStore.getState().dialog;

async function openHome(): Promise<void> {
  await useBrowserStore.getState().openFolder(HOME);
}

function entryNamed(name: string): FileEntry {
  const found = useBrowserStore.getState().view?.entries.find((item) => item.name === name);
  if (!found) throw new Error(`no ${name}`);
  return found;
}

/** The items of the menu opened last, as `[label, enabled, hint]`. */
function menuItems(): [string, boolean, string | undefined][] {
  return (useMenuStore.getState().menu?.groups.flat() ?? []).map((item) => [
    item.label,
    item.action !== null,
    item.hint,
  ]);
}

/** Presses a menu item of the menu opened last, as ContextMenu does, and lets the calls finish. */
async function press(label: string): Promise<void> {
  const item = useMenuStore
    .getState()
    .menu?.groups.flat()
    .find((candidate) => candidate.label === label);
  if (!item?.action) throw new Error(`no ${label}`);
  useMenuStore.getState().closeMenu();
  item.action();
  await vi.advanceTimersByTimeAsync(0);
}

describe('a failed include or refresh call', () => {
  it('shows a notice titled 검색 대상에 포함 from the item menu and leaves the popover closed', async () => {
    await openHome();
    vi.spyOn(api.searchScope, 'include').mockImplementation(() => fail('access-denied'));

    await openItemMenu(entryNamed('여행'), 0, 0);
    await press('검색 대상에 포함');

    // On macOS the fix follows as a second paragraph, with a blue 설정 열기 (reference image 38).
    expect(dialog()).toMatchObject({
      kind: 'notice',
      title: '검색 대상에 포함',
      text: [
        '이 항목을 열 수 있는 권한이 없어요.',
        'macOS가 막은 항목이라면 시스템 설정의 ‘전체 디스크 접근 권한’에서 AI Finder를 켜 주세요.',
      ],
      action: { label: '설정 열기' },
    });
    expect(store().popoverOpen).toBe(false);
    expect(store().jobs).toEqual([]);
  });

  it('titles the notice 이 폴더를 검색 대상에 포함 from the empty area menu', async () => {
    await useBrowserStore.getState().openFolder(TRAVEL);
    vi.spyOn(api.searchScope, 'include').mockImplementation(() => fail('temporarily-unavailable'));

    await openAreaMenu(0, 0);
    await press('이 폴더를 검색 대상에 포함');

    expect(dialog()).toMatchObject({
      kind: 'notice',
      title: '이 폴더를 검색 대상에 포함',
      text: '지금은 이 항목을 검색 대상에 포함할 수 없어요. 잠시 뒤 다시 시도해 주세요.',
    });
    expect(store().popoverOpen).toBe(false);
  });

  it('titles the notice with the panel button and does not open the popover', async () => {
    vi.spyOn(api.searchScope, 'include').mockImplementation(() => fail('internal'));

    await store().include(TRAVEL, { title: '검색 대상에 포함', reveal: false });

    expect(dialog()).toMatchObject({
      kind: 'notice',
      title: '검색 대상에 포함',
      text: '검색 대상에 포함하지 못했어요.',
    });
    expect(store().popoverOpen).toBe(false);
  });

  it('reads the list again once the not-found notice closes', async () => {
    await openHome();
    vi.spyOn(api.searchScope, 'include').mockImplementation(() => fail('not-found'));
    const listFolder = vi.spyOn(api.files, 'listFolder');

    await openItemMenu(entryNamed('여행'), 0, 0);
    await press('검색 대상에 포함');
    const notice = dialog();
    if (notice?.kind !== 'notice') throw new Error('no notice');
    expect(notice.text).toBe('항목을 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.');
    expect(listFolder).not.toHaveBeenCalled();

    notice.closed?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(listFolder).toHaveBeenCalledWith(HOME);
  });

  it('keeps an open popover and shows the notice over it', async () => {
    store().openPopover();
    vi.spyOn(api.searchScope, 'refresh').mockImplementation(() => fail('internal'));

    await openAreaMenu(0, 0);
    await press('검색 대상 새로 고침');

    expect(dialog()).toMatchObject({
      kind: 'notice',
      title: '검색 대상 새로 고침',
      text: '검색 대상을 새로 고치지 못했어요.',
    });
    expect(store().popoverOpen).toBe(true);
  });

  it('shows nothing when the call is cancelled', async () => {
    vi.spyOn(api.searchScope, 'refresh').mockImplementation(() => fail('cancelled'));

    await store().refresh();

    expect(dialog()).toBeNull();
    expect(store().popoverOpen).toBe(false);
  });

  it('opens the popover when the menu request succeeds', async () => {
    await openHome();
    await openItemMenu(entryNamed('여행'), 0, 0);
    await press('검색 대상에 포함');

    expect(store().popoverOpen).toBe(true);
    expect(store().jobs[0]).toMatchObject({ rootPath: TRAVEL });
    expect(store().included.map((item) => item.path)).toEqual([PROJECT, TRAVEL]);
  });
});

describe('an include or refresh call without the embedding model', () => {
  const SIZE = '모델 2개(약 3.7GB)를 이 컴퓨터에 한 번 내려받아요.';

  beforeEach(() => {
    useUiStore.setState({ panelOpen: false });
    useModelStore.setState({ statuses: null, installFailed: false });
  });

  it('asks to download the models in a notice titled with the menu item, without a job', async () => {
    await openHome();
    vi.spyOn(api.searchScope, 'include').mockImplementation(() => fail('model-not-installed'));
    await openItemMenu(entryNamed('여행'), 0, 0);
    await press('검색 대상에 포함');

    expect(dialog()).toMatchObject({
      kind: 'notice',
      title: '검색 대상에 포함',
      text: ['검색 모델을 내려받은 뒤에 검색 대상에 포함할 수 있어요.', SIZE],
      action: { label: '모델 내려받기' },
    });
    expect(store().popoverOpen).toBe(false);
    expect(store().jobs).toEqual([]);
  });

  it('says 새로 고칠 수 있어요 for a refresh', async () => {
    vi.spyOn(api.searchScope, 'refresh').mockImplementation(() => fail('model-not-installed'));
    await openAreaMenu(0, 0);
    await press('검색 대상 새로 고침');

    expect(dialog()).toMatchObject({
      kind: 'notice',
      title: '검색 대상 새로 고침',
      text: ['검색 모델을 내려받은 뒤에 검색 대상을 새로 고칠 수 있어요.', SIZE],
      action: { label: '모델 내려받기' },
    });
  });

  it('opens the panel and starts the download with 모델 내려받기', async () => {
    vi.spyOn(api.searchScope, 'refresh').mockImplementation(() => fail('model-not-installed'));
    const install = vi.spyOn(api.models, 'install');
    await store().refresh();
    const request = dialog();
    if (request?.kind !== 'notice') throw new Error('no notice');

    request.action?.run();
    expect(useUiStore.getState().panelOpen).toBe(true);
    expect(install).toHaveBeenCalledTimes(1);

    // A panel already open stays open.
    request.action?.run();
    expect(useUiStore.getState().panelOpen).toBe(true);
  });

  it('puts the install failure in the panel notice, since the notice is already closed', async () => {
    vi.spyOn(api.searchScope, 'refresh').mockImplementation(() => fail('model-not-installed'));
    vi.spyOn(api.models, 'install').mockImplementation(() => fail('internal'));
    await store().refresh();
    const request = dialog();
    if (request?.kind !== 'notice') throw new Error('no notice');

    request.action?.run();
    await vi.advanceTimersByTimeAsync(0);
    expect(useModelStore.getState().installFailed).toBe(true);
  });
});

describe('a failed exclude call', () => {
  it('shows the text under the dialog text, keeps the dialog, and retries on confirm', async () => {
    const exclude = vi
      .spyOn(api.searchScope, 'exclude')
      .mockImplementationOnce(() => fail('internal'));

    await openItemMenu(entryNamed('CLAUDE.md'), 0, 0);
    await press('검색 대상에서 제거');
    const request = dialog();
    if (request?.kind !== 'confirm') throw new Error('no confirm dialog');
    expect(request.title).toBe('검색 대상에서 제거');

    await expect(request.submit(null)).resolves.toBe('검색 대상에서 제거하지 못했어요.');
    expect(store().included).toEqual([{ path: PROJECT, excludedPaths: [] }]);

    await expect(request.submit(null)).resolves.toBeNull();
    expect(exclude).toHaveBeenCalledTimes(2);
    expect(store().included).toEqual([{ path: PROJECT, excludedPaths: [`${PROJECT}/CLAUDE.md`] }]);
  });

  it('shows no text when cancelled, and the internal text for a code the table has no row for', async () => {
    vi.spyOn(api.searchScope, 'exclude')
      .mockImplementationOnce(() => fail('cancelled'))
      .mockImplementationOnce(() => fail('access-denied'));
    store().confirmExclude({ path: PROJECT, name: 'ai-finder', kind: 'folder' });
    const request = dialog();
    if (request?.kind !== 'confirm') throw new Error('no confirm dialog');

    await expect(request.submit(null)).resolves.toBe('');
    await expect(request.submit(null)).resolves.toBe('검색 대상에서 제거하지 못했어요.');
  });
});

describe('a job that failed', () => {
  function failedJob(): IndexJob {
    return {
      id: 'job-9',
      rootPath: TRAVEL,
      status: 'running',
      total: 3,
      done: 1,
      currentPath: `${TRAVEL}/여행 준비물.txt`,
      removed: 0,
      other: 1,
      skipped: [],
    };
  }

  it('shows 실패 and the previous scope in its card, with no cancel × and no message', () => {
    useSearchScopeStore.setState({
      jobs: [failedJob()],
      included: [{ path: PROJECT, excludedPaths: [] }],
      popoverOpen: true,
    });
    store().receive({ type: 'failed', jobId: 'job-9', message: 'worker stopped' });

    const html = renderToStaticMarkup(
      createElement(JobCards, { jobs: store().jobs, homePath: HOME }),
    );
    expect(html).toContain('<strong>여행</strong>');
    expect(html).toContain('홈 › 여행');
    expect(html).toContain('<div class="job failed">');
    expect(html).toContain('<span class="job-state">실패</span>');
    expect(html).toContain('반영하지 못했어요. 이전 검색 대상 상태를 그대로 써요.');
    expect(html).toContain('aria-valuenow="0"');
    expect(html).not.toContain('반영 취소');
    expect(html).not.toContain('다시 시도');
    expect(html).not.toContain('worker stopped');
  });

  it('keeps ended jobs in the list, newest first', () => {
    useSearchScopeStore.setState({
      jobs: [
        { ...failedJob(), id: 'job-3', status: 'failed' },
        { ...failedJob(), id: 'job-2', status: 'cancelled', rootPath: null },
        { ...failedJob(), id: 'job-1', status: 'done' },
      ],
      included: [{ path: PROJECT, excludedPaths: [] }],
      popoverOpen: true,
    });

    const html = renderToStaticMarkup(
      createElement(JobCards, { jobs: store().jobs, homePath: HOME }),
    );
    const order = ['job failed', 'job cancelled', 'job done'].map((name) => html.indexOf(name));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain('<strong>검색 대상 새로 고침</strong>');
  });
});

describe('the item menu while a job runs', () => {
  it('shows the disabled 검색 대상에 포함하는 중… on items the job will process', async () => {
    await openHome();
    await store().include(TRAVEL, { title: '검색 대상에 포함', reveal: false });

    await openItemMenu(entryNamed('여행'), 0, 0);
    expect(menuItems()).toContainEqual([BUSY_LABEL, false, BUSY_HINT]);
    expect(menuItems().map(([label]) => label)).not.toContain('검색 대상에서 제거');

    await openItemMenu(entryNamed('ai-finder'), 0, 0);
    expect(menuItems()).toContainEqual(['검색 대상에 포함', true, undefined]);

    await vi.advanceTimersByTimeAsync(3000);
    await openItemMenu(entryNamed('여행'), 0, 0);
    expect(menuItems()).toContainEqual(['검색 대상에 포함', true, undefined]);
  });
});

describe('the large folder confirmation', () => {
  it('asks with the document count, and cancelling it cancels the job', async () => {
    await store().include('/홈/자료 보관함', { title: '검색 대상에 포함', reveal: true });
    await vi.advanceTimersByTimeAsync(400);

    const request = dialog();
    if (request?.kind !== 'confirm') throw new Error('no confirm dialog');
    expect(request).toMatchObject({
      title: '문서 2,400개를 검색 대상에 포함할까요?',
      text: '‘자료 보관함’ 폴더와 하위 폴더에서 찾은 TXT, Markdown, PDF 문서예요. 포함하면 본문을 읽어 답변 근거로 써요.',
      okLabel: '포함',
      labelled: true,
    });
    expect(store().jobs[0]?.status).toBe('awaiting-confirmation');

    useMenuStore.getState().closeDialog();
    request.cancelled?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(store().jobs[0]?.status).toBe('cancelled');
    expect(store().included.map((item) => item.path)).toEqual([PROJECT]);
  });

  it('asks at the start for a job that was already waiting', async () => {
    await store().include('/홈/자료 보관함', { title: '검색 대상에 포함', reveal: true });
    await vi.advanceTimersByTimeAsync(400);
    useMenuStore.setState({ dialog: null });

    unsubscribe();
    unsubscribe = store().start();
    await vi.advanceTimersByTimeAsync(0);

    expect(dialog()).toMatchObject({
      kind: 'confirm',
      title: '문서 2,400개를 검색 대상에 포함할까요?',
    });
  });

  it('closes when the job is cancelled from the popover', async () => {
    await store().include('/홈/자료 보관함', { title: '검색 대상에 포함', reveal: true });
    await vi.advanceTimersByTimeAsync(400);
    const job = store().jobs[0];
    if (!job) throw new Error('no job');

    await store().cancelJob(job.id);

    expect(dialog()).toBeNull();
  });
});

describe('the panel notice', () => {
  const scope = (mark: Parameters<typeof noticeContent>[1]['mark']) => ({
    jobs: store().jobs,
    included: store().included,
    loaded: store().loaded,
    places: useBrowserStore.getState().places,
    mark,
  });

  it('offers 검색 대상에 포함 for a folder outside the scope once its mark is known', () => {
    expect(noticeContent(TRAVEL, scope(undefined))).toBeNull();
    expect(noticeContent(TRAVEL, scope(null))).toEqual({ kind: 'prompt' });
    // Nothing for a folder in the scope, one with searchable items inside, or the trash.
    expect(noticeContent(PROJECT, scope({ state: 'indexed' }))).toBeNull();
    expect(noticeContent(HOME, scope({ state: 'indexed' }))).toBeNull();
    expect(noticeContent('/휴지통', scope(null))).toBeNull();
  });

  it('shows the progress of a job on the folder, and the button does not open the popover', async () => {
    await store().include(TRAVEL, { title: '검색 대상에 포함', reveal: false });

    expect(noticeContent(TRAVEL, scope(null))).toMatchObject({
      kind: 'progress',
      job: { rootPath: TRAVEL },
    });
    expect(noticeContent(`${TRAVEL}/사진`, scope(null))?.kind).toBe('progress');
    expect(store().popoverOpen).toBe(false);
  });
});

describe('a failed 포함 in the large folder confirmation', () => {
  /** Includes the large folder and returns its confirmation, which the mock asks after 400ms. */
  async function confirmation() {
    await store().include('/홈/자료 보관함', { title: '검색 대상에 포함', reveal: true });
    await vi.advanceTimersByTimeAsync(400);
    const request = dialog();
    if (request?.kind !== 'confirm') throw new Error('no confirm dialog');
    return request;
  }

  it('keeps the dialog with the internal text and retries on 포함', async () => {
    const request = await confirmation();
    const confirmJob = vi
      .spyOn(api.searchScope, 'confirmJob')
      .mockImplementationOnce(() => fail('internal'));

    await expect(request.submit(null)).resolves.toBe('검색 대상에 포함하지 못했어요.');
    expect(store().jobs[0]?.status).toBe('awaiting-confirmation');

    await expect(request.submit(null)).resolves.toBeNull();
    expect(confirmJob).toHaveBeenCalledTimes(2);
    expect(store().jobs[0]?.status).toBe('running');
  });

  it('uses the internal text for invalid-input and other codes, and warns for invalid-input', async () => {
    const request = await confirmation();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(api.searchScope, 'confirmJob')
      .mockImplementationOnce(() => fail('invalid-input'))
      .mockImplementationOnce(() => fail('access-denied'));

    await expect(request.submit(null)).resolves.toBe('검색 대상에 포함하지 못했어요.');
    expect(warn).toHaveBeenCalledWith('searchScope.confirmJob:', 'invalid-input from main');
    await expect(request.submit(null)).resolves.toBe('검색 대상에 포함하지 못했어요.');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('closes without a text and reads the jobs again when cancelled', async () => {
    const request = await confirmation();
    vi.spyOn(api.searchScope, 'confirmJob').mockImplementationOnce(() => fail('cancelled'));
    const jobs = vi.spyOn(api.searchScope, 'jobs');
    const cancelJob = vi.spyOn(api.searchScope, 'cancelJob');

    await expect(request.submit(null)).resolves.toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    expect(jobs).toHaveBeenCalledTimes(1);
    expect(cancelJob).not.toHaveBeenCalled();
  });

  it('shows the not-found text, and 취소 closes and reads the jobs again even if cancelling fails', async () => {
    const request = await confirmation();
    vi.spyOn(api.searchScope, 'confirmJob').mockImplementationOnce(() => fail('not-found'));
    const cancelJob = vi
      .spyOn(api.searchScope, 'cancelJob')
      .mockImplementationOnce(() => fail('not-found'));
    const jobs = vi.spyOn(api.searchScope, 'jobs');

    await expect(request.submit(null)).resolves.toBe(
      '이 작업을 찾을 수 없어요. 취소한 뒤 다시 검색 대상에 포함해 주세요.',
    );
    expect(jobs).not.toHaveBeenCalled();

    // 취소 as the dialog does it: it closes, then runs `cancelled`.
    useMenuStore.getState().closeDialog();
    request.cancelled?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(cancelJob).toHaveBeenCalledTimes(1);
    expect(jobs).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
  });

  it('cancels without reading the jobs again after a failure other than not-found', async () => {
    const request = await confirmation();
    vi.spyOn(api.searchScope, 'confirmJob').mockImplementationOnce(() => fail('internal'));
    const jobs = vi.spyOn(api.searchScope, 'jobs');

    await request.submit(null);
    useMenuStore.getState().closeDialog();
    request.cancelled?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(store().jobs[0]?.status).toBe('cancelled');
    expect(jobs).not.toHaveBeenCalled();
  });
});

describe('included items in the trash', () => {
  const TRASH = '/휴지통';
  const places = () => useBrowserStore.getState().places;

  it('leaves out included items and excluded paths in the trash', () => {
    expect(places().some((place) => place.role === 'trash' && place.path === TRASH)).toBe(true);
    const included = [
      { path: PROJECT, excludedPaths: [`${PROJECT}/CLAUDE.md`] },
      { path: `${TRASH}/옛 메모`, excludedPaths: [`${TRASH}/옛 메모/a.txt`] },
      { path: HOME, excludedPaths: [`${TRASH}/b.txt`, TRAVEL] },
    ];

    expect(visibleIncluded(included, places())).toEqual([
      { path: PROJECT, excludedPaths: [`${PROJECT}/CLAUDE.md`] },
      { path: HOME, excludedPaths: [TRAVEL] },
    ]);
  });

  it('leaves out nothing without a trash place, as on Windows', () => {
    const windows: SidebarPlace[] = places().filter((place) => place.role !== 'trash');
    const included = [{ path: `${TRASH}/옛 메모`, excludedPaths: [`${TRASH}/옛 메모/a.txt`] }];

    expect(visibleIncluded(included, windows)).toEqual(included);
  });

  it('lists only the items outside the trash in the popover', () => {
    const included = [
      { path: PROJECT, excludedPaths: [] },
      { path: `${TRASH}/옛 메모`, excludedPaths: [] },
    ];

    const html = renderToStaticMarkup(
      createElement(IncludedList, { included, places: places(), homePath: HOME }),
    );
    expect(html).toContain('ai-finder');
    expect(html).not.toContain('옛 메모');
  });

  it('hides the status button and keeps the popover shut when every included item is in the trash', async () => {
    vi.spyOn(api.searchScope, 'includedItems').mockImplementation(() =>
      Promise.resolve({ ok: true, value: [{ path: `${TRASH}/옛 메모`, excludedPaths: [] }] }),
    );
    store().openPopover();
    expect(store().popoverOpen).toBe(true);

    // The next read of the included items finds only the one in the trash.
    store().receive({ type: 'cancelled', jobId: 'job-none' });
    await vi.advanceTimersByTimeAsync(0);

    expect(store().included).toHaveLength(1);
    expect(store().popoverOpen).toBe(false);
    store().openPopover();
    expect(store().popoverOpen).toBe(false);
    // ActivityButton hides itself by the same list.
    expect(visibleIncluded(store().included, places())).toEqual([]);
  });
});
