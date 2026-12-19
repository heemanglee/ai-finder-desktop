import { describe, expect, it } from 'vitest';
import { createMockApi } from '../../../src/preload/mock';
import type { IndexEvent } from '../../../src/shared/search-scope';
import { value } from './helpers';

const PROJECT = '/홈/ai-finder';
const ARCHIVE = '/홈/자료 보관함';
const NOT_TEXT = `${ARCHIVE}/회의록 서식.html`;

/**
 * `readText` gives `not-text`, `preview` gives `none`, and a save with the file's
 * own modification time is still refused as `modified-on-disk`, as main does.
 */
async function expectNotText(api: ReturnType<typeof createMockApi>, path: string): Promise<void> {
  const parent = path.slice(0, path.lastIndexOf('/'));
  const entry = value(await api.files.listFolder(parent)).entries.find(
    (item) => item.path === path,
  );
  expect(entry).toBeDefined();
  expect(await api.files.readText(path)).toMatchObject({
    ok: false,
    error: { code: 'not-text', path },
  });
  expect(value(await api.files.preview(path))).toEqual({ kind: 'none' });
  expect(
    await api.files.writeText({ path, text: 'x', modifiedAt: entry?.modifiedAt ?? '' }),
  ).toMatchObject({ ok: false, error: { code: 'modified-on-disk', path } });
}

