import { execFileSync } from 'node:child_process';
import {
  linkSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { truncate } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readEntry } from '../../../src/main/file-ops/file-entry';
import type { SaveSteps } from '../../../src/main/text/atomic-write';
import { MAX_EDITOR_FILE_BYTES } from '../../../src/main/text/limits';
import { TextFiles, type TextSaved } from '../../../src/main/text/text-files';
import { TempTree, canTestPermissions, errorOf, value } from '../file-ops/helpers';

let tree: TempTree;

beforeEach(() => {
  tree = new TempTree();
});

afterEach(() => {
  tree.remove();
});

function service(steps: Partial<SaveSteps> = {}): TextFiles {
  return new TextFiles({ platform: process.platform, steps });
}

function fsError(code: string): Error {
  return Object.assign(new Error(`${code}: simulated`), { code });
}

/** The folder's names other than the file itself, to see that no temporary file was left. */
function leftovers(folder: string, ...expected: string[]): string[] {
  return readdirSync(folder).filter((name) => !expected.includes(name));
}

/** A file with bytes the save must not damage, and what the editor read from it. */
async function openFile(name = 'memo.md', contents = '# 메모\n체크인 15:00\n') {
  const path = tree.file(name, contents);
  const texts = service();
  const read = value(await texts.readText(path));
  return { path, texts, read, before: readFileSync(path), mtime: statSync(path).mtimeMs };
}

describe('readText', () => {
  it('returns the text and the modification time the list shows', async () => {
    const path = tree.file('memo.md', '# 메모\r\n체크인 15:00\r\n');
    const file = value(await service().readText(path));
    expect(file).toEqual({
      path,
      text: '# 메모\n체크인 15:00\n',
      modifiedAt: (await readEntry(path)).modifiedAt,
    });
  });

  it('returns too-large for a file over the editor limit, and reads one at the limit', async () => {
    const atLimit = tree.file('at-limit.txt', 'a'.repeat(MAX_EDITOR_FILE_BYTES));
    const over = tree.file('over.txt', 'a'.repeat(MAX_EDITOR_FILE_BYTES + 1));
    expect(value(await service().readText(atLimit)).text).toHaveLength(MAX_EDITOR_FILE_BYTES);
    expect(errorOf(await service().readText(over))).toMatchObject({
      code: 'too-large',
      path: over,
    });
  });

  it('returns the errors of the contract for missing, folder, and relative paths', async () => {
    const texts = service();
    expect(errorOf(await texts.readText(tree.path('gone.md'))).code).toBe('not-found');
    expect(errorOf(await texts.readText(tree.folder('docs'))).code).toBe('invalid-input');
    expect(errorOf(await texts.readText('memo.md')).code).toBe('invalid-input');
  });

  it('returns not-text for a text extension whose contents are not UTF-8, UTF-16, or EUC-KR', async () => {
    const texts = service();
    const cases: [string, number[]][] = [
      // Invalid in UTF-8 and in EUC-KR.
      ['binary.txt', [0x41, 0xc3, 0x28, 0xff]],
      // 日本語 in Shift_JIS: the bytes are neither UTF-8 nor EUC-KR.
      ['shift-jis.txt', [0x93, 0xfa, 0x96, 0x7b, 0x8c, 0xea]],
      // A UTF-8 byte order mark followed by bytes that are not UTF-8.
      ['bom.html', [0xef, 0xbb, 0xbf, 0xc3, 0x28]],
      // A UTF-16 byte order mark with an odd number of bytes after it.
      ['utf16.css', [0xff, 0xfe, 0x41]],
    ];
    for (const [name, bytes] of cases) {
      const path = tree.path(name);
      writeFileSync(path, Uint8Array.from(bytes));
      expect(errorOf(await texts.readText(path)), name).toMatchObject({ code: 'not-text', path });
    }
  });

  // Creating a symbolic link needs an administrator or developer mode on Windows.
  it.runIf(process.platform !== 'win32')(
    'returns not-text with the link path for a symbolic link to a binary file',
    async () => {
      const binary = tree.path('binary.txt');
      writeFileSync(binary, Uint8Array.from([0x41, 0xc3, 0x28, 0xff]));
      const link = tree.path('link.txt');
      symlinkSync(binary, link);
      expect(errorOf(await service().readText(link))).toMatchObject({
        code: 'not-text',
        path: link,
      });
    },
  );

  it('returns too-large rather than not-text for a binary file over the limit, without reading it', async () => {
    const path = tree.path('huge.txt');
    writeFileSync(path, Buffer.alloc(MAX_EDITOR_FILE_BYTES + 1, 0xff));
    expect(errorOf(await service().readText(path)).code).toBe('too-large');
  });

  // Electron's main process reads EUC-KR by the WHATWG table, which refuses 0x80
  // and the user-defined rows (0xC9, 0xFE). Node's ICU accepts them, so this
  // runs only in Electron's runtime (the CI step "Unit tests inside Electron's
  // Node runtime"), which is the one the app uses.
  it.runIf('electron' in process.versions)(
    "returns not-text in Electron's runtime for EUC-KR bytes outside the WHATWG table",
    async () => {
      const texts = service();
      const cases: [string, number[]][] = [
        ['euro.txt', [0xc7, 0xd1, 0x80]],
        ['user-row-c9.txt', [0xc7, 0xd1, 0xc9, 0xa1]],
        ['user-row-fe.txt', [0xc7, 0xd1, 0xfe, 0xa1]],
      ];
      for (const [name, bytes] of cases) {
        const path = tree.path(name);
        writeFileSync(path, Uint8Array.from(bytes));
        expect(errorOf(await texts.readText(path)).code, name).toBe('not-text');
      }
      const korean = tree.path('korean.txt');
      writeFileSync(korean, Uint8Array.from([0xc7, 0xd1, 0xb1, 0xdb]));
      expect(value(await texts.readText(korean)).text).toBe('한글');
    },
  );

  it.runIf(canTestPermissions)(
    'returns access-denied for a file the OS will not read',
    async () => {
      const path = tree.file('secret.md');
      tree.chmod(path, 0o000);
      expect(errorOf(await service().readText(path)).code).toBe('access-denied');
    },
  );
});

