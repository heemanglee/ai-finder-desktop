import { mkdir, symlink, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type ContentQuestionsFn,
  suggestedQuestions,
} from '../../../src/main/assistant/suggested-questions';
import {
  type SuggestedQuestionsIpcMainLike,
  registerSuggestedQuestionsIpc,
} from '../../../src/main/assistant/suggested-questions-ipc';
import type { SystemHiddenReader } from '../../../src/main/files/hidden';
import { IPC } from '../../../src/shared/ipc-channels';
import type { Result } from '../../../src/shared/result';
import type { FolderQuestion } from '../../../src/workers/indexing/protocol';
import { removeFolder, tempFolder } from '../files/helpers';

const where = (name: string) => `${name} 어디 있어?`;
const ask = (name: string) => `${name}에 어떤 내용이 있어?`;

/** Noon local time on a day of 2026. */
const day = (month: number, date: number) => new Date(2026, month - 1, date, 12);

function value(result: Result<string[]>): string[] {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
}

describe('suggestedQuestions', () => {
  let root: string;
  let calls: string[];

  /** The worker's answer: the given stored questions, recording which folder was asked. */
  const stored =
    (items: FolderQuestion[] = []): ContentQuestionsFn =>
    (folder) => {
      calls.push(folder);
      return Promise.resolve({ ok: true, value: items });
    };

  async function file(relative: string, modified: Date = day(1, 1)): Promise<string> {
    const path = join(root, relative);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, 'x');
    await utimes(path, modified, modified);
    return path;
  }

  beforeEach(async () => {
    root = await tempFolder();
    calls = [];
  });

  afterEach(async () => {
    await removeFolder(root);
  });

  it('returns three stored content questions without looking through the folder', async () => {
    await file('나중.md', day(12, 1));
    const content = [
      { path: join(root, 'a.md'), question: ask('a.md') },
      { path: join(root, 'b.md'), question: ask('b.md') },
      { path: join(root, 'c.md'), question: ask('c.md') },
    ];

    expect(value(await suggestedQuestions(root, stored(content)))).toEqual([
      ask('a.md'),
      ask('b.md'),
      ask('c.md'),
    ]);
    expect(calls).toEqual([root]);
  });

  it('fills up with location questions about other files, latest first, below the folder', async () => {
    const used = await file('보고서.md', day(12, 9));
    await file('하위/견적서.pdf', day(12, 5));
    await file('사진.png', day(12, 7));
    await file('오래된.txt', day(1, 1));

    expect(
      value(await suggestedQuestions(root, stored([{ path: used, question: ask('보고서.md') }]))),
    ).toEqual([ask('보고서.md'), where('사진.png'), where('견적서.pdf')]);
  });

  it('orders files changed at the same time by path with numbers by value', async () => {
    const same = day(6, 6);
    await file('폴더10/가.md', same);
    await file('폴더9/나.md', same);
    await file('폴더9/다.md', same);
    await file('폴더9/라.md', day(1, 1));

    expect(value(await suggestedQuestions(root, stored()))).toEqual([
      where('나.md'),
      where('다.md'),
      where('가.md'),
    ]);
  });

  it('returns an empty list for an empty folder and for one with only subfolders', async () => {
    expect(value(await suggestedQuestions(root, stored()))).toEqual([]);
    await mkdir(join(root, '빈 폴더', '더 안쪽'), { recursive: true });
    expect(value(await suggestedQuestions(root, stored()))).toEqual([]);
  });

  it('leaves out names no question word finds, hidden items, and repeated names', async () => {
    await file('가', day(12, 9));
    await file('.숨김.md', day(12, 8));
    await file('.git/config.md', day(12, 8));
    await file('desktop.ini', day(12, 8));
    await file('1/일정.md', day(12, 7));
    await file('2/일정.md', day(12, 6));
    await file('예산.xlsx', day(12, 5));
    const readSystemHidden: SystemHiddenReader = (folders) =>
      Promise.resolve(folders.map((folder) => new Set(folder === root ? ['desktop.ini'] : [])));

    expect(value(await suggestedQuestions(root, stored(), { readSystemHidden }))).toEqual([
      where('일정.md'),
      where('예산.xlsx'),
    ]);
  });

  it('stops looking at the item limit', async () => {
    await file('a/먼저.md', day(1, 1));
    await file('b/나중.md', day(12, 1));

    // The two folders are the two items the scan may see; their files are past the limit.
    expect(value(await suggestedQuestions(root, stored(), { maxEntries: 2 }))).toEqual([]);
  });

  describe('links, by what they point to like the summary bar', () => {
    let outside: string;

    beforeEach(async () => {
      outside = await tempFolder();
    });

    afterEach(async () => {
      await removeFolder(outside);
    });

    async function link(target: string, path: string, type?: 'junction'): Promise<boolean> {
      try {
        await symlink(target, path, type);
        return true;
      } catch (error) {
        if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM')
          return false;
        throw error;
      }
    }

    it('does not ask where a link to a folder is, nor about files behind it', async () => {
      await writeFile(join(outside, '바깥 문서.md'), 'x');
      await link(outside, join(root, '폴더 링크'), 'junction');

      expect(value(await suggestedQuestions(root, stored()))).toEqual([]);
    });

    it("asks where a link to a file is, at the target's time", async (context) => {
      const target = join(outside, 'far.md');
      await writeFile(target, 'x');
      await utimes(target, day(12, 9), day(12, 9));
      await file('가까운.md', day(12, 1));
      if (!(await link(target, join(root, '링크 문서.md')))) {
        context.skip();
        return;
      }

      expect(value(await suggestedQuestions(root, stored()))).toEqual([
        where('링크 문서.md'),
        where('가까운.md'),
      ]);
    });
  });

  describe('failures', () => {
    it("follows listFolder's errors for the opened folder", async () => {
      const path = await file('문서.md');

      expect(await suggestedQuestions('relative', stored())).toMatchObject({
        ok: false,
        error: { code: 'invalid-input' },
      });
      expect(await suggestedQuestions(path, stored())).toMatchObject({
        ok: false,
        error: { code: 'invalid-input', path },
      });
      expect(await suggestedQuestions(join(root, '없음'), stored())).toMatchObject({
        ok: false,
        error: { code: 'not-found' },
      });
      expect(calls).toEqual([]);
    });

    it("returns the worker's error", async () => {
      await file('문서.md');
      const failing: ContentQuestionsFn = () =>
        Promise.resolve({ ok: false, error: { code: 'internal', message: 'stopped' } });

      expect(await suggestedQuestions(root, failing)).toEqual({
        ok: false,
        error: { code: 'internal', message: 'stopped' },
      });
    });
  });
});

