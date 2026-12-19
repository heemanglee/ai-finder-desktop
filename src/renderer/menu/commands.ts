import type { FileEntry } from '../../shared/files';
import type { ApiError, Result } from '../../shared/result';
import { offersSettings } from '../access-settings';
import { aiFinder } from '../api';
import { pathSteps } from '../format';
import { useBrowserStore } from '../store/browser-store';
import { useMenuStore, type SettingsLine } from '../store/menu-store';
import { useSearchScopeStore } from '../store/search-scope-store';
import { useUiStore } from '../store/ui-store';
import { useViewStore } from '../store/view-store';
import { focusItem } from '../views/focus-item';
import { isLive, jobCovers } from '../search-scope/jobs';
import {
  dialogFailure,
  noticeFailure,
  OPERATION_TITLE,
  type DialogOperation,
  type NoticeOperation,
} from './failure-text';
import { areaMenu, isInTrash, itemMenu } from './menu-model';
import {
  searchScopeAreaGroup,
  searchScopeItemGroup,
  type SearchScopeActions,
} from './search-scope-menu';
import { showFailureNotice } from './failure-notice';
import { transferDestinations } from './transfer-destinations';

// What the right-click menus and their dialogs do, through the preload API.
// After a change the folders on screen are read again, so the list shows the
// result even before main reports the change of the open folder.

/** The name of a new folder before the user types one, as in the prototype. */
const NEW_FOLDER_NAME = '이름 없는 폴더';

/** Runs a preload call. A call main has no handler for rejects, which counts as `internal`. */
async function settle<T>(call: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await call();
  } catch (error) {
    const failure: ApiError = { code: 'internal', message: String(error) };
    return { ok: false, error: failure };
  }
}

/** The folder that holds `path`, or null at the top. */
function parentOf(path: string): string | null {
  return pathSteps(path).at(-2)?.path ?? null;
}

/**
 * Reads again the folders on screen that `folders` names: the open folder,
 * and folders expanded in the list. Then selects `select` if given.
 */
async function showChanges(folders: (string | null)[], select?: string): Promise<void> {
  const browser = useBrowserStore.getState();
  const current = browser.view?.folder.path;
  const view = useViewStore.getState();
  await Promise.all(
    folders.map(async (folder) => {
      if (folder === null) return;
      if (folder === current) await browser.openFolder(current);
      else if (folder in view.expanded) await view.setExpanded({ path: folder }, true);
    }),
  );
  if (select !== undefined) {
    useViewStore.getState().select(select);
    focusItem(select);
  }
}

/**
 * Reads again the folder on screen that holds `path`: after the editor saved
 * the file, or found it gone.
 */
export async function showChangesAround(path: string): Promise<void> {
  await showChanges([parentOf(path)]);
}

/**
 * Turns a dialog operation's failure into what the dialog does: a message under
 * the field (the dialog stays open), or null to close it after reading
 * `refresh` again or showing a notice.
 */
async function dialogFailed(
  operation: DialogOperation,
  error: ApiError,
  refresh: (string | null)[],
): Promise<string | SettingsLine | null> {
  const failure = dialogFailure(operation, error.code);
  if (failure.kind === 'field') {
    // The field cannot hold a button, so a permission failure on macOS shows as a line in the dialog.
    return offersSettings(error.code, aiFinder().platform)
      ? { text: failure.text, settings: true }
      : failure.text;
  }
  if (failure.kind === 'refresh') await showChanges(refresh);
  else showFailureNotice(OPERATION_TITLE[operation], failure.text, error.code);
  return null;
}

/** Shows the failure of an operation without a dialog, and reads `refresh` again when the table says so. */
function noticeFailed(operation: NoticeOperation, error: ApiError, refresh: string | null): void {
  const failure = noticeFailure(operation, error.code);
  const reread = () => void showChanges([refresh]);
  if (failure.text === null) {
    if (failure.refresh) reread();
    return;
  }
  showFailureNotice(
    OPERATION_TITLE[operation],
    failure.text,
    error.code,
    failure.refresh ? reread : undefined,
  );
}

function renameDialog(entry: FileEntry): void {
  const parent = parentOf(entry.path);
  useMenuStore.getState().showDialog({
    kind: 'name',
    title: '이름 변경',
    value: entry.name,
    submit: async (name) => {
      const result = await settle(() => aiFinder().files.rename(entry.path, name));
      if (!result.ok) return dialogFailed('rename', result.error, [parent]);
      await showChanges([parent], result.value.path);
      await useSearchScopeStore.getState().reloadIncluded();
      return null;
    },
  });
}

function newFolderDialog(folder: string): void {
  useMenuStore.getState().showDialog({
    kind: 'name',
    title: '새 폴더',
    value: NEW_FOLDER_NAME,
    submit: async (name) => {
      const result = await settle(() => aiFinder().files.createFolder(folder, name));
      if (!result.ok) return dialogFailed('newFolder', result.error, [folder]);
      await showChanges([folder], result.value.path);
      return null;
    },
  });
}

