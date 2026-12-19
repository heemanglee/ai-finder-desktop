import { createHash } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MODEL_SOURCES } from '../../../src/main/models/sources';
import { ANSWER_MODEL_FILE, EMBEDDING_MODEL_FILE } from '../../../src/workers/indexing/model-files';

// The pinned sources must match the "모델 출처" table of the MVP spec (AIF-37):
// repository, commit, file, size, and SHA-256.

describe('pinned model sources', () => {
  it('downloads each model from its repository at the pinned commit', () => {
    expect(MODEL_SOURCES).toEqual([
      {
        name: 'embedding',
        fileName: EMBEDDING_MODEL_FILE,
        url: 'https://huggingface.co/mykor/KURE-v1-gguf/resolve/65128e4341eee21ccd8bc86c033fbc44ff7b4871/KURE-v1-Q8_0.gguf',
        sha256: '055cd596a1c1001fbe44cb4813b007396bc6e93b9fdfa7ce5004e92c03e96a3d',
        size: 634_554_272,
      },
      {
        name: 'answer',
        fileName: ANSWER_MODEL_FILE,
        url: 'https://huggingface.co/ggml-org/Qwen3.5-4B-GGUF/resolve/8d43d974efc48399cb58957ad49c8b26bf5a109c/Qwen3.5-4B-Q4_K_M.gguf',
        sha256: '217002fa8008ef4fc6d548353a3aebef055a96e6ff8e0e2c0953ef8254a89c14',
        size: 3_032_091_584,
      },
    ]);
  });

  it('adds up to the 3,666,645,856 bytes the install notice shows', () => {
    expect(MODEL_SOURCES.reduce((sum, source) => sum + source.size, 0)).toBe(3_666_645_856);
  });
});

function sha256Of(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => {
        resolve(hash.digest('hex'));
      });
  });
}

// The real model files are too large for the repository and CI, so these run
// only when AIF_MODEL_PATH and AIF_ANSWER_MODEL_PATH point to them.
const files: [string, string | undefined][] = [
  ['embedding', process.env.AIF_MODEL_PATH],
  ['answer', process.env.AIF_ANSWER_MODEL_PATH],
];

describe.each(files)('the real %s model file', (name, path) => {
  it.skipIf(!path)('has the pinned size and SHA-256', { timeout: 120_000 }, async () => {
    const source = MODEL_SOURCES.find((each) => each.name === name);
    expect(statSync(path ?? '').size).toBe(source?.size);
    expect(await sha256Of(path ?? '')).toBe(source?.sha256);
  });
});
