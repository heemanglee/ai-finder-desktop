import { open, opendir, stat } from 'node:fs/promises';
import type { Result } from '../../shared/result';
import { failFromError } from '../files/errors';

/** Opens a folder's listing and closes it, without reading its items. */
async function openFolder(path: string): Promise<void> {
  const dir = await opendir(path);
  await dir.close();
}

/** Opens a folder's listing, or a file for reading, and closes it. */
async function openItem(path: string): Promise<void> {
  if ((await stat(path)).isDirectory()) {
    await openFolder(path);
    return;
  }
  const file = await open(path, 'r');
  await file.close();
}

/**
 * Checks, before a question is saved, that its folder and attached items can
 * be opened (preload API, "정책 2: `ask`가 저장 전에 경로를 확인한다").
 *
 * Only the items themselves are opened, not what is below them. They are
 * opened rather than only looked up, because macOS can allow reading an item's
 * information while refusing to read it, as with Full Disk Access.
 *
 * The first failure is returned with its path as it was given, so the
 * renderer can tell an attached item from the folder. OS errors become API
 * codes the same way as for opening a folder: `not-found`, `access-denied`,
 * `temporarily-unavailable`, and `internal` for anything else.
 */
export async function checkAskPaths(
  rootPath: string,
  attachedPaths: readonly string[],
): Promise<Result<null>> {
  try {
    await openFolder(rootPath);
  } catch (error) {
    return failFromError(error, rootPath);
  }
  for (const path of attachedPaths) {
    try {
      await openItem(path);
    } catch (error) {
      return failFromError(error, path);
    }
  }
  return { ok: true, value: null };
}
