import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { EMBEDDING_DIMENSIONS } from '../../../src/workers/indexing/index-store';
import {
  LlamaEmbedder,
  ModelNotInstalledError,
} from '../../../src/workers/indexing/llama-embedder';

/**
 * The real KURE-v1 model. It is about 0.6 GB and is not downloaded by the
 * tests, so these run only when AIF_MODEL_PATH points to the GGUF file.
 */
const modelPath = process.env.AIF_MODEL_PATH;

function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return dot / Math.sqrt(na * nb);
}

describe('the KURE-v1 embedder without the model file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aif-embedder-'));
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reports that the model is not installed, every time it is asked', async () => {
    const embedder = new LlamaEmbedder(join(dir, 'KURE-v1-Q8_0.gguf'));
    await expect(embedder.embed(['제주 숙소'])).rejects.toBeInstanceOf(ModelNotInstalledError);
    // A failed load is not remembered, so a job after the model install can load it.
    await expect(embedder.embed(['제주 숙소'])).rejects.toThrow(/^model-not-installed: /);
    await embedder.dispose();
  });
});

describe.skipIf(!modelPath)('the KURE-v1 embedder with the model file', () => {
  const embedder = new LlamaEmbedder(modelPath ?? '');
  afterAll(() => embedder.dispose());

  it('returns one vector per text with the index dimensions', async () => {
    const vectors = await embedder.embed([
      '제주 숙소 체크인은 오후 세 시부터다.',
      '숙소에 언제 들어갈 수 있나요?',
      '분기 예산 회의에서 마케팅 비용을 검토했다.',
    ]);
    expect(vectors).toHaveLength(3);
    for (const vector of vectors) expect(vector).toHaveLength(EMBEDDING_DIMENSIONS);

    const [checkIn, question, budget] = vectors as [Float32Array, Float32Array, Float32Array];
    expect(cosine(checkIn, question)).toBeGreaterThan(cosine(budget, question));
  }, 60_000);

  it('loads the model again after it was unloaded', async () => {
    await embedder.dispose();
    const [vector] = await embedder.embed(['다시 불러오기']);
    expect(vector).toHaveLength(EMBEDDING_DIMENSIONS);
  }, 60_000);
});