describe('writeText', () => {
  it('saves the text and returns the entry with the new size and time', async () => {
    const { path, texts, read } = await openFile();
    const entry = value(await texts.writeText({ ...read, text: '# 메모\n체크인 16:00\n' }));
    expect(readFileSync(path, 'utf8')).toBe('# 메모\n체크인 16:00\n');
    expect(entry).toMatchObject({ path, name: 'memo.md', kind: 'file', size: statSync(path).size });
    expect(entry.modifiedAt).toBe(new Date(Math.trunc(statSync(path).mtimeMs)).toISOString());
    expect(leftovers(tree.root, 'memo.md')).toEqual([]);
  });

  it('saves again with the time the last save returned', async () => {
    const { path, texts, read } = await openFile();
    const first = value(await texts.writeText({ ...read, text: 'one' }));
    value(await texts.writeText({ path, text: 'two', modifiedAt: first.modifiedAt }));
    expect(readFileSync(path, 'utf8')).toBe('two');
  });

  it("keeps the file's encoding and line breaks, byte for byte when nothing was edited", async () => {
    const original = Uint8Array.from([0xc7, 0xd1, 0xb1, 0xdb, 0x0d, 0x0a]); // 한글\r\n in EUC-KR
    const path = tree.path('legacy.txt');
    writeFileSync(path, original);
    const texts = service();
    const read = value(await texts.readText(path));
    expect(read.text).toBe('한글\n');
    const saved = value(await texts.writeText(read));
    expect(readFileSync(path)).toEqual(Buffer.from(original));
    value(await texts.writeText({ ...read, modifiedAt: saved.modifiedAt, text: '한글\n한글\n' }));
    expect(readFileSync(path)).toEqual(Buffer.from([...original, ...original]));
  });

  it('refuses with modified-on-disk when the file changed after the editor read it', async () => {
    const { path, texts, read } = await openFile();
    writeFileSync(path, 'changed elsewhere');
    utimesSync(path, new Date(), new Date(Date.now() + 5000));
    const error = errorOf(await texts.writeText({ ...read, text: 'mine' }));
    expect(error).toMatchObject({ code: 'modified-on-disk', path });
    expect(readFileSync(path, 'utf8')).toBe('changed elsewhere');
  });

  it('refuses with modified-on-disk when the contents changed but the time was kept', async () => {
    // FAT32 keeps times in 2-second steps, and some tools restore the time on purpose.
    const { path, texts, read, mtime } = await openFile();
    writeFileSync(path, '# 메모\n체크인 17:00\n');
    utimesSync(path, mtime / 1000, mtime / 1000);
    expect(new Date(Math.trunc(statSync(path).mtimeMs)).toISOString()).toBe(read.modifiedAt);
    expect(errorOf(await texts.writeText({ ...read, text: 'mine' })).code).toBe('modified-on-disk');
    expect(readFileSync(path, 'utf8')).toBe('# 메모\n체크인 17:00\n');
  });

  it('refuses with modified-on-disk, not not-text, when the file stopped being text after it was read', async () => {
    // Same size and time as what the editor read, so only the contents tell the change.
    const { path, texts, read, mtime } = await openFile('memo.txt', 'abcd');
    writeFileSync(path, Uint8Array.from([0x41, 0xc3, 0x28, 0xff]));
    utimesSync(path, mtime / 1000, mtime / 1000);
    expect(errorOf(await texts.writeText({ ...read, text: 'mine' }))).toMatchObject({
      code: 'modified-on-disk',
      path,
    });
    expect(readFileSync(path)).toEqual(Buffer.from([0x41, 0xc3, 0x28, 0xff]));
  });

  it('refuses with modified-on-disk when the file changes while it is being saved', async () => {
    const path = tree.file('memo.md', 'start');
    const texts = new TextFiles({
      platform: process.platform,
      steps: {
        writeContents: async (temp, bytes) => {
          writeFileSync(path, 'changed during the save');
          writeFileSync(temp, bytes);
          return Promise.resolve();
        },
      },
    });
    const read = value(await texts.readText(path));
    expect(errorOf(await texts.writeText({ ...read, text: 'mine' })).code).toBe('modified-on-disk');
    expect(readFileSync(path, 'utf8')).toBe('changed during the save');
    expect(leftovers(tree.root, 'memo.md')).toEqual([]);
  });

  it('lets only one of two saves from the same read through', async () => {
    const { path, texts, read } = await openFile();
    const results = await Promise.all([
      texts.writeText({ ...read, text: 'first' }),
      texts.writeText({ ...read, text: 'second' }),
    ]);
    expect(results.map((result) => (result.ok ? 'ok' : result.error.code))).toEqual([
      'ok',
      'modified-on-disk',
    ]);
    expect(readFileSync(path, 'utf8')).toBe('first');
  });

  it('gives a save made within the same millisecond a new time, so the old time is refused', async () => {
    const path = tree.file('memo.md', 'start');
    const texts = service({
      // The saved file gets the old file's time, as a save within the same millisecond would.
      writeContents: async (temp, bytes) => {
        writeFileSync(temp, bytes);
        const { atime, mtime } = statSync(path);
        utimesSync(temp, atime, mtime);
        return Promise.resolve();
      },
    });
    const read = value(await texts.readText(path));
    const saved = value(await texts.writeText({ ...read, text: 'first' }));
    expect(saved.modifiedAt).not.toBe(read.modifiedAt);
    expect(errorOf(await texts.writeText({ ...read, text: 'second' })).code).toBe(
      'modified-on-disk',
    );
    expect(readFileSync(path, 'utf8')).toBe('first');
  });

  it('returns too-large for text over the editor limit and leaves the file as it was', async () => {
    const { path, texts, read, before } = await openFile();
    // Korean is three bytes per character in UTF-8, so this is over the limit in bytes only.
    const text = '한'.repeat(Math.ceil(MAX_EDITOR_FILE_BYTES / 3) + 1);
    expect(errorOf(await texts.writeText({ ...read, text })).code).toBe('too-large');
    expect(
      errorOf(await texts.writeText({ ...read, text: 'a'.repeat(MAX_EDITOR_FILE_BYTES + 1) })).code,
    ).toBe('too-large');
    expect(readFileSync(path)).toEqual(before);
  });

  it('returns not-found when the file was deleted after the editor read it', async () => {
    const { path, texts, read } = await openFile();
    unlinkSync(path);
    expect(errorOf(await texts.writeText(read)).code).toBe('not-found');
  });

  it('returns invalid-input for a relative path or a folder', async () => {
    const texts = service();
    const modifiedAt = new Date().toISOString();
    expect(errorOf(await texts.writeText({ path: 'memo.md', text: '', modifiedAt })).code).toBe(
      'invalid-input',
    );
    const folder = tree.folder('docs');
    const folderTime = new Date(Math.trunc(statSync(folder).mtimeMs)).toISOString();
    expect(
      errorOf(await texts.writeText({ path: folder, text: '', modifiedAt: folderTime })).code,
    ).toBe('invalid-input');
  });

  it('tells listeners the saved entry and the FileId before the save', async () => {
    const { path, texts, read } = await openFile();
    const previousId = (await readEntry(path)).id;
    const saves: TextSaved[] = [];
    texts.onSaved((saved) => saves.push(saved));
    const entry = value(await texts.writeText({ ...read, text: 'saved' }));
    expect(saves).toEqual([{ entry, previousId }]);
  });
});

