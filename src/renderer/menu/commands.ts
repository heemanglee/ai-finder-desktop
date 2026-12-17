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
import { areaMenu, isInTrash, itemMenu } from './menu-model';
import {
  searchScopeAreaGroup,
  searchScopeItemGroup,
  type SearchScopeActions,
} from './search-scope-menu';

// What the right-click menus and their dialogs do, through the preload API.
// After a change the folders on screen are read again, so the list shows the
// result even before main reports the change of the open folder.

/** The name of a new folder before the user types one, as in the prototype. */
const NEW_FOLDER_NAME = '이름 없는 폴더';
/** Shown on the name field for `already-exists` and `invalid-name` (prototype `nameDialog`). */
const NAME_ERROR = '중복되지 않는 유효한 이름을 입력하세요.';
/** Shown on the folder field when a move finds the same name there (preload API "복사할 때 이름이 겹치면"). */
const MOVE_NAME_TAKEN = '같은 이름의 항목이 있습니다.';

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

/** Turns a name operation's failure into the field message, or null to close the dialog. */
async function nameFailure(error: ApiError, refresh: (string | null)[]): Promise<string | null> {
  if (error.code === 'already-exists' || error.code === 'invalid-name') return NAME_ERROR;
  // The item or folder is gone: close and show the list as it is now.
  if (error.code === 'not-found') {
    await showChanges(refresh);
    return null;
  }
  // Other failures keep the dialog open without a message. Their text is not decided yet.
  return '';
}

function renameDialog(entry: FileEntry): void {
  const parent = parentOf(entry.path);
  useMenuStore.getState().showDialog({
    kind: 'name',
    title: '이름 변경',
    value: entry.name,
    submit: async (name) => {
      const result = await settle(() => aiFinder().files.rename(entry.path, name));
      if (!result.ok) return nameFailure(result.error, [parent]);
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
      if (!result.ok) return nameFailure(result.error, [folder]);
      await showChanges([folder], result.value.path);
      return null;
    },
  });
}

/**
 * The folders an item can be copied or moved to, labelled with their whole
 * path joined by ` / `. Which folders to offer in the real app is not decided
 * yet (AIF-20 report), so none are offered and the dialog does not open, as
 * the prototype does when it has no folder to offer.
 */
function transferDestinations(): { path: string; label: string }[] {
  return [];
}

function transferDialog(entry: FileEntry, copy: boolean): void {
  const options = transferDestinations();
  if (!options.length) return;
  const source = parentOf(entry.path);
  useMenuStore.getState().showDialog({
    kind: 'folder',
    title: copy ? '복사할 위치' : '이동할 위치',
    options,
    submit: async (destination) => {
      const request = { sources: [entry.path], destinationFolder: destination };
      const files = aiFinder().files;
      const result = await settle(() => (copy ? files.copy(request) : files.move(request)));
      if (!result.ok) {
        if (result.error.code === 'already-exists') return MOVE_NAME_TAKEN;
        if (result.error.code === 'not-found') {
          await showChanges([source, destination]);
          return null;
        }
        return '';
      }
      await showChanges([source, destination]);
      return null;
    },
  });
}

async function moveToTrash(entry: FileEntry): Promise<void> {
  await settle(() => aiFinder().files.trash([entry.path]));
  // The list is read again whether or not it worked: a failure is most often an item already gone.
  await showChanges([parentOf(entry.path)]);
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
        void settle(() => aiFinder().files.openWithDefaultApp(entry.path));
      },
      rename: () => {
        renameDialog(entry);
      },
      copy: () => {
        transferDialog(entry, true);
      },
      move: () => {
        transferDialog(entry, false);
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