describe('registerSuggestedQuestionsIpc', () => {
  let root: string;

  beforeEach(async () => {
    root = await tempFolder();
  });

  afterEach(async () => {
    await removeFolder(root);
  });

  function register(content: ContentQuestionsFn) {
    let handler: ((event: unknown, ...args: unknown[]) => unknown) | undefined;
    const ipcMain: SuggestedQuestionsIpcMainLike = {
      handle(channel, listener) {
        if (channel === IPC.assistant.suggestedQuestions) handler = listener;
      },
    };
    registerSuggestedQuestionsIpc(ipcMain, content);
    if (!handler) throw new Error('No handler for assistant:suggestedQuestions');
    return handler;
  }

  it('validates the path and asks the worker about the normalized folder', async () => {
    const asked: string[] = [];
    const handler = register((folder) => {
      asked.push(folder);
      return Promise.resolve({ ok: true, value: [] });
    });

    expect(await handler({}, 42)).toMatchObject({ ok: false, error: { code: 'invalid-input' } });
    expect(await handler({}, 'relative/path')).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    expect(await handler({}, join(root, 'sub', '..'))).toEqual({ ok: true, value: [] });
    expect(asked).toEqual([root]);
  });

  it('returns internal when the worker call throws', async () => {
    const handler = register(() => Promise.reject(new Error('boom')));

    expect(await handler({}, root)).toMatchObject({
      ok: false,
      error: { code: 'internal', message: 'boom' },
    });
  });
});