describe('a failed save leaves the original as it was', () => {
  async function failingSave(steps: Partial<SaveSteps>) {
    const path = tree.file('memo.md', '# 원본\n바뀌면 안 되는 내용\n');
    const before = readFileSync(path);
    const mtime = statSync(path).mtimeMs;
    const texts = service(steps);
    const read = value(await texts.readText(path));
    const result = await texts.writeText({ ...read, text: '# 새 내용\n' });
    expect(readFileSync(path)).toEqual(before);
    expect(statSync(path).mtimeMs).toBe(mtime);
    expect(leftovers(tree.root, 'memo.md')).toEqual([]);
    return errorOf(result);
  }

  it('when the temporary file cannot be created (disk full)', async () => {
    const error = await failingSave({ createTemp: () => Promise.reject(fsError('ENOSPC')) });
    expect(error.code).toBe('internal');
  });

  it('when copying the metadata fails', async () => {
    const error = await failingSave({ copyMetadata: () => Promise.reject(fsError('EIO')) });
    expect(error.code).toBe('temporarily-unavailable');
  });

  it('when writing stops halfway (disk full)', async () => {
    const error = await failingSave({
      writeContents: async (temp, bytes) => {
        writeFileSync(temp, bytes.subarray(0, 3));
        return Promise.reject(fsError('ENOSPC'));
      },
    });
    expect(error.code).toBe('internal');
  });

  it('when flushing fails after the bytes were written', async () => {
    const error = await failingSave({
      writeContents: async (temp, bytes) => {
        writeFileSync(temp, bytes);
        await truncate(temp, 1);
        return Promise.reject(fsError('EIO'));
      },
    });
    expect(error.code).toBe('temporarily-unavailable');
  });

  it('when the rename fails (another program holds the file on Windows)', async () => {
    const error = await failingSave({ replace: () => Promise.reject(fsError('EPERM')) });
    expect(error.code).toBe('access-denied');
  });

  it.runIf(process.platform !== 'win32')(
    'when the owner cannot be kept, without saving',
    async () => {
      // The temporary file is made with another group so the owner check runs.
      const groups = execFileSync('id', ['-G']).toString().trim().split(/\s+/).map(Number);
      const otherGroup = groups.find((gid) => gid !== statSync(tree.root).gid);
      if (otherGroup === undefined) return;
      const path = tree.file('memo.md', '# 원본\n');
      execFileSync('chgrp', [String(otherGroup), path]);
      const before = readFileSync(path);
      const texts = service({
        copyMetadata: () => Promise.resolve(),
        keepOwner: () => Promise.reject(fsError('EPERM')),
      });
      const read = value(await texts.readText(path));
      expect(errorOf(await texts.writeText({ ...read, text: 'new' })).code).toBe('access-denied');
      expect(readFileSync(path)).toEqual(before);
      expect(leftovers(tree.root, 'memo.md')).toEqual([]);
    },
  );

  it.runIf(canTestPermissions)('when the folder does not allow new files', async () => {
    const folder = tree.folder('locked');
    const path = tree.file('locked/memo.md', '# 원본\n');
    const texts = service();
    const read = value(await texts.readText(path));
    tree.chmod(folder, 0o555);
    expect(errorOf(await texts.writeText({ ...read, text: 'new' })).code).toBe('access-denied');
    tree.chmod(folder, 0o755);
    expect(readFileSync(path, 'utf8')).toBe('# 원본\n');
    expect(leftovers(folder, 'memo.md')).toEqual([]);
  });

  it.runIf(canTestPermissions)('when the file is read-only', async () => {
    const path = tree.file('memo.md', '# 원본\n');
    tree.chmod(path, 0o444);
    const texts = service();
    const read = value(await texts.readText(path));
    expect(errorOf(await texts.writeText({ ...read, text: 'new' })).code).toBe('access-denied');
    expect(readFileSync(path, 'utf8')).toBe('# 원본\n');
    expect(leftovers(tree.root, 'memo.md')).toEqual([]);
  });
});

