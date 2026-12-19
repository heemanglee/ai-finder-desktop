import { afterEach, expect, it, vi } from 'vitest';
import type { IndexEvent } from '../../../src/shared/search-scope';
import { Harness } from './engine-helpers';
import { REAL_FILES_TIMEOUT_MS } from '../../real-files-timeout';

// An error the extractor does not expect, as pdfjs threw in the built app (AIF-71),
// skips that one document instead of failing the whole job.

vi.mock('../../../src/workers/indexing/extract', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/workers/indexing/extract')>();
  return {
    ...actual,
    extractText: (kind: Parameters<typeof actual.extractText>[0], bytes: Uint8Array) =>
      new TextDecoder().decode(bytes).includes('추출 오류')
        ? Promise.reject(new Error('No "GlobalWorkerOptions.workerSrc" specified.'))
        : actual.extractText(kind, bytes),
  };
});

vi.setConfig({ testTimeout: REAL_FILES_TIMEOUT_MS, hookTimeout: REAL_FILES_TIMEOUT_MS });

let harness: Harness;

afterEach(async () => {
  await harness.close();
});

it('skips a document whose extraction throws as unreadable and publishes the rest', async () => {
  const log: string[] = [];
  harness = new Harness({ log: (message) => log.push(message) });
  harness.write('a.md', '분기 예산 회의록');
  harness.write('b.md', '추출 오류를 내는 문서');
  harness.write('c.txt', '출장 경비 정산');

  const job = await harness.engine.include(harness.root);
  const end = await harness.settled(job.id);

  expect(end).toMatchObject({ type: 'published' });
  const skipped = harness
    .eventsOf(job.id)
    .filter((e): e is Extract<IndexEvent, { type: 'document-skipped' }> => {
      return e.type === 'document-skipped';
    });
  expect(skipped).toMatchObject([{ path: harness.path('b.md'), reason: 'unreadable' }]);
  expect(harness.found('회의록')).toEqual([harness.path('a.md')]);
  expect(harness.found('정산')).toEqual([harness.path('c.txt')]);
  expect(harness.found('문서')).toEqual([]);
  expect(harness.engine.jobs()[0]).toMatchObject({
    status: 'done',
    done: 3,
    skipped: [{ path: harness.path('b.md'), reason: 'unreadable' }],
  });
  // The mark next to the name shows the skip as `failed` (AIF-65), both from the
  // engine's memory and from the stored reason after a restart.
  const marks = () =>
    harness.engine.itemStates(
      ['a.md', 'b.md', 'c.txt'].map((name) => ({ path: harness.path(name), folder: false })),
    );
  const expected = {
    [harness.path('a.md')]: { state: 'indexed' },
    [harness.path('b.md')]: { state: 'failed', reason: 'unreadable' },
    [harness.path('c.txt')]: { state: 'indexed' },
  };
  expect(marks()).toEqual(expected);
  harness.restart();
  expect(marks()).toEqual(expected);
  // The cause is kept with the path, without the document's text.
  expect(log).toEqual([
    `Could not read the text of ${harness.path('b.md')}: No "GlobalWorkerOptions.workerSrc" specified.`,
  ]);
});
