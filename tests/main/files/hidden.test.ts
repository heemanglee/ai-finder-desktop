import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type SystemHiddenReader,
  hiddenRules,
  isHiddenName,
  isHiddenPath,
  parseDirOutput,
  readSystemHiddenNames,
  readSystemHiddenNamesWithDir,
} from '../../../src/main/files/hidden';
import { removeFolder, setAttributes, tempFolder } from './helpers';
import { REAL_FILES_TIMEOUT_MS } from '../../real-files-timeout';

vi.setConfig({ testTimeout: REAL_FILES_TIMEOUT_MS, hookTimeout: REAL_FILES_TIMEOUT_MS });

/** What `cmd /u` writes: UTF-16LE lines ending in CRLF. */
function dirOutput(lines: string[]): Buffer {
  return Buffer.from(lines.map((line) => `${line}\r\n`).join(''), 'utf16le');
}

/** A reader that answers like Windows with fixed system item names per folder. */
function readerOf(byFolder: Record<string, string[]>): SystemHiddenReader {
  return (folders) => Promise.resolve(folders.map((folder) => new Set(byFolder[folder] ?? [])));
}

const failingReader: SystemHiddenReader = () => Promise.reject(new Error('attributes unavailable'));

describe('isHiddenName', () => {
  it('treats a leading dot as hidden', () => {
    expect(isHiddenName('.git')).toBe(true);
    expect(isHiddenName('.DS_Store')).toBe(true);
    expect(isHiddenName('notes.txt')).toBe(false);
    expect(isHiddenName('desktop.ini')).toBe(false);
  });
});

describe('parseDirOutput', () => {
  it('reads one set of names per folder, with Korean and other non-ASCII names intact', () => {
    const output = dirOutput(['desktop.ini', '시스템 파일.txt', '*', '$Recycle.Bin', 'café']);

    expect(parseDirOutput(output, 2)).toEqual([
      new Set(['desktop.ini', '시스템 파일.txt']),
      new Set(['$Recycle.Bin', 'café']),
    ]);
  });

  it('reads empty folders as empty sets', () => {
    expect(parseDirOutput(dirOutput(['*']), 2)).toEqual([new Set(), new Set()]);
    expect(parseDirOutput(Buffer.alloc(0), 1)).toEqual([new Set()]);
  });

  it('ignores a byte order mark', () => {
    const output = Buffer.concat([Buffer.from([0xff, 0xfe]), dirOutput(['desktop.ini'])]);

    expect(parseDirOutput(output, 1)).toEqual([new Set(['desktop.ini'])]);
  });

  it('rejects output that is not UTF-16 or has the wrong number of folders', () => {
    expect(parseDirOutput(Buffer.from('desktop.ini\r\n', 'latin1'), 1)).toBeUndefined();
    expect(parseDirOutput(dirOutput(['a', '*', 'b', '*', 'c']), 2)).toBeUndefined();
  });
});

describe('hiddenRules', () => {
  it('hides names starting with a dot and the system items the reader reports', async () => {
    const [rule] = await hiddenRules(['C:\\Docs'], readerOf({ 'C:\\Docs': ['desktop.ini'] }));

    expect(rule?.('desktop.ini')).toBe(true);
    expect(rule?.('.git')).toBe(true);
    expect(rule?.('AppData')).toBe(false);
  });

  it('reads all folders with one call to the reader', async () => {
    const calls: string[][] = [];
    const reader: SystemHiddenReader = (folders) => {
      calls.push([...folders]);
      return readerOf({ b: ['x'] })(folders);
    };

    const [a, b] = await hiddenRules(['a', 'b'], reader);

    expect(calls).toEqual([['a', 'b']]);
    expect(a?.('x')).toBe(false);
    expect(b?.('x')).toBe(true);
  });

  it('falls back to the name rule when the reader fails or answers for the wrong folders', async () => {
    const [failed] = await hiddenRules(['a'], failingReader);
    const [short] = await hiddenRules(['a', 'b'], () => Promise.resolve([new Set(['x'])]));

    expect(failed?.('desktop.ini')).toBe(false);
    expect(failed?.('.git')).toBe(true);
    expect(short?.('x')).toBe(false);
  });
});

describe('isHiddenPath', () => {
  it('looks the item up in its parent folder', async () => {
    const reader = readerOf({ [join('/', 'docs')]: ['desktop.ini'] });

    await expect(isHiddenPath(join('/', 'docs', 'desktop.ini'), reader)).resolves.toBe(true);
    await expect(isHiddenPath(join('/', 'docs', 'notes.txt'), reader)).resolves.toBe(false);
    await expect(isHiddenPath(join('/', 'docs', '.Trash'), reader)).resolves.toBe(true);
  });

  it('never hides a drive or file system root, and does not fail when attributes are unreadable', async () => {
    await expect(isHiddenPath(join('/'), readerOf({}))).resolves.toBe(false);
    await expect(isHiddenPath(join('/', 'docs', 'a.txt'), failingReader)).resolves.toBe(false);
  });
});

