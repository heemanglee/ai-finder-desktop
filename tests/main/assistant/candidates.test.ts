import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { collectCandidates } from '../../../src/main/assistant/candidates';
import type { SystemHiddenReader } from '../../../src/main/files/hidden';
import { removeFolder, setAttributes, tempFolder } from '../files/helpers';

let root: string;

async function write(relative: string): Promise<string> {
  const path = join(root, relative);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, '');
  return path;
}

function relativePaths(candidates: { path: string }[]): string[] {
  return candidates.map((candidate) => candidate.path.slice(root.length + 1)).sort();
}

/** Stands in for the Windows attribute read: these names have hidden and system on. */
function systemHidden(...names: string[]): SystemHiddenReader {
  return (folders) => Promise.resolve(folders.map(() => new Set(names)));
}

const noAttributes: SystemHiddenReader = (folders) =>
  Promise.resolve(folders.map(() => new Set<string>()));

beforeEach(async () => {
  root = await tempFolder();
});

afterEach(async () => {
  await removeFolder(root);
});

describe('collectCandidates', () => {
  it('lists every file below the folder at any depth, of any format, and no folders', async () => {
    await write('여행/제주 예약 확인서.pdf');
    await write('여행/2026/사진.jpg');
    await write('메모.md');
    await mkdir(join(root, '빈 폴더'));

    const candidates = await collectCandidates(root, [], noAttributes);

    expect(relativePaths(candidates)).toEqual(
      ['메모.md', '여행/2026/사진.jpg', '여행/제주 예약 확인서.pdf'].map((p) => join(p)),
    );
    expect(candidates.every((candidate) => !candidate.attached)).toBe(true);
  });

  it('leaves out names starting with a dot and does not enter hidden folders', async () => {
    await write('보이는.md');
    await write('.DS_Store');
    await write('.git/config');
    await write('프로젝트/.obsidian/workspace.json');
    await write('프로젝트/노트.md');

    const candidates = await collectCandidates(root, [], noAttributes);

    expect(relativePaths(candidates)).toEqual([join('보이는.md'), join('프로젝트/노트.md')]);
  });

  it('leaves out items whose Windows hidden and system attributes are on, and does not enter such folders', async () => {
    await write('문서/desktop.ini');
    await write('문서/보고서.txt');
    await write('$Recycle.Bin/지운 파일.txt');

    const candidates = await collectCandidates(
      root,
      [],
      systemHidden('desktop.ini', '$Recycle.Bin'),
    );

    expect(relativePaths(candidates)).toEqual([join('문서/보고서.txt')]);
  });

  it('searches inside the folder and attached items even when they are hidden themselves', async () => {
    await write('.Trash/버린 문서.md');
    await write('.Trash/.DS_Store');
    await write('.Trash/.숨은 폴더/안쪽.md');
    await write('.config/설정 메모.md');

    const inTrash = await collectCandidates(join(root, '.Trash'), [], noAttributes);
    expect(relativePaths(inTrash)).toEqual([join('.Trash/버린 문서.md')]);

    const attached = await collectCandidates(
      join(root, '.Trash'),
      [join(root, '.config')],
      noAttributes,
    );
    expect(relativePaths(attached)).toEqual(
      [join('.Trash/버린 문서.md'), join('.config/설정 메모.md')].sort(),
    );
  });

  it('counts a file once when it is below the folder and attached too, and marks it attached', async () => {
    const report = await write('여행/제주 예약 확인서.pdf');
    await write('여행/일정.md');

    const candidates = await collectCandidates(root, [report, join(root, '여행')], noAttributes);

    expect(candidates).toHaveLength(2);
    expect(candidates.every((candidate) => candidate.attached)).toBe(true);
  });

  it('adds attached files and folders outside the folder', async () => {
    await write('폴더/안.md');
    await write('다른 곳/첨부 폴더/a.md');
    await write('다른 곳/첨부 폴더/b.txt');
    const file = await write('다른 곳/첨부.pdf');

    const candidates = await collectCandidates(
      join(root, '폴더'),
      [join(root, '다른 곳/첨부 폴더'), file],
      noAttributes,
    );

    expect(relativePaths(candidates)).toEqual(
      ['다른 곳/첨부 폴더/a.md', '다른 곳/첨부 폴더/b.txt', '다른 곳/첨부.pdf', '폴더/안.md'].map(
        (p) => join(p),
      ),
    );
    expect(candidates.filter((c) => c.attached)).toHaveLength(3);
  });

  it.skipIf(process.platform === 'win32')(
    'does not follow links: a link to a folder is not counted, a link to a file is',
    async () => {
      const target = await write('원본/문서.md');
      await mkdir(join(root, '폴더'));
      await symlink(join(root, '원본'), join(root, '폴더/폴더 링크'));
      await symlink(target, join(root, '폴더/파일 링크.md'));
      await symlink(join(root, '없는 곳'), join(root, '폴더/끊긴 링크'));

      const candidates = await collectCandidates(join(root, '폴더'), [], noAttributes);

      expect(relativePaths(candidates)).toEqual([
        join('폴더/끊긴 링크'),
        join('폴더/파일 링크.md'),
      ]);
    },
  );

  it('rejects when the folder or an attached item cannot be read', async () => {
    await expect(
      collectCandidates(join(root, '없는 폴더'), [], noAttributes),
    ).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(
      collectCandidates(root, [join(root, '없는 첨부.md')], noAttributes),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reads the attributes of many folders in batches, each folder once', async () => {
    for (let i = 0; i < 100; i++) await write(`폴더 ${String(i)}/문서.md`);
    const asked: string[] = [];
    const reader: SystemHiddenReader = (folders) => {
      asked.push(...folders);
      return Promise.resolve(folders.map(() => new Set<string>()));
    };

    const candidates = await collectCandidates(root, [], reader);

    expect(candidates).toHaveLength(100);
    expect(asked).toHaveLength(101);
    expect(new Set(asked).size).toBe(101);
  });
});

describe.runIf(process.platform === 'win32')(
  'collectCandidates with real Windows attributes',
  () => {
    it('leaves out hidden and system items, keeps hidden-only items, and does not enter system folders', async () => {
      const ini = await write('문서/desktop.ini');
      const hiddenOnly = await write('문서/숨김만.txt');
      await write('문서/보고서.txt');
      await write('시스템 폴더/안쪽.txt');
      setAttributes(ini, '+h', '+s');
      setAttributes(hiddenOnly, '+h');
      setAttributes(join(root, '시스템 폴더'), '+h', '+s');

      const candidates = await collectCandidates(root, []);

      expect(relativePaths(candidates)).toEqual([join('문서/보고서.txt'), join('문서/숨김만.txt')]);
    });
  },
);
