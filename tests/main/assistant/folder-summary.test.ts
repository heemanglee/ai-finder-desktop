import { lstat, mkdir, readdir, symlink, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FOLDER_SUMMARY_MAX_ENTRIES,
  folderSummary,
} from '../../../src/main/assistant/folder-summary';
import type { SystemHiddenReader } from '../../../src/main/files/hidden';
import { summarySentence } from '../../../src/shared/folder-summary-sentence';
import type { Result } from '../../../src/shared/result';
import { allowListing, denyListing, removeFolder, tempFolder } from '../files/helpers';

/** Noon local time, so the date label is the same day in every time zone. */
const day = (month: number, date: number) => new Date(2026, month - 1, date, 12);
const OLD = day(1, 2);

function sentence(result: Result<string>): string {
  if (!result.ok)
    throw new Error(`Expected a sentence, got ${result.error.code}: ${result.error.message}`);
  return result.value;
}

describe('folderSummary', () => {
  let root: string;

  /** Writes a file, making its folders, with an old modification time unless one is given. */
  async function file(relative: string, modified: Date = OLD): Promise<void> {
    const path = join(root, relative);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, 'x');
    await utimes(path, modified, modified);
  }

  beforeEach(async () => {
    root = await tempFolder();
  });

  afterEach(async () => {
    await removeFolder(root);
  });

  describe("the spec's four cases", () => {
    it('names the subfolders, the file kinds, and the latest file when there are both', async () => {
      await file('회의록/a.md');
      await file('회의록/b.md');
      await file('회의록/c.md');
      await file('회의록/회의록-1215.md', day(12, 15));
      await file('디자인/a.png');
      await file('디자인/b.pdf');
      await file('디자인/c.pdf');
      await file('디자인/d.pdf');
      await file('기획/a.pdf');
      await file('기획/b.pdf');
      await file('기획/깊은/c.png');
      await file('기획/깊은/d.md');
      await file('메모/a.txt');

      expect(sentence(await folderSummary(root))).toBe(
        '기획 · 디자인 · 회의록 등의 폴더에 PDF, Markdown, 이미지 등의 파일이 있어요. ' +
          '가장 최근에 바뀐 파일: 회의록-1215.md (2026년 12월 15일)',
      );
    });

    it('names only the file kinds and the latest file when there are no subfolders', async () => {
      await file('a.pdf');
      await file('b.pdf');
      await file('회의록-1215.md', day(12, 15));

      expect(sentence(await folderSummary(root))).toBe(
        'PDF, Markdown 파일이 있어요. 가장 최근에 바뀐 파일: 회의록-1215.md (2026년 12월 15일)',
      );
    });

    it('names the subfolders and says there are no files when none are below', async () => {
      await mkdir(join(root, '디자인'));
      await mkdir(join(root, '기획', '초안'), { recursive: true });

      expect(sentence(await folderSummary(root))).toBe(
        '기획 · 디자인 폴더가 있어요. 안에 파일은 없어요.',
      );
    });

    it('says the folder is empty', async () => {
      expect(sentence(await folderSummary(root))).toBe('빈 폴더예요.');
    });
  });

  it('orders subfolders by the items below them, then by name in numeric order', async () => {
    await mkdir(join(root, '폴더10'));
    await mkdir(join(root, '폴더2'));
    await file('나/a.txt');
    await file('가/a.txt');
    await file('다/a.txt');
    await file('다/b.txt');

    // 다 has two items. 가 and 나 tie with one. 폴더2 and 폴더10 have none.
    expect(sentence(await folderSummary(root))).toMatch(/^다 · 가 · 나 등의 폴더에 /);
    await removeFolder(join(root, '가'));
    await removeFolder(join(root, '나'));
    await removeFolder(join(root, '다'));
    expect(sentence(await folderSummary(root))).toBe(
      '폴더2 · 폴더10 폴더가 있어요. 안에 파일은 없어요.',
    );
  });

  it('breaks a tie between file kinds by the order of the kind table', async () => {
    await file('a.zip');
    await file('b.png');
    await file('c.docx');
    await file('d.HWP');

    expect(sentence(await folderSummary(root))).toMatch(
      /^Word, 한글, 이미지 등의 파일이 있어요\. /,
    );
  });

  it('leaves other files out of the kinds, and says "여러 형식" when there is no other kind', async () => {
    await file('a.pdf');
    await file('b.exe');
    await file('c.exe');
    await file('noextension');
    expect(sentence(await folderSummary(root))).toMatch(/^PDF 파일이 있어요\. /);

    await removeFolder(join(root, 'a.pdf'));
    await file('폴더/d.json', day(3, 4));
    expect(sentence(await folderSummary(root))).toBe(
      '폴더 폴더에 여러 형식의 파일이 있어요. 가장 최근에 바뀐 파일: d.json (2026년 3월 4일)',
    );
  });

  it('leaves hidden items out by the list rule', async () => {
    await file('.git/config', day(12, 1));
    await file('.DS_Store', day(12, 1));
    await file('보이는/.숨김.pdf', day(12, 1));
    await file('보이는/a.md');
    await file('desktop.ini', day(12, 1));
    // On Windows `desktop.ini` has the hidden and system attributes.
    const readSystemHidden: SystemHiddenReader = (folders) =>
      Promise.resolve(folders.map((folder) => new Set(folder === root ? ['desktop.ini'] : [])));

    expect(sentence(await folderSummary(root, { readSystemHidden }))).toBe(
      '보이는 폴더에 Markdown 파일이 있어요. 가장 최근에 바뀐 파일: a.md (2026년 1월 2일)',
    );
  });

  describe('links, counted as what they point to like the list, without following them', () => {
    let outside: string;

    beforeEach(async () => {
      outside = await tempFolder();
    });

    afterEach(async () => {
      await removeFolder(outside);
    });

    /**
     * Makes a link, or returns false on Windows without the right to make
     * symbolic links. A junction needs no extra rights on Windows; other
     * systems ignore the type and make a symbolic link.
     */
    async function link(target: string, path: string, type?: 'junction'): Promise<boolean> {
      try {
        await symlink(target, path, type);
        return true;
      } catch (error) {
        if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') {
          return false;
        }
        throw error;
      }
    }

    it('counts a link to a folder as one folder with nothing below it', async () => {
      await writeFile(join(outside, 'far.pdf'), 'x');
      await mkdir(join(root, '가'));
      await mkdir(join(root, '나'));
      await link(outside, join(root, '나', '안쪽 링크'), 'junction');
      await link(outside, join(root, '바깥 링크'), 'junction');

      // On Windows this checks that Node reports a junction as a symbolic link.
      const entries = await readdir(root, { withFileTypes: true });
      expect(entries.find((entry) => entry.name === '바깥 링크')?.isSymbolicLink()).toBe(true);

      // 나 has one item, the link. 가 and 바깥 링크 have none. far.pdf is not seen.
      expect(sentence(await folderSummary(root))).toBe(
        '나 · 가 · 바깥 링크 폴더가 있어요. 안에 파일은 없어요.',
      );
    });

    it("counts a link to a file by the link name's kind and the target's time", async (context) => {
      const target = join(outside, 'far.md');
      await writeFile(target, 'x');
      await utimes(target, day(3, 4), day(3, 4));
      if (!(await link(target, join(root, '링크.pdf')))) {
        context.skip();
        return;
      }

      expect(sentence(await folderSummary(root))).toBe(
        'PDF 파일이 있어요. 가장 최근에 바뀐 파일: 링크.pdf (2026년 3월 4일)',
      );
    });

    it("counts a broken link as a file with the link's own time", async (context) => {
      const broken = join(root, '끊긴 링크');
      if (!(await link(join(root, '없는 곳'), broken, 'junction'))) {
        context.skip();
        return;
      }
      const own = new Date((await lstat(broken)).mtimeMs);
      const label = `${String(own.getFullYear())}년 ${String(own.getMonth() + 1)}월 ${String(own.getDate())}일`;

      expect(sentence(await folderSummary(root))).toBe(
        `여러 형식의 파일이 있어요. 가장 최근에 바뀐 파일: 끊긴 링크 (${label})`,
      );
    });
  });

  describe('of files changed at the same time, names', () => {
    const same = day(12, 15);

    it('the one nearest the opened folder', async () => {
      await file('가/a.md', same);
      await file('하.md', same);

      expect(sentence(await folderSummary(root))).toMatch(/가장 최근에 바뀐 파일: 하\.md /);
    });

    it('at the same depth, the one first in name order with numbers by value', async () => {
      await file('b.md', same);
      await file('a10.md', same);
      await file('a9.md', same);

      expect(sentence(await folderSummary(root))).toMatch(/가장 최근에 바뀐 파일: a9\.md /);
    });

    it('at the same depth in different folders, by the path from the opened folder', async () => {
      // Byte order would put 폴더10 first.
      await file('폴더10/a.md', same);
      await file('폴더9/z.md', same);
      await file('폴더9/깊은/0.md', same);

      expect(sentence(await folderSummary(root))).toMatch(/가장 최근에 바뀐 파일: z\.md /);
    });
  });

  it('skips a subfolder it cannot read and goes on', async () => {
    await file('닫힘/secret.pdf', day(12, 1));
    await file('열림/a.md');
    const closed = join(root, '닫힘');
    if (!(await denyListing(closed))) return;
    try {
      expect(sentence(await folderSummary(root))).toBe(
        '열림 · 닫힘 폴더에 Markdown 파일이 있어요. 가장 최근에 바뀐 파일: a.md (2026년 1월 2일)',
      );
    } finally {
      await allowListing(closed);
    }
  });

  it('stops at the item limit, nearest depth first', async () => {
    await file('a.md');
    await file('b.md');
    await file('폴더/깊은/c.pdf', day(12, 1));

    // The root's three items fill the limit, so nothing inside 폴더 is seen.
    expect(sentence(await folderSummary(root, { maxEntries: 3 }))).toBe(
      '폴더 폴더에 Markdown 파일이 있어요. 가장 최근에 바뀐 파일: a.md (2026년 1월 2일)',
    );
    expect(sentence(await folderSummary(root, { maxEntries: 5 }))).toMatch(
      /^폴더 폴더에 Markdown, PDF 파일이 있어요\. 가장 최근에 바뀐 파일: c\.pdf /,
    );
    expect(FOLDER_SUMMARY_MAX_ENTRIES).toBe(5_000);
  });

  it('makes the sentence again each time, so a change shows the next time', async () => {
    await file('a.md');
    const first = sentence(await folderSummary(root));
    await file('b.pdf', day(12, 1));
    await file('c.pdf', day(11, 1));
    const second = sentence(await folderSummary(root));

    expect(first).toMatch(/^Markdown 파일이 있어요\./);
    expect(second).toBe(
      'PDF, Markdown 파일이 있어요. 가장 최근에 바뀐 파일: b.pdf (2026년 12월 1일)',
    );
  });

  it('returns cancelled when the signal aborts', async () => {
    await file('a.md');
    const controller = new AbortController();
    controller.abort();

    const result = await folderSummary(root, { signal: controller.signal });
    expect(result).toMatchObject({ ok: false, error: { code: 'cancelled', path: root } });
  });

  describe('when the opened folder cannot be read', () => {
    it('returns not-found for a folder that is gone', async () => {
      const gone = join(root, 'gone');
      expect(await folderSummary(gone)).toMatchObject({
        ok: false,
        error: { code: 'not-found', path: gone },
      });
    });

    it('returns invalid-input for a file or a relative path', async () => {
      await file('a.md');
      expect(await folderSummary(join(root, 'a.md'))).toMatchObject({
        ok: false,
        error: { code: 'invalid-input' },
      });
      expect(await folderSummary('relative/path')).toMatchObject({
        ok: false,
        error: { code: 'invalid-input' },
      });
    });

    it('returns access-denied when the OS refuses to list it', async () => {
      const closed = join(root, 'closed');
      await mkdir(closed);
      if (!(await denyListing(closed))) return;
      try {
        expect(await folderSummary(closed)).toMatchObject({
          ok: false,
          error: { code: 'access-denied', path: closed },
        });
      } finally {
        await allowListing(closed);
      }
    });
  });
});

describe('summarySentence', () => {
  it('leaves out the latest file part when no file time could be read', () => {
    expect(
      summarySentence({
        subfolders: [],
        kindCounts: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        hasFiles: true,
        latest: undefined,
        truncated: false,
      }),
    ).toBe('PDF 파일이 있어요.');
  });
});
