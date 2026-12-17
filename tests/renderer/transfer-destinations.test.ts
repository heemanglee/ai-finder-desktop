import { describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../../src/preload/mock';
import { transferDestinations } from '../../src/renderer/menu/transfer-destinations';
import type { FileEntry, FileId, FolderListing, SidebarPlace } from '../../src/shared/files';
import type { Result } from '../../src/shared/result';

// The folders the copy and move dialogs offer (MVP spec "파일 작업 화면: 복사·이동 대상
// 폴더와 실패 문구", AIF-20).

const entry = (path: string, kind: FileEntry['kind'] = 'folder'): FileEntry => ({
  id: path as FileId,
  path,
  name: path.split(/[\\/]/).filter(Boolean).at(-1) ?? path,
  kind,
  size: 0,
  modifiedAt: '2026-12-06T00:00:00.000Z',
  hidden: false,
});

/** A fake disk: each folder path with the folders right inside it. Missing paths fail with `access-denied`. */
function disk(tree: Record<string, string[]>) {
  const listFolder = vi.fn((path: string): Promise<Result<FolderListing>> => {
    const children = tree[path];
    if (!children) {
      return Promise.resolve({ ok: false, error: { code: 'access-denied', message: path } });
    }
    return Promise.resolve({
      ok: true,
      value: { folder: entry(path), entries: children.map((child) => entry(child)) },
    });
  });
  return listFolder;
}

const home: SidebarPlace = { section: 'locations', name: '홈', path: '/Users/me', role: 'home' };
const documents: SidebarPlace = {
  section: 'favorites',
  name: '문서',
  path: '/Users/me/Documents',
  role: 'documents',
};
const trash: SidebarPlace = {
  section: 'locations',
  name: '휴지통',
  path: '/Users/me/.Trash',
  role: 'trash',
};

describe('transferDestinations with the mock preload', () => {
  it('starts with 홈 and leaves out the folder a move starts from (14-move-dialog)', async () => {
    const api = createMockApi();
    const places = await api.files.sidebarPlaces();
    const open = await api.files.listFolder('/홈/ai-finder');
    if (!places.ok || !open.ok) throw new Error('mock failed');
    const claude = open.value.entries.find((item) => item.name === 'CLAUDE.md');
    if (!claude) throw new Error('no CLAUDE.md');

    const options = await transferDestinations({
      entry: claude,
      copy: false,
      places: places.value,
      openFolder: { path: '/홈/ai-finder', entries: open.value.entries },
      listFolder: (path) => api.files.listFolder(path),
    });

    expect(options[0]).toEqual({ path: '/홈', label: '홈' });
    // Names sort as in the list's 이름 column: Korean before Latin.
    expect(options.map((option) => option.label)).toEqual([
      '홈',
      '홈 / 여행',
      '홈 / 여행 / 사진',
      '홈 / 자료 보관함',
      '홈 / ai-finder / desktop',
      '홈 / ai-finder / desktop / src',
      '홈 / ai-finder / desktop / src / main',
      '홈 / ai-finder / desktop / src / preload',
      '홈 / ai-finder / desktop / src / renderer',
      '홈 / ai-finder / desktop / src / shared',
      '홈 / ai-finder / desktop / src / workers',
      '홈 / ai-finder / desktop / tests',
      '홈 / ai-finder / docs',
      '홈 / ai-finder / docs / prototypes',
      '홈 / ai-finder / docs / prototypes / finder',
      '홈 / ai-finder / docs / superpowers',
      '홈 / ai-finder / docs / superpowers / specs',
    ]);
  });
});

describe('transferDestinations', () => {
  const tree = {
    '/Users/me': ['/Users/me/Documents', '/Users/me/Music', '/Users/me/Desktop'],
    '/Users/me/Documents': ['/Users/me/Documents/보고서', '/Users/me/Documents/계약'],
    '/Users/me/Documents/보고서': ['/Users/me/Documents/보고서/2026'],
    '/Users/me/Documents/보고서/2026': ['/Users/me/Documents/보고서/2026/12월'],
    '/Users/me/Documents/계약': [],
    '/Users/me/Desktop': ['/Users/me/Desktop/a'],
    '/Users/me/Desktop/a': ['/Users/me/Desktop/a/b'],
    '/Users/me/.Trash': ['/Users/me/.Trash/old'],
  };
  const file = entry('/Users/me/Desktop/memo.txt', 'file');

  it('takes each place with two levels under it, labelled from the shallowest place, in tree order', async () => {
    const listFolder = disk(tree);
    const options = await transferDestinations({
      entry: file,
      copy: true,
      places: [documents, home, trash],
      openFolder: null,
      listFolder,
    });

    expect(options.map((option) => option.label)).toEqual([
      '홈',
      '홈 / Desktop',
      '홈 / Desktop / a',
      '홈 / Documents',
      '홈 / Documents / 계약',
      '홈 / Documents / 보고서',
      // Two levels under the 문서 place, so three under 홈.
      '홈 / Documents / 보고서 / 2026',
      '홈 / Music',
    ]);
    // 홈 / Desktop / a / b is three levels under 홈 and in no other place.
    expect(options.some((option) => option.path === '/Users/me/Desktop/a/b')).toBe(false);
    // Each folder is read once even when two places reach it.
    const reads = listFolder.mock.calls.map(([path]) => path);
    expect(reads).toHaveLength(new Set(reads).size);
  });

  it('leaves out the trash and everything in it', async () => {
    const options = await transferDestinations({
      entry: file,
      copy: true,
      places: [home, trash],
      openFolder: { path: '/Users/me/.Trash', entries: [entry('/Users/me/.Trash/old')] },
      listFolder: disk({ ...tree, '/Users/me': [...tree['/Users/me'], '/Users/me/.Trash'] }),
    });

    expect(options.some((option) => option.path.startsWith('/Users/me/.Trash'))).toBe(false);
  });

  it('leaves out the item and the folders inside it', async () => {
    const options = await transferDestinations({
      entry: entry('/Users/me/Documents'),
      copy: true,
      places: [home, documents],
      openFolder: null,
      listFolder: disk(tree),
    });

    expect(options.map((option) => option.label)).toEqual([
      '홈',
      '홈 / Desktop',
      '홈 / Desktop / a',
      '홈 / Music',
    ]);
  });

  it('offers the folder a copy starts from but not the one a move starts from', async () => {
    const request = { entry: file, places: [home], openFolder: null, listFolder: disk(tree) };
    const copy = await transferDestinations({ ...request, copy: true });
    const move = await transferDestinations({ ...request, copy: false });

    expect(copy.some((option) => option.path === '/Users/me/Desktop')).toBe(true);
    expect(move.some((option) => option.path === '/Users/me/Desktop')).toBe(false);
  });

  it('keeps a folder that cannot be read and skips the folders under it', async () => {
    const options = await transferDestinations({
      entry: file,
      copy: true,
      places: [home],
      openFolder: null,
      listFolder: disk({ ...tree, '/Users/me/Documents': undefined as unknown as string[] }),
    });

    expect(options.map((option) => option.label)).toEqual([
      '홈',
      '홈 / Desktop',
      '홈 / Desktop / a',
      '홈 / Documents',
      '홈 / Music',
    ]);
  });

  it('adds the folders that hold the open folder and the ones right inside it, past the levels and the limit', async () => {
    const open = '/Users/me/Documents/보고서/2026/12월';
    const options = await transferDestinations({
      entry: file,
      copy: true,
      places: [home],
      openFolder: {
        path: open,
        entries: [entry(`${open}/초안`), entry(`${open}/표.xlsx`, 'file')],
      },
      listFolder: disk(tree),
      limit: 2,
    });

    expect(options.map((option) => option.label)).toEqual([
      '홈',
      '홈 / Desktop',
      '홈 / Documents',
      '홈 / Documents / 보고서',
      '홈 / Documents / 보고서 / 2026',
      '홈 / Documents / 보고서 / 2026 / 12월',
      '홈 / Documents / 보고서 / 2026 / 12월 / 초안',
    ]);
  });

  it('stops reading the places once the limit is reached', async () => {
    const listFolder = disk(tree);
    const options = await transferDestinations({
      entry: file,
      copy: true,
      places: [home],
      openFolder: null,
      listFolder,
      limit: 3,
    });

    expect(options).toHaveLength(3);
    // 홈 and its three folders fill the limit, so no folder under them is read.
    expect(listFolder).toHaveBeenCalledTimes(1);
  });

  it('names a folder outside every place from the top step and puts it after the places', async () => {
    const open = '/Volumes/USB/사진';
    const options = await transferDestinations({
      entry: file,
      copy: true,
      places: [home],
      openFolder: { path: open, entries: [entry(`${open}/2025`)] },
      listFolder: disk({ '/Users/me': [] }),
    });

    expect(options.map((option) => option.label)).toEqual([
      '홈',
      'Volumes',
      'Volumes / USB',
      'Volumes / USB / 사진',
      'Volumes / USB / 사진 / 2025',
    ]);
  });

  it('reads Windows paths and orders names with numbers by value', async () => {
    const winHome: SidebarPlace = {
      section: 'locations',
      name: '홈',
      path: 'C:\\Users\\me',
      role: 'home',
    };
    const options = await transferDestinations({
      entry: entry('D:\\memo.txt', 'file'),
      copy: true,
      places: [winHome],
      openFolder: { path: 'D:\\', entries: [entry('D:\\자료')] },
      listFolder: disk({ 'C:\\Users\\me': ['C:\\Users\\me\\폴더 10', 'C:\\Users\\me\\폴더 2'] }),
    });

    expect(options.map((option) => option.label)).toEqual([
      '홈',
      '홈 / 폴더 2',
      '홈 / 폴더 10',
      'D:',
      'D: / 자료',
    ]);
  });

  it('offers nothing when there is no folder to choose', async () => {
    const only: SidebarPlace = { ...home, path: '/Users/me/Desktop' };
    const options = await transferDestinations({
      entry: file,
      copy: false,
      places: [only],
      openFolder: { path: '/Users/me/Desktop', entries: [file] },
      listFolder: disk({ '/Users/me/Desktop': [] }),
    });

    expect(options).toEqual([]);
  });
});