describe('mock preload files', () => {
  it('lists the sidebar places of the prototype with their roles', async () => {
    const api = createMockApi();

    expect(value(await api.files.sidebarPlaces())).toEqual([
      { section: 'favorites', name: 'ai-finder', path: '/홈/ai-finder', role: 'folder' },
      { section: 'favorites', name: 'docs', path: '/홈/ai-finder/docs', role: 'folder' },
      { section: 'favorites', name: 'desktop', path: '/홈/ai-finder/desktop', role: 'folder' },
      { section: 'locations', name: '홈', path: '/홈', role: 'home' },
      { section: 'locations', name: '휴지통', path: '/휴지통', role: 'trash' },
    ]);
  });

  it('keeps the role of a place when it is renamed, as the role does not come from the name', async () => {
    const api = createMockApi();

    value(await api.files.rename(`${PROJECT}/docs`, '문서'));

    expect(value(await api.files.sidebarPlaces())[1]).toEqual({
      section: 'favorites',
      name: '문서',
      path: `${PROJECT}/문서`,
      role: 'folder',
    });
  });

  it('accepts a folder to watch and never reports a change, as nothing changes the sample from outside', async () => {
    const api = createMockApi();
    const changes: unknown[] = [];

    const unsubscribe = api.files.onFolderChanged((change) => changes.push(change));
    await expect(api.files.watchFolder(PROJECT)).resolves.toEqual({ ok: true, value: null });
    value(await api.files.createFolder(PROJECT, '새 폴더'));
    unsubscribe();

    expect(changes).toEqual([]);
  });

  it('starts in ai-finder, as the prototype first screen does', async () => {
    const api = createMockApi();

    expect(value(await api.files.startFolder())).toBe(PROJECT);
  });

  it('follows the start folder when it is renamed, and falls back to home once it is in the trash', async () => {
    const api = createMockApi();

    value(await api.files.rename(PROJECT, 'finder'));
    expect(value(await api.files.startFolder())).toBe('/홈/finder');

    value(await api.files.trash(['/홈/finder']));
    expect(value(await api.files.startFolder())).toBe('/홈');
  });

  it('lists the folders and files of the prototype first screen with their sizes and dates', async () => {
    const api = createMockApi();

    const listing = value(await api.files.listFolder(PROJECT));

    expect(listing.folder).toMatchObject({ name: 'ai-finder', kind: 'folder', path: PROJECT });
    expect(
      listing.entries.map(({ name, kind, size, modifiedAt }) => ({ name, kind, size, modifiedAt })),
    ).toEqual([
      { name: 'README.md', kind: 'file', size: 2048, modifiedAt: '2026-12-06T03:00:00.000Z' },
      { name: 'AGENTS.md', kind: 'file', size: 1024, modifiedAt: '2026-12-06T03:00:00.000Z' },
      { name: 'CLAUDE.md', kind: 'file', size: 1024, modifiedAt: '2026-12-06T03:00:00.000Z' },
      { name: 'desktop', kind: 'folder', size: 0, modifiedAt: '2026-12-01T03:00:00.000Z' },
      { name: 'docs', kind: 'folder', size: 0, modifiedAt: '2026-12-01T03:00:00.000Z' },
    ]);
    expect(new Set(listing.entries.map((entry) => entry.id)).size).toBe(5);
  });

  it('lists the travel folder that is not in the search scope yet', async () => {
    const api = createMockApi();

    const listing = value(await api.files.listFolder('/홈/여행'));

    expect(listing.entries.map((entry) => entry.name)).toEqual([
      '제주 숙소 예약 확인서.pdf',
      '항공권 영수증.pdf',
      '여행 준비물.txt',
      '숙소 주변 맛집.md',
      '사진',
    ]);
  });

  it('reports a missing folder as not-found with its path', async () => {
    const api = createMockApi();

    expect(await api.files.listFolder('/홈/없음')).toEqual({
      ok: false,
      error: { code: 'not-found', message: 'No folder at /홈/없음.', path: '/홈/없음' },
    });
  });

  it('saves text read with the current modification time, and rejects a stale save as modified-on-disk', async () => {
    const api = createMockApi();
    const read = value(await api.files.readText(`${PROJECT}/CLAUDE.md`));
    expect(read.text).toBe('@AGENTS.md');

    const saved = value(await api.files.writeText({ ...read, text: '바뀐 내용' }));
    const stale = await api.files.writeText({ ...read, text: '다른 창에서 쓴 내용' });

    expect(saved.size).toBe(new TextEncoder().encode('바뀐 내용').byteLength);
    expect(saved.modifiedAt).not.toBe(read.modifiedAt);
    expect(stale).toMatchObject({ ok: false, error: { code: 'modified-on-disk' } });
    expect(value(await api.files.readText(`${PROJECT}/CLAUDE.md`)).text).toBe('바뀐 내용');
  });

  it('returns not-text for a file with a text extension that is not text, and previews nothing for it, as main does', async () => {
    const api = createMockApi();
    const listing = value(await api.files.listFolder(ARCHIVE));

    expect(listing.entries.map(({ name }) => name)).toEqual(['보관함 안내.md', '회의록 서식.html']);
    await expectNotText(api, NOT_TEXT);
  });

  it('keeps a file that is not text as not text after a copy, a folder copy, a move, a rename, and the trash, as main moves the bytes as they are', async () => {
    const api = createMockApi();

    const [copied] = value(
      await api.files.copy({ sources: [NOT_TEXT], destinationFolder: ARCHIVE }),
    );
    expect(copied?.path).toBe(`${ARCHIVE}/회의록 서식 복사본 1.html`);
    await expectNotText(api, `${ARCHIVE}/회의록 서식 복사본 1.html`);

    value(await api.files.copy({ sources: [ARCHIVE], destinationFolder: PROJECT }));
    await expectNotText(api, `${PROJECT}/자료 보관함/회의록 서식.html`);

    value(await api.files.move({ sources: [NOT_TEXT], destinationFolder: PROJECT }));
    await expectNotText(api, `${PROJECT}/회의록 서식.html`);

    value(await api.files.rename(`${PROJECT}/회의록 서식.html`, '서식.txt'));
    await expectNotText(api, `${PROJECT}/서식.txt`);

    value(await api.files.trash([`${PROJECT}/서식.txt`]));
    await expectNotText(api, '/휴지통/서식.txt');
  });

  it('previews the start of a text file, sample thumbnails, and nothing for other files', async () => {
    const api = createMockApi();

    expect(value(await api.files.preview(`${PROJECT}/CLAUDE.md`))).toEqual({
      kind: 'text',
      text: '@AGENTS.md',
    });
    // The photo and the receipt in 여행 have small thumbnails. Other images and PDFs have none.
    for (const path of ['/홈/여행/사진/성산일출봉.png', '/홈/여행/항공권 영수증.pdf']) {
      expect(value(await api.files.preview(path)), path).toEqual({
        kind: 'image',
        dataUrl: expect.stringMatching(/^data:image\/png;base64,iVBORw0KGgo/) as unknown,
      });
    }
    for (const path of [
      `${PROJECT}/docs/prototypes/finder/preview-search.png`,
      '/홈/여행/제주 숙소 예약 확인서.pdf',
    ]) {
      expect(value(await api.files.preview(path)), path).toEqual({ kind: 'none' });
    }
    expect(await api.files.preview('/홈/여행')).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    expect(await api.files.preview('/홈/없음.txt')).toMatchObject({
      ok: false,
      error: { code: 'not-found' },
    });
  });

  it('previews at most 4,096 bytes of text, without a character cut off at the end', async () => {
    const api = createMockApi();
    const read = value(await api.files.readText(`${PROJECT}/CLAUDE.md`));
    // `ab` then three-byte characters: 4,096 = 2 + 3 × 1,364 + 2, so the last one is cut.
    value(await api.files.writeText({ ...read, text: `ab${'가'.repeat(2000)}` }));

    expect(value(await api.files.preview(`${PROJECT}/CLAUDE.md`))).toEqual({
      kind: 'text',
      text: `ab${'가'.repeat(1364)}`,
    });
  });

  it('renames in place, keeps the FileId, and reports indexed documents as moved', async () => {
    const api = createMockApi();
    const events: IndexEvent[] = [];
    api.searchScope.onEvent((event) => events.push(event));
    const before = value(await api.files.listFolder(PROJECT)).entries.find(
      (entry) => entry.name === 'AGENTS.md',
    );

    const renamed = value(await api.files.rename(`${PROJECT}/AGENTS.md`, 'GUIDE.md'));

    expect(renamed).toMatchObject({ id: before?.id, path: `${PROJECT}/GUIDE.md` });
    expect(events).toEqual([
      {
        type: 'document-moved',
        fileId: before?.id,
        fromPath: `${PROJECT}/AGENTS.md`,
        toPath: `${PROJECT}/GUIDE.md`,
      },
    ]);
  });

  it('rejects names that clash or are not valid', async () => {
    const api = createMockApi();

    expect(await api.files.rename(`${PROJECT}/AGENTS.md`, 'CLAUDE.md')).toMatchObject({
      ok: false,
      error: { code: 'already-exists' },
    });
    expect(await api.files.rename(`${PROJECT}/AGENTS.md`, 'a/b')).toMatchObject({
      ok: false,
      error: { code: 'invalid-name' },
    });
    expect(await api.files.createFolder(PROJECT, '  ')).toMatchObject({
      ok: false,
      error: { code: 'invalid-name' },
    });
    expect(await api.files.createFolder(PROJECT, 'docs')).toMatchObject({
      ok: false,
      error: { code: 'already-exists' },
    });
  });

  it('copies with the prototype naming and moves a folder with everything in it', async () => {
    const api = createMockApi();

    const [copy] = value(
      await api.files.copy({ sources: [`${PROJECT}/README.md`], destinationFolder: PROJECT }),
    );
    const moved = value(
      await api.files.move({ sources: [`${PROJECT}/desktop`], destinationFolder: '/홈' }),
    );

    expect(copy?.name).toBe('README 복사본 1.md');
    expect(moved.map((entry) => entry.path)).toEqual(['/홈/desktop']);
    expect(value(await api.files.readText('/홈/desktop/README.md')).text).toContain('Electron');
    expect(
      await api.files.move({ sources: [PROJECT], destinationFolder: `${PROJECT}/docs` }),
    ).toMatchObject({ ok: false, error: { code: 'invalid-input' } });
  });

  it('moves trashed items to the trash location', async () => {
    const api = createMockApi();

    value(await api.files.trash([`${PROJECT}/CLAUDE.md`]));

    expect(value(await api.files.listFolder('/휴지통')).entries.map((e) => e.name)).toEqual([
      'CLAUDE.md',
    ]);
  });
});
