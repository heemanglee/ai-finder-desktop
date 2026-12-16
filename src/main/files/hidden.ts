import { spawn } from 'node:child_process';
import { basename, dirname } from 'node:path';

/**
 * Hidden items follow one rule in the main process, shared by `listFolder`,
 * `FileEntry.hidden`, and the filename search (AIF-43):
 *
 * - On both OSes, an item whose name starts with a dot (`.git`, `.DS_Store`).
 * - On Windows, also an item whose hidden and system attributes are both on
 *   (`desktop.ini`, `$Recycle.Bin`). An item with only the hidden attribute,
 *   such as `AppData`, is not hidden.
 *
 * An item whose attributes cannot be read counts as not hidden, so a failed
 * check never fails the caller. The indexing worker's scope check (AIF-33)
 * looks only at the name and does not use this module.
 */

/**
 * Reads, for each folder, the names of the items inside whose hidden and
 * system attributes are both on. The result has one set per folder, in order.
 */
export type SystemHiddenReader = (
  folders: readonly string[],
) => Promise<ReadonlyArray<ReadonlySet<string>>>;

/** Decides whether an item, given by its name, is hidden in the folder the rule was made for. */
export type HiddenRule = (name: string) => boolean;

const NONE: ReadonlySet<string> = new Set();

/** How long one attribute read may take before its folders count as having no system items. */
const READ_TIMEOUT_MS = 2000;

/** More output than this is not a real folder's system items, so the read is dropped. */
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

/** The name part of the rule. The indexing worker keeps its own copy for the scope check. */
export function isHiddenName(name: string): boolean {
  return name.startsWith('.');
}

/**
 * Splits the output of the `dir` commands into one set of names per folder.
 * Folders are separated by a line holding `*`, which no Windows name can be.
 * Returns undefined when the output does not have one part per folder.
 */
export function parseDirOutput(output: Buffer, folderCount: number): Set<string>[] | undefined {
  // `cmd /u` writes UTF-16LE. An odd length means it wrote something else.
  if (output.length % 2 !== 0) return undefined;
  const lines = output
    .toString('utf16le')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/);
  const parts: Set<string>[] = [new Set()];
  for (const line of lines) {
    if (line === '*') parts.push(new Set());
    else if (line !== '') parts.at(-1)?.add(line);
  }
  return parts.length === folderCount ? parts : undefined;
}

/** The environment for `cmd`, without `DIRCMD`, whose default switches (such as `/p`) would change `dir`. */
function dirEnvironment(folders: readonly string[]): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.toUpperCase() !== 'DIRCMD') env[key] = value;
  }
  folders.forEach((folder, index) => {
    env[`AIF_HIDDEN_${String(index)}`] = folder;
  });
  return env;
}

/**
 * Lists the hidden and system items of every folder with one `cmd` process:
 * `dir /a:hs /b` for each folder, separated by `echo *`.
 *
 * - `/u` makes `cmd` write UTF-16LE, so names outside the console code page
 *   (Korean names on an English system, for example) come back intact.
 * - Paths go in through environment variables, so `%`, `&`, `^`, and
 *   parentheses in a path are not read as `cmd` syntax. A variable's value is
 *   not expanded again, and the quotes keep `&` and the rest literal.
 * - `/v:off` turns delayed expansion off even when the registry turns it on
 *   for every `cmd` (`DelayedExpansion`). With it on, a `!` in a path would be
 *   read as `!variable!` syntax and the folder's read would fail.
 * - `dir` exits with an error when a folder has no such items or cannot be
 *   read. That folder simply has none, so the exit code is ignored.
 * - A process that cannot start, times out, writes too much, or writes
 *   something unexpected counts as no system items in any folder.
 */
export function readSystemHiddenNamesWithDir(
  folders: readonly string[],
  timeoutMs = READ_TIMEOUT_MS,
): Promise<ReadonlyArray<ReadonlySet<string>>> {
  const none = folders.map(() => NONE);
  if (folders.length === 0) return Promise.resolve(none);
  const command = folders
    .map((_, index) => `dir /a:hs /b "%AIF_HIDDEN_${String(index)}%"`)
    .join('&echo *&');

  return new Promise((resolve) => {
    const child = spawn(
      process.env.ComSpec ?? 'cmd.exe',
      ['/d', '/u', '/v:off', '/s', '/c', `"${command}"`],
      {
        env: dirEnvironment(folders),
        // `cmd` would show a console window from the app otherwise.
        windowsHide: true,
        // The quoting above is for `cmd`, so Node must pass it unchanged.
        windowsVerbatimArguments: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: timeoutMs,
      },
    );
    const chunks: Buffer[] = [];
    let size = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) child.kill();
      else chunks.push(chunk);
    });
    child.on('error', () => {
      resolve(none);
    });
    child.on('close', (_code, signal) => {
      if (signal !== null || size > MAX_OUTPUT_BYTES) resolve(none);
      else resolve(parseDirOutput(Buffer.concat(chunks), folders.length) ?? none);
    });
  });
}

/** The reader for this OS. macOS has no system attribute, so only the name rule applies there. */
export const readSystemHiddenNames: SystemHiddenReader = (folders) =>
  process.platform === 'win32'
    ? readSystemHiddenNamesWithDir(folders)
    : Promise.resolve(folders.map(() => NONE));

/**
 * One hidden rule per folder, with the attributes of all folders read at once.
 * A reader that fails or answers for the wrong number of folders leaves only
 * the name rule, so this never rejects.
 */
export async function hiddenRules(
  folders: readonly string[],
  read: SystemHiddenReader = readSystemHiddenNames,
): Promise<HiddenRule[]> {
  const systemHidden = await read(folders).then(
    (sets) => (sets.length === folders.length ? sets : []),
    () => [],
  );
  return folders.map((_, index) => {
    const names = systemHidden[index] ?? NONE;
    return (name) => isHiddenName(name) || names.has(name);
  });
}

/**
 * Whether one item is hidden, for an entry built on its own (a renamed or
 * copied item). A drive or file system root is never hidden.
 */
export async function isHiddenPath(
  path: string,
  read: SystemHiddenReader = readSystemHiddenNames,
): Promise<boolean> {
  const parent = dirname(path);
  if (parent === path) return false;
  const [rule] = await hiddenRules([parent], read);
  return rule?.(basename(path)) ?? false;
}
