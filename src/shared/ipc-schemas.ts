import { posix, win32 } from 'node:path';
import { z } from 'zod';

// The main process validates every input from the renderer with these schemas
// before touching the file system. The renderer is sandboxed, but its input is
// still treated as untrusted.

/**
 * Whether a path is absolute on the OS main runs on. On Windows that is a drive
 * with a separator (`C:\\`, `C:/`) or a UNC share (`\\\\server\\share`). `C:a` and
 * `\\a` depend on the current folder or drive, so they count as relative, even
 * though `path.win32.isAbsolute('\\a')` is true (preload API, "경로 입력은 절대
 * 경로만").
 */
export function isAbsolutePath(path: string, platform: NodeJS.Platform): boolean {
  if (platform !== 'win32') return path.startsWith('/');
  return /^[a-z]:[\\/]/i.test(path) || /^[\\/]{2}[^\\/]+[\\/]+[^\\/]+/.test(path);
}

/**
 * A non-empty absolute path, normalized with `path.resolve`: `.` and `..` steps
 * and trailing separators go, so later comparisons (such as the trash check)
 * see the real location. A relative path fails, so main never resolves it
 * against its own working folder.
 */
export function absolutePath(platform: NodeJS.Platform) {
  const paths = platform === 'win32' ? win32 : posix;
  return z
    .string()
    .min(1)
    .refine((value) => isAbsolutePath(value, platform), { error: 'The path must be absolute.' })
    .transform((value) => paths.resolve(value));
}

const path = absolutePath(process.platform);

/** A single file or folder name, without path separators. */
const itemName = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine((name) => !/[/\\]/.test(name) && name !== '.' && name !== '..', {
    error: 'A name cannot contain path separators or be "." or "..".',
  });

export const ipcInput = {
  path,
  paths: z.array(path).min(1),
  /** `searchScope.itemStates`: an empty folder asks for no marks, which the mock answers with `{}`. */
  markPaths: z.array(path),
  rename: z.tuple([path, itemName]),
  createFolder: z.tuple([path, itemName]),
  transfer: z.object({ sources: z.array(path).min(1), destinationFolder: path }),
  textFile: z.object({ path, text: z.string(), modifiedAt: z.iso.datetime() }),
  jobId: z.string().min(1),
  conversationId: z.string().min(1),
  ask: z.object({
    conversationId: z.string().min(1).optional(),
    rootPath: path,
    attachedPaths: z.array(path),
    question: z.string().trim().min(1).max(2000),
  }),
};