/**
 * Gathers the folders to offer, then opens the copy or move dialog. With no
 * folder to offer it opens nothing, as the prototype does.
 */
async function transferDialog(entry: FileEntry, copy: boolean): Promise<void> {
  const browser = useBrowserStore.getState();
  const view = browser.view;
  const options = await transferDestinations({
    entry,
    copy,
    places: browser.places,
    openFolder: view ? { path: view.folder.path, entries: view.entries } : null,
    listFolder: (path) => settle(() => aiFinder().files.listFolder(path)),
  });
  if (!options.length) return;
  const source = parentOf(entry.path);
  const operation = copy ? 'copy' : 'move';
  useMenuStore.getState().showDialog({
    kind: 'folder',
    title: copy ? '복사할 위치' : '이동할 위치',
    options,
    submit: async (destination) => {
      const request = { sources: [entry.path], destinationFolder: destination };
      const files = aiFinder().files;
      const result = await settle(() => (copy ? files.copy(request) : files.move(request)));
      if (!result.ok) return dialogFailed(operation, result.error, []);
      await showChanges([source, destination]);
      // A move changes the paths of included items inside it. A copy adds new paths only.
      if (!copy) await useSearchScopeStore.getState().reloadIncluded();
      return null;
    },
  });
}

async function moveToTrash(entry: FileEntry): Promise<void> {
  const parent = parentOf(entry.path);
  const result = await settle(() => aiFinder().files.trash([entry.path]));
  if (!result.ok) {
    noticeFailed('trash', result.error, parent);
    return;
  }
  await showChanges([parent]);
  // An included item in the trash leaves the button and the popover (prototype `includedItems`).
  await useSearchScopeStore.getState().reloadIncluded();
}

async function openWithDefaultApp(entry: FileEntry): Promise<void> {
  const result = await settle(() => aiFinder().files.openWithDefaultApp(entry.path));
  if (!result.ok) noticeFailed('openWithDefaultApp', result.error, parentOf(entry.path));
}

/**
 * The search scope items of the menus. A request from a menu opens the popover
 * (screen contract "반영 상태 표시"), and a failed call shows a notice titled
 * with the menu item's name instead.
 */
function searchScopeActions(includeTitle: string): SearchScopeActions {
  const scope = useSearchScopeStore.getState();
  return {
    include: (path) => void scope.include(path, { title: includeTitle, reveal: true }),
    exclude: (entry) => {
      scope.confirmExclude(entry);
    },
    refresh: () => void scope.refresh(),
  };
}

/**
 * The included items and the jobs, read again for the menu. The included items
 * go into the store too, so the button and the popover show what the menu uses.
 */
async function searchScope() {
  const api = aiFinder().searchScope;
  const [included, jobs] = await Promise.all([
    settle(() => api.includedItems()),
    settle(() => api.jobs()),
  ]);
  if (included.ok) useSearchScopeStore.getState().setIncluded(included.value);
  return {
    included: included.ok ? included.value : useSearchScopeStore.getState().included,
    jobs: jobs.ok ? jobs.value : useSearchScopeStore.getState().jobs,
  };
}

/**
 * Right-click on an item: selects it alone, then opens its menu at the pointer
 * (screen contract "우클릭").
 */
export async function openItemMenu(entry: FileEntry, x: number, y: number): Promise<void> {
  useViewStore.getState().select(entry.path);
  focusItem(entry.path);
  const { included, jobs } = await searchScope();
  const inTrash = isInTrash(entry.path, useBrowserStore.getState().places);
  const busy = jobs.some((job) => isLive(job) && jobCovers(job, entry.path, included));
  const groups = itemMenu(
    entry,
    inTrash,
    {
      open: () => {
        useViewStore.getState().open(entry);
      },
      quickLook: () => {
        useUiStore.getState().openDocument({ path: entry.path, mode: 'quicklook', entry });
      },
      openWithDefaultApp: () => {
        void openWithDefaultApp(entry);
      },
      rename: () => {
        renameDialog(entry);
      },
      copy: () => {
        void transferDialog(entry, true);
      },
      move: () => {
        void transferDialog(entry, false);
      },
      moveToTrash: () => {
        void moveToTrash(entry);
      },
    },
    searchScopeItemGroup(
      entry,
      { inTrash, included, busy },
      searchScopeActions('검색 대상에 포함'),
    ),
  );
  useMenuStore.getState().showMenu({ x, y, groups });
}

/** Right-click on the empty area of the file view: clears the selection and opens the folder's menu. */
export async function openAreaMenu(x: number, y: number): Promise<void> {
  const browser = useBrowserStore.getState();
  const folder = browser.view?.folder.path;
  if (folder === undefined) return;
  useViewStore.getState().clearSelection();
  const { included } = await searchScope();
  const inTrash = isInTrash(folder, browser.places);
  const groups = areaMenu(
    {
      newFolder: () => {
        newFolderDialog(folder);
      },
    },
    searchScopeAreaGroup(
      folder,
      { inTrash, included },
      searchScopeActions('이 폴더를 검색 대상에 포함'),
    ),
  );
  useMenuStore.getState().showMenu({ x, y, groups });
}
