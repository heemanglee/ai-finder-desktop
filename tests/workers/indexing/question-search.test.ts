import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EMBEDDING_DIMENSIONS } from '../../../src/workers/indexing/index-store';
import { LlamaEmbedder } from '../../../src/workers/indexing/llama-embedder';
import { searchBodies } from '../../../src/workers/indexing/question-search';
import { QuestionIndex } from './question-helpers';

const QUESTION = '제주 숙소 체크인은 몇 시야?';
const TERMS = ['제주', '숙소', '체크인'];

let index: QuestionIndex;

beforeEach(() => {
  index = new QuestionIndex();
});

afterEach(() => {
  index.close();
});

function search(within: string[], attachedFiles: string[] = []) {
  return searchBodies(index.store, index.embedder, {
    question: QUESTION,
    terms: TERMS,
    within,
    attachedFiles,
  });
}

describe('searchBodies', () => {
  it('finds the document that answers the question, with the matching chunk and terms', async () => {
    const booking = index.write(
      '여행/제주 예약 확인서.md',
      '제주 바다 숙소 예약 확인서. 체크인은 오후 3시부터, 체크아웃은 오전 11시까지입니다.',
    );
    index.write('업무/예산 회의.md', '다음 분기 예산 회의에서 비용을 검토했다.');
    await index.include(index.root);

    const { hits } = await search([index.root]);

    expect(hits.map((hit) => hit.path)).toEqual([booking]);
    expect(hits[0]?.excerpt).toContain('체크인은 오후 3시부터');
    expect(hits[0]?.matchedTerms).toEqual(TERMS);
  });

  it('searches only below the conversation folder and the attached items', async () => {
    const inside = index.write('여행/숙소.md', '제주 숙소 체크인 안내');
    const outside = index.write('보관/예전 숙소.md', '제주 숙소 체크인은 오후 2시였다.');
    const attached = index.write('보관/첨부 숙소.md', '호텔 체크인은 오후 4시.');
    await index.include(index.root);

    const fromFolder = await search([index.path('여행')]);
    expect(fromFolder.hits.map((hit) => hit.path)).toEqual([inside]);

    const withAttachment = await search([index.path('여행'), attached], [attached]);
    expect(withAttachment.hits.map((hit) => hit.path).sort()).toEqual([attached, inside].sort());
    expect(withAttachment.hits.map((hit) => hit.path)).not.toContain(outside);
  });

  it('does not use text taken out of the search scope or never put in it', async () => {
    index.write('포함/숙소.md', '제주 숙소 체크인은 오후 3시.');
    index.write('제외/숙소.md', '제주 숙소 체크인은 오후 5시.');
    index.write('밖/숙소.md', '제주 숙소 체크인은 오후 6시.');
    await index.include(index.path('포함'));
    await index.include(index.path('제외'));
    index.exclude(index.path('제외'));

    const { hits } = await search([index.root]);

    expect(hits.map((hit) => hit.path)).toEqual([index.path('포함/숙소.md')]);
  });

  it('finds nothing when no document is about the question', async () => {
    index.write('업무/예산 회의.md', '다음 분기 예산 회의에서 비용을 검토했다.');
    index.write('일기.md', '오늘은 비가 왔다.');
    await index.include(index.root);

    await expect(search([index.root])).resolves.toEqual({ hits: [], attachedLeads: [] });
  });

  it('returns the first chunk of an attached document that did not match', async () => {
    const memo = index.write('메모.md', '오늘은 비가 왔다. 우산을 챙겼다.');
    await index.include(index.root);

    const { hits, attachedLeads } = await search([index.root, memo], [memo]);

    expect(hits).toEqual([]);
    expect(attachedLeads).toEqual([
      expect.objectContaining({ path: memo, excerpt: expect.stringContaining('우산') as unknown }),
    ]);
  });
});

/**
 * The real KURE-v1 model, which only runs when AIF_MODEL_PATH points to its
 * GGUF file. It checks that the vector distance limit keeps the related
 * document and drops the unrelated ones.
 */
const modelPath = process.env.AIF_MODEL_PATH;

describe.skipIf(!modelPath)('searchBodies with KURE-v1', () => {
  const embedder = new LlamaEmbedder(modelPath ?? '');
  let real: QuestionIndex;

  beforeAll(async () => {
    real = new QuestionIndex({ embedder, dimensions: EMBEDDING_DIMENSIONS });
    real.write(
      '여행/제주 예약 확인서.md',
      '제주 바다 숙소 예약 확인서. 입실은 오후 3시부터, 퇴실은 오전 11시까지입니다.',
    );
    real.write('업무/분기 회의록.md', '다음 분기 마케팅 예산과 채용 계획을 검토했다.');
    real.write('요리/김치찌개.md', '돼지고기와 묵은지를 볶은 뒤 물을 붓고 끓인다.');
    await real.include(real.root);
  }, 120_000);

  afterAll(async () => {
    real.close();
    await embedder.dispose();
  });

  it('finds the booking by meaning first and leaves unrelated documents out', async () => {
    const { hits } = await searchBodies(real.store, real.embedder, {
      question: '숙소에 몇 시부터 들어갈 수 있어?',
      terms: ['숙소에', '들어갈'],
      within: [real.root],
      attachedFiles: [],
    });
    expect(hits[0]?.path).toBe(real.path('여행/제주 예약 확인서.md'));
    expect(hits.map((hit) => hit.path)).not.toContain(real.path('요리/김치찌개.md'));
  }, 60_000);
});
