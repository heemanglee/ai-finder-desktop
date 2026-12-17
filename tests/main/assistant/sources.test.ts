import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildSources,
  cardExcerpt,
  matchNames,
  relativeFolder,
} from '../../../src/main/assistant/sources';
import type { FileId } from '../../../src/shared/files';

const root = join('/', '홈', 'ai-finder');

describe('relativeFolder', () => {
  it('gives the folder steps from the conversation folder, with .. outside it', () => {
    expect(relativeFolder(root, join(root, 'a.md'))).toEqual([]);
    expect(relativeFolder(root, join(root, '여행', '2026', 'a.md'))).toEqual(['여행', '2026']);
    expect(relativeFolder(root, join('/', '홈', '보관', 'a.md'))).toEqual(['..', '보관']);
  });
});

describe('cardExcerpt', () => {
  it('keeps a short chunk whole, with white space folded', () => {
    expect(cardExcerpt('체크인은\n  오후 3시', ['체크인'])).toBe('체크인은 오후 3시');
  });

  it('cuts a long chunk around the first matched term', () => {
    const text = `${'가'.repeat(500)} 체크인은 오후 3시부터 ${'나'.repeat(500)}`;
    const excerpt = cardExcerpt(text, ['체크인']);
    expect(excerpt).toContain('체크인은 오후 3시부터');
    expect(excerpt.startsWith('…')).toBe(true);
    expect(excerpt.endsWith('…')).toBe(true);
    expect(Array.from(excerpt).length).toBe(242);
  });
});

describe('buildSources', () => {
  const fileIdOf = (path: string) => Promise.resolve(`id:${path}` as FileId);

  it('shows a file found by both name and text once, as a body match', async () => {
    const path = join(root, '여행', '제주 숙소.md');
    const candidates = [
      { path, name: '제주 숙소.md', attached: false },
      { path: join(root, '숙소 사진.jpg'), name: '숙소 사진.jpg', attached: false },
    ];
    const sources = await buildSources({
      rootPath: root,
      attachedPaths: [],
      body: {
        hits: [
          { fileKey: '1:2', path, excerpt: '제주 숙소 체크인', matchedTerms: ['제주', '숙소'] },
        ],
        attachedLeads: [],
      },
      names: matchNames(candidates, ['제주', '숙소']),
      fileIdOf,
    });

    expect(sources.map(({ source }) => [source.number, source.name, source.matchedIn])).toEqual([
      [1, '제주 숙소.md', 'body'],
      [2, '숙소 사진.jpg', 'name'],
    ]);
    expect(sources[0]?.source.fileId).toBe('1:2');
    expect(sources[1]?.source).toMatchObject({
      fileId: `id:${join(root, '숙소 사진.jpg')}`,
      matchedTerms: ['숙소'],
    });
    expect(sources[1]?.source.excerpt).toBeUndefined();
  });

  it('shows an attached file that did not match as an attachment with its first text', async () => {
    const attached = join(root, '메모.md');
    const sources = await buildSources({
      rootPath: root,
      attachedPaths: [attached],
      body: {
        hits: [],
        attachedLeads: [
          { fileKey: '3:4', path: attached, excerpt: '우산을 챙겼다.', matchedTerms: [] },
        ],
      },
      names: [],
      fileIdOf,
    });
    expect(sources).toEqual([
      {
        source: expect.objectContaining({
          matchedIn: 'attachment',
          attached: true,
          excerpt: '우산을 챙겼다.',
        }) as unknown,
        text: '우산을 챙겼다.',
      },
    ]);
  });

  it('leaves out a file that disappeared, and numbers the rest without a gap', async () => {
    const gone = join(root, '제주 사라짐.md');
    const kept = join(root, '제주 남음.md');
    const sources = await buildSources({
      rootPath: root,
      attachedPaths: [],
      body: { hits: [], attachedLeads: [] },
      names: matchNames(
        [
          { path: gone, name: '제주 사라짐.md', attached: false },
          { path: kept, name: '제주 남음.md', attached: false },
        ],
        ['제주'],
      ),
      fileIdOf: (path) => Promise.resolve(path === gone ? undefined : ('5:6' as FileId)),
    });
    expect(sources.map(({ source }) => [source.number, source.path])).toEqual([[1, kept]]);
  });
});
