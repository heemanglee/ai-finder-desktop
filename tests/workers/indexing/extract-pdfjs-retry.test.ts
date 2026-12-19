import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { extractText } from '../../../src/workers/indexing/extract';

// pdfjs is loaded once per worker. A load that fails, as it did in the built app
// (AIF-71), is tried again on the next PDF instead of failing every PDF after it.

const loads = vi.hoisted(() => ({ count: 0 }));

vi.mock('pdfjs-dist/legacy/build/pdf.worker.mjs', async (importOriginal) => {
  loads.count += 1;
  if (loads.count === 1) throw new Error('pdfjs could not be loaded.');
  return importOriginal();
});

const fixture = (name: string) =>
  new Uint8Array(readFileSync(join(import.meta.dirname, '../../fixtures/pdf', name)));

it('loads pdfjs again on the next PDF after a failed load', async () => {
  // Vitest wraps the error a mock factory throws in its own message.
  await expect(extractText('pdf', fixture('arial-first.pdf'))).rejects.toThrow();
  const second = await extractText('pdf', fixture('apple-sd-gothic-neo-only.pdf'));
  expect(second).toHaveProperty('text', expect.stringContaining('제주 숙소 체크인') as unknown);
  expect(loads.count).toBe(2);
});
