import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { lstat, open, realpath, stat, utimes } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { FileEntry, FileId, TextFile } from '../../shared/files';
import type { Result } from '../../shared/result';
import { fail, failFromError, ok } from '../file-ops/errors';
import { fileIdAt, fileIdOf, readEntry } from '../files/file-entry';
import { SaveRefused, type SaveSteps, defaultSaveSteps, replaceContents } from './atomic-write';
import { type TextFormat, decodeText, encodeText } from './encoding';
import { MAX_EDITOR_FILE_BYTES } from './limits';

/** A file saved by the editor. `registerTextIpc` forwards it to the search scope. */
export interface TextSaved {
  /** The file after the save. */
  entry: FileEntry;
  /**
   * The FileId before the save. A save writes a new file in the old one's
   * place, so the OS file number changes; the index needs both to move the
   * document to the new id instead of treating it as a delete and an add.
   */
  previousId: FileId;
  /**
   * Set when `entry.path` is a symbolic link. The save writes to the file the
   * link points to, so that file gets the new FileId while the link keeps its
   * own; the index holds the file, not the link.
   */
  target?: { previousId: FileId; id: FileId };
}

export interface TextFilesOptions {
  platform: NodeJS.Platform;
  /** Replaces steps of the save, for tests that make one fail. */
  steps?: Partial<SaveSteps>;
}

/** What a read saw, to catch changes the modification time misses. */
interface ReadRecord {
  modifiedMs: number;
  sha256: string;
}

/** How many recent reads are remembered. The editor shows one file at a time. */
const MAX_RECORDS = 32;

function iso(stats: BigIntStats): string {
  return new Date(Number(stats.mtimeMs)).toISOString();
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function tooLarge(path: string, size: number): Result<never> {
  return fail(
    'too-large',
    `${path} is ${String(size)} bytes; the editor opens files up to ${String(MAX_EDITOR_FILE_BYTES)} bytes.`,
    path,
  );
}

/**
 * The stats of a saved file whose modification time differs from `before`'s.
 * A save within the millisecond of the version it replaced (or within the
 * 2-second step of FAT32) would otherwise keep the same `modifiedAt`, and a
 * second save sent with the old time would pass the `modified-on-disk` check.
 * The time is moved forward by the smallest step the disk keeps.
 */
async function newModificationTime(path: string, before: BigIntStats): Promise<BigIntStats> {
  let after = await stat(path, { bigint: true });
  for (const step of [1, 2000]) {
    if (Number(after.mtimeMs) !== Number(before.mtimeMs)) break;
    await utimes(path, after.atime, new Date(Number(before.mtimeMs) + step));
    after = await stat(path, { bigint: true });
  }
  return after;
}

/** Reads a whole file of at most the editor limit, with the stats of the opened file. */
async function readBytes(
  path: string,
): Promise<{ bytes: Uint8Array; stats: BigIntStats } | 'too-large'> {
  const handle = await open(path, 'r');
  try {
    const stats = await handle.stat({ bigint: true });
    if (stats.size > MAX_EDITOR_FILE_BYTES) return 'too-large';
    // Read one byte past the limit, so a file that grew after `stat` is still caught.
    const buffer = Buffer.alloc(MAX_EDITOR_FILE_BYTES + 1);
    let length = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
      if (length === buffer.length) return 'too-large';
    }
    return { bytes: buffer.subarray(0, length), stats };
  } finally {
    await handle.close();
  }
}

/**
 * Reading and saving text files for the editor window (`files.readText`,
 * `files.writeText`). Every method resolves to a Result with the error codes
 * of the preload API contract and does not throw for a file system error.
 *
 * - The editor's text always has `\n` line breaks. A save writes the file
 *   back in the encoding, byte order mark, and line break it had (see
 *   `encoding.ts`).
 * - Files over `MAX_EDITOR_FILE_BYTES`, before or after the edit, are
 *   `too-large`.
 * - A file that is not text in UTF-8, UTF-16, or EUC-KR is `not-text` when
 *   read. A save never returns `not-text`: a file that decoded when it was
 *   read and no longer does has changed, so the save is `modified-on-disk`.
 * - A save is refused with `modified-on-disk` when the file's modification
 *   time is not the `modifiedAt` the editor sent, or when its contents differ
 *   from what `readText` returned at that time (a change within the same
 *   millisecond, or on a disk with coarse times such as FAT32).
 * - A save writes a temporary file and renames it over the original
 *   (`replaceContents`), so a failed save leaves the original as it was.
 */
export class TextFiles {
  private readonly steps: SaveSteps;
  private readonly records = new Map<string, ReadRecord>();
  private saving: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<(saved: TextSaved) => void>();

