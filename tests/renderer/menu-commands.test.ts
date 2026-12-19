import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../../src/preload/mock';
import { openItemMenu } from '../../src/renderer/menu/commands';
import { useBrowserStore } from '../../src/renderer/store/browser-store';
import { useMenuStore } from '../../src/renderer/store/menu-store';
import { useSearchScopeStore } from '../../src/renderer/store/search-scope-store';
import type { AiFinderApi } from '../../src/shared/api';
import type { FileEntry } from '../../src/shared/files';
import type { ApiErrorCode, Result } from '../../src/shared/result';

// The menu commands with the mock preload, failing on purpose, to see which
// dialog or notice each failure leaves (MVP spec "파일 작업 화면", AIF-20).

const ACCESS_HELP =
  'macOS가 막은 항목이라면 시스템 설정의 ‘전체 디스크 접근 권한’에서 AI Finder를 켜 주세요.';

const fail = (code: ApiErrorCode): Promise<Result<never>> =>
  Promise.resolve({ ok: false, error: { code, message: code } });

let api: AiFinderApi;

beforeEach(async () => {
  api = createMockApi();
  vi.stubGlobal('window', { aiFinder: api });
  vi.stubGlobal('document', { querySelector: () => null });
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  await useBrowserStore.getState().start();
  useMenuStore.setState({ menu: null, dialog: null });
  useSearchScopeStore.setState({ included: [], loaded: false, popoverOpen: false });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function entryNamed(name: string): FileEntry {
  const found = useBrowserStore.getState().view?.entries.find((item) => item.name === name);
  if (!found) throw new Error(`no ${name}`);
  return found;
}

/** Right-clicks `name` and presses the menu item `label`, then lets its preload calls finish. */
async function press(name: string, label: string): Promise<void> {
  await openItemMenu(entryNamed(name), 0, 0);
  const item = useMenuStore
    .getState()
    .menu?.groups.flat()
    .find((candidate) => candidate.label === label);
  if (!item?.action) throw new Error(`no ${label}`);
  // As ContextMenu does on a click.
  useMenuStore.getState().closeMenu();
  item.action();
  // The copy and move dialogs open after the folders are read.
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const dialog = () => useMenuStore.getState().dialog;

describe('copy and move', () => {
  it('opens the move dialog with the gathered folders, 홈 first', async () => {
    await press('CLAUDE.md', '이동');
    await vi.waitFor(() => {
      expect(dialog()?.kind).toBe('folder');
    });
    const request = dialog();
    if (request?.kind !== 'folder') throw new Error('no folder dialog');
    expect(request.title).toBe('이동할 위치');
    expect(request.options[0]).toEqual({ path: '/홈', label: '홈' });
    expect(request.options.some((option) => option.path === '/홈/ai-finder')).toBe(false);
  });

  it('moves the item and closes', async () => {
    await press('CLAUDE.md', '이동');
    await vi.waitFor(() => {
      expect(dialog()?.kind).toBe('folder');
    });
    const request = dialog();
    if (request?.kind !== 'folder') throw new Error('no folder dialog');

    await expect(request.submit('/홈/여행')).resolves.toBeNull();
    const moved = await api.files.listFolder('/홈/여행');
    expect(moved.ok && moved.value.entries.map((item) => item.name)).toContain('CLAUDE.md');
  });

  it('keeps the dialog open with the text and 설정 열기 when the copy is refused on macOS', async () => {
    api.files.copy = () => fail('access-denied');
    await press('CLAUDE.md', '복사');
    await vi.waitFor(() => {
      expect(dialog()?.kind).toBe('folder');
    });
    const request = dialog();
    if (request?.kind !== 'folder') throw new Error('no folder dialog');

    await expect(request.submit('/홈')).resolves.toEqual({
      text: '이 위치에서 작업할 수 있는 권한이 없어요.',
      settings: true,
    });
    expect(dialog()?.id).toBe(request.id);
  });

  it('keeps the text under the list without 설정 열기 on Windows', async () => {
    api = createMockApi({ platform: 'win32' });
    vi.stubGlobal('window', { aiFinder: api });
    await useBrowserStore.getState().start();
    api.files.copy = () => fail('access-denied');
    await press('CLAUDE.md', '복사');
    await vi.waitFor(() => {
      expect(dialog()?.kind).toBe('folder');
    });
    const request = dialog();
    if (request?.kind !== 'folder') throw new Error('no folder dialog');

    await expect(request.submit('/홈')).resolves.toBe('이 위치에서 작업할 수 있는 권한이 없어요.');
  });

  it('replaces the dialog with a notice titled 이동 when the item is gone', async () => {
    api.files.move = () => fail('not-found');
    await press('CLAUDE.md', '이동');
    await vi.waitFor(() => {
      expect(dialog()?.kind).toBe('folder');
    });
    const request = dialog();
    if (request?.kind !== 'folder') throw new Error('no folder dialog');

    await expect(request.submit('/홈')).resolves.toBeNull();
    expect(dialog()).toMatchObject({
      kind: 'notice',
      title: '이동',
      text: '항목이나 대상 폴더를 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.',
    });
  });
});

describe('rename', () => {
  it('shows the failure under the name field', async () => {
    api.files.rename = () => fail('internal');
    await press('CLAUDE.md', '이름 변경');
    const request = dialog();
    if (request?.kind !== 'name') throw new Error('no name dialog');

    await expect(request.submit('NEW.md')).resolves.toBe('이름을 바꾸지 못했어요.');
  });

  it('closes and reads the list again when the item is gone', async () => {
    api.files.rename = () => fail('not-found');
    const listFolder = vi.spyOn(api.files, 'listFolder');
    await press('CLAUDE.md', '이름 변경');
    const request = dialog();
    if (request?.kind !== 'name') throw new Error('no name dialog');

    await expect(request.submit('NEW.md')).resolves.toBeNull();
    expect(listFolder).toHaveBeenCalledWith('/홈/ai-finder');
  });
});

describe('operations without a dialog', () => {
  it('shows a notice titled 휴지통으로 이동 with the fix and 설정 열기 when the trash refuses on macOS', async () => {
    api.files.trash = () => fail('access-denied');
    const settings = vi.spyOn(api.system, 'openAccessSettings');
    await press('CLAUDE.md', '휴지통으로 이동');

    await vi.waitFor(() => {
      expect(dialog()).toMatchObject({
        kind: 'notice',
        title: '휴지통으로 이동',
        text: ['휴지통으로 이동할 수 있는 권한이 없어요.', ACCESS_HELP],
        action: { label: '설정 열기' },
      });
    });
    const request = dialog();
    if (request?.kind !== 'notice') throw new Error('no notice');
    request.action?.run();
    expect(settings).toHaveBeenCalledTimes(1);
  });

  it('shows the permission notice with only 닫기 on Windows', async () => {
    api = createMockApi({ platform: 'win32' });
    vi.stubGlobal('window', { aiFinder: api });
    await useBrowserStore.getState().start();
    api.files.trash = () => fail('access-denied');
    await press('CLAUDE.md', '휴지통으로 이동');

    await vi.waitFor(() => {
      expect(dialog()?.kind).toBe('notice');
    });
    const request = dialog();
    if (request?.kind !== 'notice') throw new Error('no notice');
    expect(request.text).toBe('휴지통으로 이동할 수 있는 권한이 없어요.');
    expect(request.action).toBeUndefined();
  });

  it('adds 설정 열기 to a refused 기본 앱으로 열기 on macOS', async () => {
    api.files.openWithDefaultApp = () => fail('access-denied');
    await press('CLAUDE.md', '기본 앱으로 열기');

    await vi.waitFor(() => {
      expect(dialog()).toMatchObject({
        kind: 'notice',
        title: '기본 앱으로 열기',
        text: ['이 파일을 열 수 있는 권한이 없어요.', ACCESS_HELP],
        action: { label: '설정 열기' },
      });
    });
  });

  it('shows no 설정 열기 for a failure other than access-denied', async () => {
    api.files.trash = () => fail('temporarily-unavailable');
    await press('CLAUDE.md', '휴지통으로 이동');

    await vi.waitFor(() => {
      expect(dialog()?.kind).toBe('notice');
    });
    const request = dialog();
    if (request?.kind !== 'notice') throw new Error('no notice');
    expect(request.text).toBe('지금은 휴지통으로 이동할 수 없어요.');
    expect(request.action).toBeUndefined();
  });

  it('reads the list again without a notice when the item is already gone', async () => {
    api.files.trash = () => fail('not-found');
    const listFolder = vi.spyOn(api.files, 'listFolder');
    await press('CLAUDE.md', '휴지통으로 이동');

    await vi.waitFor(() => {
      expect(listFolder).toHaveBeenCalledWith('/홈/ai-finder');
    });
    expect(dialog()).toBeNull();
  });

  it('shows nothing when the trash is cancelled', async () => {
    api.files.trash = () => fail('cancelled');
    const trash = vi.spyOn(api.files, 'trash');
    await press('CLAUDE.md', '휴지통으로 이동');

    await vi.waitFor(() => {
      expect(trash).toHaveBeenCalled();
    });
    expect(dialog()).toBeNull();
  });

  it('reads the list again once the not-found notice of 기본 앱으로 열기 closes', async () => {
    api.files.openWithDefaultApp = () => fail('not-found');
    const listFolder = vi.spyOn(api.files, 'listFolder');
    await press('CLAUDE.md', '기본 앱으로 열기');
    await vi.waitFor(() => {
      expect(dialog()).toMatchObject({
        kind: 'notice',
        title: '기본 앱으로 열기',
        text: '파일을 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.',
      });
    });
    const notice = dialog();
    if (notice?.kind !== 'notice') throw new Error('no notice');
    expect(listFolder).not.toHaveBeenCalled();

    notice.closed?.();
    await vi.waitFor(() => {
      expect(listFolder).toHaveBeenCalledWith('/홈/ai-finder');
    });
  });
});

describe('the included items after a file operation', () => {
  const includedPaths = () => useSearchScopeStore.getState().included.map((item) => item.path);

  beforeEach(async () => {
    // ai-finder is the included item of the sample. Its parent shows it as a row.
    await useBrowserStore.getState().openFolder('/홈');
  });

  it('puts the included items the item menu reads into the store', async () => {
    await openItemMenu(entryNamed('ai-finder'), 0, 0);
    expect(includedPaths()).toEqual(['/홈/ai-finder']);
  });

  it('keeps the store when the item menu cannot read the included items', async () => {
    useSearchScopeStore.setState({ included: [{ path: '/홈/before', excludedPaths: [] }] });
    api.searchScope.includedItems = () => fail('internal');
    await openItemMenu(entryNamed('ai-finder'), 0, 0);
    expect(includedPaths()).toEqual(['/홈/before']);
  });

  it('reads them again after 이름 변경, with the new path', async () => {
    await press('ai-finder', '이름 변경');
    const request = dialog();
    if (request?.kind !== 'name') throw new Error('no name dialog');

    await expect(request.submit('project')).resolves.toBeNull();
    expect(includedPaths()).toEqual(['/홈/project']);
  });

  it('reads them again after 이동, with the new path', async () => {
    await press('ai-finder', '이동');
    await vi.waitFor(() => {
      expect(dialog()?.kind).toBe('folder');
    });
    const request = dialog();
    if (request?.kind !== 'folder') throw new Error('no folder dialog');

    await expect(request.submit('/홈/여행')).resolves.toBeNull();
    expect(includedPaths()).toEqual(['/홈/여행/ai-finder']);
  });

  it('reads them again after 휴지통으로 이동, and the trashed item is not shown', async () => {
    useSearchScopeStore.setState({ popoverOpen: true });
    await press('ai-finder', '휴지통으로 이동');

    await vi.waitFor(() => {
      expect(includedPaths()).not.toEqual(['/홈/ai-finder']);
    });
    expect(includedPaths()).toHaveLength(1);
    expect(includedPaths()[0]).toMatch(/\/ai-finder$/);
    // Nothing left outside the trash: the popover closes.
    expect(useSearchScopeStore.getState().popoverOpen).toBe(false);
  });

  it('keeps the store when the read after the operation fails', async () => {
    await press('ai-finder', '이름 변경');
    const request = dialog();
    if (request?.kind !== 'name') throw new Error('no name dialog');
    api.searchScope.includedItems = () => fail('internal');

    await expect(request.submit('project')).resolves.toBeNull();
    expect(includedPaths()).toEqual(['/홈/ai-finder']);
  });
});
