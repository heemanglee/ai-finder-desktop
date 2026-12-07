import { chmod, mkdir } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type OsFolder,
  type OsLocations,
  sidebarPlaces,
  startFolder,
} from '../../../src/main/files/places';
import { permissionsApply, removeFolder, tempFolder } from './helpers';

const OS_FOLDERS: Record<OsFolder, string> = {
  home: 'home',
  desktop: join('home', 'Desktop'),
  documents: join('home', 'Documents'),
  downloads: join('home', 'Downloads'),
};

describe('sidebarPlaces', () => {
  let root: string;

  /** OS locations under the temporary folder, as `app.getPath` would give them. */
  function os(platform: NodeJS.Platform, unknown: OsFolder[] = []): OsLocations {
    return {
      platform,
      getPath(name) {
        if (unknown.includes(name)) throw new Error(`Failed to get '${name}' path`);
        return join(root, OS_FOLDERS[name]);
      },
    };
  }

  beforeEach(async () => {
    root = await tempFolder();
    for (const folder of [...Object.values(OS_FOLDERS), join('home', '.Trash')]) {
      await mkdir(join(root, folder), { recursive: true });
    }
  });

  afterEach(async () => {
    await chmod(join(root, 'home'), 0o755).catch(() => undefined);
    await removeFolder(root);
  });

  it('returns the fixed places on macOS in order, with the trash in the home folder', async () => {
    const result = await sidebarPlaces(os('darwin'));

    expect(result).toEqual({
      ok: true,
      value: [
        {
          section: 'favorites',
          name: '데스크탑',
          role: 'desktop',
          path: join(root, OS_FOLDERS.desktop),
        },
        {
          section: 'favorites',
          name: '문서',
          role: 'documents',
          path: join(root, OS_FOLDERS.documents),
        },
        {
          section: 'favorites',
          name: '다운로드',
          role: 'downloads',
          path: join(root, OS_FOLDERS.downloads),
        },
        { section: 'locations', name: '홈', role: 'home', path: join(root, 'home') },
        {
          section: 'locations',
          name: '휴지통',
          role: 'trash',
          // macOS paths use slashes. On a Windows test runner the home folder has backslashes.
          path: posix.join(join(root, 'home'), '.Trash'),
        },
      ],
    });
  });

  it('uses the same names on Windows and has no trash place', async () => {
    const result = await sidebarPlaces(os('win32'));

    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.map((place) => [place.name, place.role])).toEqual([
      ['데스크탑', 'desktop'],
      ['문서', 'documents'],
      ['다운로드', 'downloads'],
      ['홈', 'home'],
    ]);
  });

  it('leaves out a place whose folder is missing or whose location the OS does not give', async () => {
    await removeFolder(join(root, OS_FOLDERS.downloads));

    const result = await sidebarPlaces(os('darwin', ['desktop']));

    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.map((place) => place.role)).toEqual(['documents', 'home', 'trash']);
  });

  it.runIf(permissionsApply && process.platform !== 'win32')(
    'keeps a place the OS refuses to read, so listing it can report access-denied',
    async () => {
      // Without search permission on home, checking anything inside fails with EACCES.
      await chmod(join(root, 'home'), 0o644);

      const result = await sidebarPlaces(os('darwin'));

      if (!result.ok) throw new Error(result.error.message);
      expect(result.value.map((place) => place.role)).toContain('trash');
    },
  );
});

describe('startFolder', () => {
  it('is the home folder, even when that folder cannot be read', () => {
    const os: OsLocations = { platform: 'darwin', getPath: () => '/Users/kim' };

    expect(startFolder(os)).toEqual({ ok: true, value: '/Users/kim' });
  });

  it('fails only with internal', () => {
    const os: OsLocations = {
      platform: 'darwin',
      getPath: () => {
        throw new Error('no home');
      },
    };

    expect(startFolder(os)).toMatchObject({ ok: false, error: { code: 'internal' } });
  });
});