  constructor(private readonly options: TextFilesOptions) {
    this.steps = { ...defaultSaveSteps(options.platform), ...options.steps };
  }

  /** Listens to saves. Returns a function that stops listening. */
  onSaved(listener: (saved: TextSaved) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async readText(path: string): Promise<Result<TextFile>> {
    if (!isAbsolute(path)) return fail('invalid-input', `${path} is not an absolute path.`, path);
    try {
      const real = await realpath(path);
      if ((await stat(real)).isDirectory()) {
        return fail('invalid-input', `${path} is a folder, not a text file.`, path);
      }
      const read = await readBytes(real);
      if (read === 'too-large') return tooLarge(path, (await stat(real)).size);
      const decoded = decodeText(read.bytes);
      if (!decoded) {
        // A text extension with other contents: a binary or damaged file, or
        // another encoding. The renderer opens quick look for it instead.
        return fail('not-text', `${path} is not text in UTF-8, UTF-16, or EUC-KR.`, path);
      }
      this.remember(real, { modifiedMs: Number(read.stats.mtimeMs), sha256: sha256(read.bytes) });
      return ok({ path, text: decoded.text, modifiedAt: iso(read.stats) });
    } catch (error) {
      return failFromError(error, path);
    }
  }

  /**
   * Saves run one at a time, in the order they were asked for, so a second
   * save sees the first one's result. Saves are rare (one editor window), so
   * one queue for all files is enough.
   */
  writeText(file: TextFile): Promise<Result<FileEntry>> {
    const result = this.saving.then(() => this.save(file));
    this.saving = result.catch(() => undefined);
    return result;
  }

  private async save(file: TextFile): Promise<Result<FileEntry>> {
    const { path } = file;
    if (!isAbsolute(path)) return fail('invalid-input', `${path} is not an absolute path.`, path);
    // Every character is at least one byte in UTF-8 and EUC-KR, and two in UTF-16.
    if (file.text.length > MAX_EDITOR_FILE_BYTES) return tooLarge(path, file.text.length);
    try {
      const real = await realpath(path);
      const before = await lstat(real, { bigint: true });
      if (!before.isFile()) return fail('invalid-input', `${path} is not a file.`, path);
      if (Number(before.mtimeMs) !== Date.parse(file.modifiedAt)) {
        return fail(
          'modified-on-disk',
          `${path} was modified at ${iso(before)}, after the editor read it at ${file.modifiedAt}.`,
          path,
        );
      }
      const read = await readBytes(real);
      if (read === 'too-large') return changedOnDisk(path);
      const record = this.records.get(real);
      if (record?.modifiedMs === Number(before.mtimeMs) && record.sha256 !== sha256(read.bytes)) {
        return changedOnDisk(path);
      }
      const decoded = decodeText(read.bytes);
      // The file decoded when the editor read it, so it has changed since.
      if (!decoded) return changedOnDisk(path);
      const format: TextFormat = decoded.format;
      const { bytes } = encodeText(file.text, format);
      if (bytes.length > MAX_EDITOR_FILE_BYTES) return tooLarge(path, bytes.length);

      const previousId = await fileIdAt(path);
      await replaceContents(real, bytes, before, this.steps, this.options.platform);

      const after = await newModificationTime(real, before);
      this.remember(real, { modifiedMs: Number(after.mtimeMs), sha256: sha256(bytes) });
      // The id is the path's own (a symbolic link keeps its id); size and time
      // are the saved file's, as in `listFolder`, and the next save sends this time.
      const entry: FileEntry = {
        ...(await readEntry(path)),
        size: Number(after.size),
        modifiedAt: iso(after),
      };
      // `before` and `after` are the stats of the file the path resolves to.
      const targetBefore = fileIdOf(before);
      const saved: TextSaved =
        targetBefore === previousId
          ? { entry, previousId }
          : { entry, previousId, target: { previousId: targetBefore, id: fileIdOf(after) } };
      for (const listener of this.listeners) listener(saved);
      return ok(entry);
    } catch (error) {
      if (error instanceof SaveRefused) return fail(error.code, error.message, path);
      return failFromError(error, path);
    }
  }

  private remember(real: string, record: ReadRecord): void {
    this.records.delete(real);
    this.records.set(real, record);
    for (const oldest of this.records.keys()) {
      if (this.records.size <= MAX_RECORDS) break;
      this.records.delete(oldest);
    }
  }
}

function changedOnDisk(path: string): Result<never> {
  return fail('modified-on-disk', `${path} changed on disk after the editor read it.`, path);
}
