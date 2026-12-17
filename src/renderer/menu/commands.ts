import type { FileEntry } from '../../shared/files';
import type { ApiError, Result } from '../../shared/result';
import type { IncludedItem } from '../../shared/search-scope';
import { aiFinder } from '../api';
import { pathSteps } from '../format';
import { useBrowserStore } from '../store/browser-store';
import { useMenuStore } from '../store/menu-store';
import { useUiStore } from '../store/ui-store';
import { useViewStore } from '../store/view-store';
import { focusItem } from '../views/focus-item';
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

/** Reads the open folder again, for the ✦ marks after a search scope change. */
async function showCurrentFolder(): Promise<void> {
  const current = useBrowserStore.getState().view?.folder.path;
  if (current !== undefined) await showChanges([current]);
}

/** Shows a failure notice with 닫기, titled with the menu item's name. */
function showNotice(title: string, text: string, closed?: () => void): void {
  useMenuStore.getState().showDialog({ kind: 'notice', title, text, closed });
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
): Promise<string | null> {
  const failure = dialogFailure(operation, error.code);
  if (failure.kind === 'field') return failure.text;
  if (failure.kind === 'refresh') await showChanges(refresh);
  else showNotice(OPERATION_TITLE[operation], failure.text);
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
  showNotice(OPERATION_TITLE[operation], failure.text, failure.refresh ? reread : undefined);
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
}

async function openWithDefaultApp(entry: FileEntry): Promise<void> {
  const result = await settle(() => aiFinder().files.openWithDefaultApp(entry.path));
  if (!result.ok) noticeFailed('openWithDefaultApp', result.error, parentOf(entry.path));
}

const searchScopeActions: SearchScopeActions = {
  include: (path) => {
    void settle(() => aiFinder().searchScope.include(path)).then(showCurrentFolder);
  },
  exclude: (entry) => {
    const text = `‘${entry.name}’${entry.kind === 'folder' ? '과 하위 항목의' : '의'} 본문을 더 이상 답변 근거로 쓰지 않아요. 파일 자체는 지우지 않아요.`;
    useMenuStore.getState().showDialog({
      kind: 'confirm',
      title: '검색 대상에서 제거',
      text,
      submit: async () => {
        await settle(() => aiFinder().searchScope.exclude(entry.path));
        await showCurrentFolder();
        return null;
      },
    });
  },
  refresh: () => {
    void settle(() => aiFinder().searchScope.refresh()).then(showCurrentFolder);
  },
};

/** The included items, for the menu to tell whether a path is in the search scope. */
async function includedItems(): Promise<IncludedItem[]> {
  const result = await settle(() => aiFinder().searchScope.includedItems());
  return result.ok ? result.value : [];
}

/**
 * Right-click on an item: selects it alone, then opens its menu at the pointer
 * (screen contract "우클릭").
 */
export async function openItemMenu(entry: FileEntry, x: number, y: number): Promise<void> {
  useViewStore.getState().select(entry.path);
  focusItem(entry.path);
  const included = await includedItems();
  const inTrash = isInTrash(entry.path, useBrowserStore.getState().places);
  const groups = itemMenu(
    entry,
    inTrash,
    {
      open: () => {
        useViewStore.getState().open(entry);
      },
      quickLook: () => {
        useUiStore.getState().openDocument({ path: entry.path, mode: 'quicklook' });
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
    searchScopeItemGroup(entry, { inTrash, included }, searchScopeActions),
  );
  useMenuStore.getState().showMenu({ x, y, groups });
}

/** Right-click on the empty area of the file view: clears the selection and opens the folder's menu. */
export async function openAreaMenu(x: number, y: number): Promise<void> {
  const browser = useBrowserStore.getState();
  const folder = browser.view?.folder.path;
  if (folder === undefined) return;
  useViewStore.getState().clearSelection();
  const included = await includedItems();
  const inTrash = isInTrash(folder, browser.places);
  const groups = areaMenu(
    {
      newFolder: () => {
        newFolderDialog(folder);
      },
    },
    searchScopeAreaGroup(folder, { inTrash, included }, searchScopeActions),
  );
  useMenuStore.getState().showMenu({ x, y, groups });
}
