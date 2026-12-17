import type { FileEntry, FolderListing, SidebarPlace } from '../../shared/files';
import type { Result } from '../../shared/result';
import { compareNames, pathSteps } from '../format';
import { isInTrash, isSameOrInside } from './menu-model';

// The folders the copy and move dialogs offer (MVP spec "파일 작업 화면: 복사·이동
// 대상 폴더와 실패 문구"). The real app cannot read the whole home folder as the
// prototype's transfer() reads its sample tree, so it gathers, with listFolder:
// each sidebar place and two levels under it, the folders that hold the open
// folder, and the open folder with the folders right inside it.

/** At most this many folders come from the sidebar places. */
const DESTINATION_LIMIT = 500;

export interface Destination {
  path: string;
  /** The folder names from the shallowest place (or the top step) joined by ` / `: `홈 / Documents`. */
  label: string;
}

export interface DestinationRequest {
  /** The item to copy or move. */
  entry: FileEntry;
  copy: boolean;
  places: readonly SidebarPlace[];
  /** The folder open in the file view and its items, which are not read again. */
  openFolder: { path: string; entries: readonly FileEntry[] } | null;
  listFolder: (path: string) => Promise<Result<FolderListing>>;
  limit?: number;
}

/** Path depth, for finding the shallowest place. */
const depth = (path: string) => pathSteps(path).length;

/** Where a folder goes in the list: its place's turn, then its names from there down. */
interface TreeKey {
  group: number;
  names: string[];
}

function compareKeys(a: TreeKey, b: TreeKey): number {
  if (a.group !== b.group) return a.group - b.group;
  for (let index = 0; index < Math.min(a.names.length, b.names.length); index += 1) {
    const order = compareNames(a.names[index] ?? '', b.names[index] ?? '');
    if (order) return order;
  }
  // A folder comes right before the folders inside it.
  return a.names.length - b.names.length;
}

/**
 * The folders the item can be copied or moved to, in tree order: the shallowest
 * place first, depth first, folders on the same level by name. Folders outside
 * every place come last, named from the top step as in the path bar.
 */
export async function transferDestinations(request: DestinationRequest): Promise<Destination[]> {
  const { entry, copy, places, openFolder, listFolder } = request;
  const limit = request.limit ?? DESTINATION_LIMIT;
  const source = pathSteps(entry.path).at(-2)?.path;

  // The places that start a label: every place but the trash, shallowest first.
  const roots = places
    .filter((place) => place.role !== 'trash')
    .sort((a, b) => depth(a.path) - depth(b.path) || compareNames(a.name, b.name));
  const shallowestPlace = (path: string) => roots.find((place) => isSameOrInside(path, place.path));

  const keyOf = (path: string): TreeKey => {
    const steps = pathSteps(path).map((step) => step.name);
    const place = shallowestPlace(path);
    if (!place) return { group: roots.length, names: steps };
    return {
      group: roots.indexOf(place),
      names: [place.name, ...steps.slice(depth(place.path))],
    };
  };

  /** Nothing inside these is offered, so they are not read either. */
  const skipsTree = (path: string) => isSameOrInside(path, entry.path) || isInTrash(path, places);
  const excluded = (path: string) => skipsTree(path) || (!copy && path === source);

  const found = new Map<string, TreeKey>();
  let counted = 0;
  const full = () => counted >= limit;
  /** Adds a folder once. Folders that count toward the limit stop coming once it is reached. */
  const add = (path: string, counts: boolean) => {
    if (excluded(path) || found.has(path)) return;
    if (counts && full()) return;
    found.set(path, keyOf(path));
    if (counts) counted += 1;
  };

  // Each folder is read once, even when two places reach it.
  const reads = new Map<string, Promise<FileEntry[] | null>>();
  const subfolders = (path: string) => {
    let read = reads.get(path);
    if (!read) {
      read = listFolder(path).then(
        (result) =>
          result.ok
            ? result.value.entries
                .filter((item) => item.kind === 'folder')
                .sort((a, b) => compareNames(a.name, b.name))
            : null,
        () => null,
      );
      reads.set(path, read);
    }
    return read;
  };

  // The places in tree order, each with two levels under it. A folder that
  // cannot be read stays in the list without the folders under it.
  const placeOrder = roots
    .filter((place) => !skipsTree(place.path))
    .sort((a, b) => compareKeys(keyOf(a.path), keyOf(b.path)));
  for (const place of placeOrder) {
    if (full()) break;
    add(place.path, true);
    const children = (await subfolders(place.path)) ?? [];
    for (const child of children) add(child.path, true);
    if (full()) break;
    const open = children.filter((child) => !skipsTree(child.path));
    const grandchildren = await Promise.all(open.map((child) => subfolders(child.path)));
    for (const list of grandchildren) for (const folder of list ?? []) add(folder.path, true);
  }

  // The open folder, the folders that hold it up to the shallowest place (or the
  // top step), and the folders right inside it come whatever the limit.
  if (openFolder) {
    const steps = pathSteps(openFolder.path);
    const place = shallowestPlace(openFolder.path);
    const top = place ? depth(place.path) - 1 : 0;
    for (const step of steps.slice(Math.max(top, 0))) add(step.path, false);
    for (const item of openFolder.entries) if (item.kind === 'folder') add(item.path, false);
  }

  return [...found]
    .sort(([, a], [, b]) => compareKeys(a, b))
    .map(([path, key]) => ({ path, label: key.names.join(' / ') }));
}