describe.skipIf(process.platform === 'win32')('readSystemHiddenNames on macOS', () => {
  it('reads no attributes, so only the name rule applies', async () => {
    await expect(readSystemHiddenNames(['/a', '/b'])).resolves.toEqual([new Set(), new Set()]);
  });
});

describe.runIf(process.platform === 'win32')('readSystemHiddenNamesWithDir on Windows', () => {
  let root: string;

  beforeEach(async () => {
    root = await tempFolder();
  });

  afterEach(async () => {
    await removeFolder(root);
  });

  it('reads the hidden and system items of several folders with Korean names and cmd syntax in the path', async () => {
    const plain = join(root, 'plain');
    const tricky = join(root, '문서 %PATH% & (1) ^!');
    await mkdir(plain);
    await mkdir(tricky);
    for (const folder of [plain, tricky]) {
      await writeFile(join(folder, 'desktop.ini'), '');
      await writeFile(join(folder, '시스템.txt'), '');
      await writeFile(join(folder, 'only-hidden.txt'), '');
      setAttributes(join(folder, 'desktop.ini'), '+h', '+s');
      setAttributes(join(folder, '시스템.txt'), '+h', '+s');
      setAttributes(join(folder, 'only-hidden.txt'), '+h');
    }

    const [inPlain, inTricky, inRoot] = await readSystemHiddenNamesWithDir(
      [plain, tricky, root],
      REAL_FILES_TIMEOUT_MS,
    );

    expect(inPlain).toEqual(new Set(['desktop.ini', '시스템.txt']));
    expect(inTricky).toEqual(new Set(['desktop.ini', '시스템.txt']));
    expect(inRoot).toEqual(new Set());
  });

  it('ignores DIRCMD, which would otherwise change how dir lists', async () => {
    await writeFile(join(root, 'desktop.ini'), '');
    setAttributes(join(root, 'desktop.ini'), '+h', '+s');
    const before = process.env.DIRCMD;
    process.env.DIRCMD = '/p /w';
    try {
      await expect(readSystemHiddenNamesWithDir([root], REAL_FILES_TIMEOUT_MS)).resolves.toEqual([
        new Set(['desktop.ini']),
      ]);
    } finally {
      if (before === undefined) delete process.env.DIRCMD;
      else process.env.DIRCMD = before;
    }
  });

  // Turning delayed expansion on for every cmd changes the user's registry, so
  // only the CI runner does it. With it on, `!` in a path is variable syntax.
  it.runIf(Boolean(process.env.CI))(
    'reads a folder with ! in its name when the registry turns delayed expansion on',
    async () => {
      const key = 'HKCU\\Software\\Microsoft\\Command Processor';
      const query = () => {
        try {
          return execFileSync('reg', ['query', key, '/v', 'DelayedExpansion'], {
            encoding: 'utf8',
          });
        } catch {
          return undefined;
        }
      };
      const before = query()?.match(/REG_DWORD\s+0x([0-9a-f]+)/i)?.[1];
      execFileSync('reg', [
        'add',
        key,
        '/v',
        'DelayedExpansion',
        '/t',
        'REG_DWORD',
        '/d',
        '1',
        '/f',
      ]);
      try {
        // The setting took effect: a plain cmd expands !OS!.
        expect(
          execFileSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', 'echo !OS!'], {
            encoding: 'utf8',
          }).trim(),
        ).toBe('Windows_NT');

        const folder = join(root, '놀람! 문서!');
        await mkdir(folder);
        await writeFile(join(folder, 'desktop.ini'), '');
        setAttributes(join(folder, 'desktop.ini'), '+h', '+s');

        await expect(
          readSystemHiddenNamesWithDir([folder], REAL_FILES_TIMEOUT_MS),
        ).resolves.toEqual([new Set(['desktop.ini'])]);
      } finally {
        if (before === undefined)
          execFileSync('reg', ['delete', key, '/v', 'DelayedExpansion', '/f']);
        else
          execFileSync('reg', [
            'add',
            key,
            '/v',
            'DelayedExpansion',
            '/t',
            'REG_DWORD',
            '/d',
            String(parseInt(before, 16)),
            '/f',
          ]);
      }
    },
  );

  it('reports no system items for a folder it cannot read, without failing', async () => {
    const gone = join(root, 'gone');

    await expect(
      readSystemHiddenNamesWithDir([gone, root], REAL_FILES_TIMEOUT_MS),
    ).resolves.toEqual([new Set(), new Set()]);
  });

  it('reports no system items when the read times out', async () => {
    await writeFile(join(root, 'desktop.ini'), '');
    setAttributes(join(root, 'desktop.ini'), '+h', '+s');

    await expect(readSystemHiddenNamesWithDir([root], 1)).resolves.toEqual([new Set()]);
  });
});
