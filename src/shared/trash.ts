import { posix, win32 } from 'node:path';

/**
 * The macOS trash shown in the sidebar: `.Trash` in the home folder. Windows
 * keeps its trash as renamed files under each drive's `$Recycle.Bin`, which
 * cannot be listed as a folder, so it has no trash place.
 */
export function trashFolder(platform: NodeJS.Platform, home: string): string | undefined {
  return platform === 'darwin' ? posix.join(home, '.Trash') : undefined;
}

/**
 * Whether a path is the OS trash or inside it: `~/.Trash` on macOS, and
 * `<drive>:\$Recycle.Bin` on Windows. Case is ignored on both. Items there
 * cannot join the search scope: main's `searchScope.include` rejects them, and
 * the indexing worker skips them while scanning, both with this one check
 * (AIF-34). Other folders named like a trash, such as `.Trashes` on an
 * external drive, are not the trash; the scan skips them only as hidden items.
 */
export function isInTrash(path: string, platform: NodeJS.Platform, home: string): boolean {
  if (platform === 'win32') {
    return /^[a-z]:\\\$recycle\.bin(\\|$)/i.test(win32.normalize(path));
  }
  const trash = trashFolder(platform, home);
  if (trash === undefined) return false;
  const relative = posix.relative(trash.toLowerCase(), posix.normalize(path).toLowerCase());
  return relative !== '..' && !relative.startsWith('../') && !posix.isAbsolute(relative);
}
