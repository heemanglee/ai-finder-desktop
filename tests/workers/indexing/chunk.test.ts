import { describe, expect, it } from 'vitest';
import { chunkText } from '../../../src/workers/indexing/chunk';

describe('chunking text', () => {
  it('keeps short text in one chunk', () => {
    expect(chunkText('체크인은 오후 3시입니다.')).toEqual(['체크인은 오후 3시입니다.']);
    expect(chunkText('')).toEqual([]);
  });

  it('breaks at paragraphs and keeps every chunk within the size', () => {
    const paragraphs = Array.from(
      { length: 30 },
      (_, i) => `${String(i)}번 문단. ${'내용 '.repeat(20)}`,
    );
    const chunks = chunkText(paragraphs.join('\n\n'), 200, 40);
    expect(chunks.length).toBeGreaterThan(5);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(200);
    for (const paragraph of paragraphs)
      expect(chunks.some((chunk) => chunk.includes(paragraph.trim()))).toBe(true);
  });

  it('repeats the end of the previous chunk at the start of the next', () => {
    const sentences = Array.from({ length: 12 }, (_, i) => `문장 ${String(i)}입니다. `);
    const chunks = chunkText(sentences.join(''), 60, 20);
    for (let i = 1; i < chunks.length; i++) {
      const previous = chunks[i - 1] ?? '';
      const first = (chunks[i] ?? '').split('. ')[0] ?? '';
      expect(previous).toContain(first);
    }
  });

  it('cuts a word longer than the chunk size', () => {
    const chunks = chunkText('가'.repeat(250), 100, 10);
    expect(chunks.map((c) => c.length)).toEqual([100, 100, 50]);
  });
});