describe('a save keeps what the file had besides its text', () => {
  it.runIf(process.platform !== 'win32')('the permission bits', async () => {
    const path = tree.file('run.sh', 'echo hi\n');
    tree.chmod(path, 0o750);
    const texts = service();
    const read = value(await texts.readText(path));
    value(await texts.writeText({ ...read, text: 'echo bye\n' }));
    expect(statSync(path).mode & 0o7777).toBe(0o750);
  });

  it.runIf(process.platform === 'darwin')(
    'macOS extended attributes such as Finder tags',
    async () => {
      const path = tree.file('tagged.md', '# 태그\n');
      const tag = 'com.apple.metadata:_kMDItemUserTags';
      execFileSync('xattr', ['-w', tag, '("Red\n6")', path]);
      execFileSync('xattr', ['-w', 'com.example.note', 'keep me', path]);
      const texts = service();
      const read = value(await texts.readText(path));
      value(await texts.writeText({ ...read, text: '# 고침\n' }));
      expect(readFileSync(path, 'utf8')).toBe('# 고침\n');
      expect(execFileSync('xattr', ['-p', 'com.example.note', path]).toString()).toBe('keep me\n');
      expect(execFileSync('xattr', ['-p', tag, path]).toString()).toContain('Red');
    },
  );

  it.runIf(process.platform !== 'win32')(
    'a symbolic link, saving into the file it points to',
    async () => {
      const target = tree.file('real.md', 'old');
      const link = tree.path('link.md');
      symlinkSync(target, link);
      const texts = service();
      const read = value(await texts.readText(link));
      const entry = value(await texts.writeText({ ...read, text: 'new' }));
      expect(readFileSync(target, 'utf8')).toBe('new');
      expect(statSync(link, { throwIfNoEntry: true }).isFile()).toBe(true);
      expect(readdirSync(tree.root).sort()).toEqual(['link.md', 'real.md']);
      expect(entry).toMatchObject({ path: link, size: 3 });
      // The next save sends the time this one returned.
      value(await texts.writeText({ path: link, text: 'newer', modifiedAt: entry.modifiedAt }));
      expect(readFileSync(target, 'utf8')).toBe('newer');
    },
  );

  it('a hard link keeps the old contents and is not changed', async () => {
    // The save writes a new file in the old one's place, so other names of the
    // old file still show its contents. Nothing is lost.
    const { path, texts, read } = await openFile();
    const other = tree.path('other-name.md');
    linkSync(path, other);
    value(await texts.writeText({ ...read, text: 'edited' }));
    expect(readFileSync(path, 'utf8')).toBe('edited');
    expect(readFileSync(other, 'utf8')).toBe('# 메모\n체크인 15:00\n');
  });
});
