import { stat } from 'node:fs/promises';
import type { PlaceRole, SidebarPlace } from '../../shared/files';
import type { Result } from '../../shared/result';
import { trashFolder } from '../../shared/trash';
import { errorCodeOf, fail } from './errors';

/** The OS folders main asks Electron for (`app.getPath`). */
export type OsFolder = 'home' | 'desktop' | 'documents' | 'downloads';

/** What the file browsing service needs from the OS, so tests can point it at temporary folders. */
export interface OsLocations {
  platform: NodeJS.Platform;
  /** `app.getPath`. It throws when the OS does not know the folder. */
  getPath(name: OsFolder): string;
}

interface PlaceSpec {
  section: SidebarPlace['section'];
  name: string;
  role: PlaceRole;
  path(os: OsLocations): string | undefined;
}

// The fixed sidebar of the MVP spec "사이드바 기본 항목과 창" (AIF-15), top to
// bottom. The names are the same on both OSes, so Windows also says "데스크탑".
const PLACES: PlaceSpec[] = [
  { section: 'favorites', name: '데스크탑', role: 'desktop', path: (os) => os.getPath('desktop') },
  { section: 'favorites', name: '문서', role: 'documents', path: (os) => os.getPath('documents') },
  {
    section: 'favorites',
    name: '다운로드',
    role: 'downloads',
    path: (os) => os.getPath('downloads'),
  },
  { section: 'locations', name: '홈', role: 'home', path: (os) => os.getPath('home') },
  {
    section: 'locations',
    name: '휴지통',
    role: 'trash',
    path: (os) => trashFolder(os.platform, os.getPath('home')),
  },
];

/**
 * Whether a place's folder is there. A folder the OS will not let the app read,
 * such as `~/.Trash` without Full Disk Access, still counts: `listFolder`
 * reports `access-denied` for it, and the screen shows how to grant access.
 */
async function isFolder(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch (error) {
    const code = errorCodeOf(error);
    return code === 'EACCES' || code === 'EPERM';
  }
}

async function placeFor(spec: PlaceSpec, os: OsLocations): Promise<SidebarPlace | undefined> {
  let path: string | undefined;
  try {
    path = spec.path(os);
  } catch {
    return undefined;
  }
  if (path === undefined || !(await isFolder(path))) return undefined;
  return { section: spec.section, name: spec.name, path, role: spec.role };
}

/**
 * The sidebar places. The role comes from which OS location the path is, not
 * from the name. A place whose location the OS does not give, or whose folder
 * is missing, is left out and the rest are returned.
 */
export async function sidebarPlaces(os: OsLocations): Promise<Result<SidebarPlace[]>> {
  const places = await Promise.all(PLACES.map((spec) => placeFor(spec, os)));
  return { ok: true, value: places.filter((place) => place !== undefined) };
}

/**
 * The folder shown when the app opens: the home folder in the MVP. It returns
 * the path even when the folder cannot be read, and the `listFolder` call that
 * follows reports `access-denied`. It fails only with `internal`.
 */
export function startFolder(os: OsLocations): Result<string> {
  try {
    return { ok: true, value: os.getPath('home') };
  } catch (error) {
    return fail('internal', error instanceof Error ? error.message : String(error));
  }
}
