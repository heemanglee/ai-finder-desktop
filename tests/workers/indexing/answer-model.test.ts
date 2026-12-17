import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { answerPrompt } from '../../../src/main/assistant/answer-prompt';
import { LlamaAnswerModel } from '../../../src/workers/indexing/answer-model';
import { ModelNotInstalledError } from '../../../src/workers/indexing/llama-embedder';
import type { Source } from '../../../src/shared/assistant';
import type { FileId } from '../../../src/shared/files';

const source: Source = {
  number: 1,
  fileId: '1:2' as FileId,
  path: '/홈/여행/제주 예약 확인서.pdf',
  name: '제주 예약 확인서.pdf',
  relativeFolder: ['여행'],
  matchedIn: 'body',
  matchedTerms: ['제주', '숙소', '체크인'],
  attached: false,
};

const prompt = answerPrompt('제주 숙소 체크인은 몇 시야?', [
  {
    source,
    text: '제주 바다 숙소 예약 확인서\n체크인은 오후 3시부터, 체크아웃은 오전 11시까지입니다.',
  },
]);

describe('the Qwen answer model without the model file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aif-answer-'));
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reports that the model is not installed, every time it is asked', async () => {
    const model = new LlamaAnswerModel(join(dir, 'answer.gguf'));
    await expect(model.write(prompt, () => undefined)).rejects.toBeInstanceOf(
      ModelNotInstalledError,
    );
    // A failed load is not remembered, so a question after the install can load it.
    await expect(model.write(prompt, () => undefined)).rejects.toThrow(/^model-not-installed: /);
    await model.dispose();
  });

  it('reports that the model is not installed when asked to prepare', async () => {
    const model = new LlamaAnswerModel(join(dir, 'answer.gguf'));
    await expect(model.prepare()).rejects.toBeInstanceOf(ModelNotInstalledError);
    await model.dispose();
  });
});

/**
 * The real Qwen3.5-4B model. It is about 3 GB and is not downloaded by the
 * tests, so this runs only when AIF_ANSWER_MODEL_PATH points to the GGUF file.
 */
const modelPath = process.env.AIF_ANSWER_MODEL_PATH;

describe.skipIf(!modelPath)('the Qwen answer model with the model file', () => {
  const model = new LlamaAnswerModel(modelPath ?? '');
  afterAll(() => model.dispose());

  it('answers the prototype question from its source, with the source number and no thinking', async () => {
    const pieces: string[] = [];
    const answer = await model.write(prompt, (text) => pieces.push(text));
    expect(pieces.join('')).toBe(answer);
    expect(answer).toMatch(/3시|15시|세 시/);
    expect(answer).toContain('[1]');
    expect(answer).not.toMatch(/<think>/);
  }, 300_000);

  it('answers a question asked while another is being answered, after it', async () => {
    const second = answerPrompt('제주 숙소 체크아웃은 몇 시야?', [
      { source, text: '제주 바다 숙소 예약 확인서\n체크아웃은 오전 11시까지입니다.' },
    ]);
    const finished: string[] = [];
    const [first, next] = await Promise.all([
      model.write(prompt, () => undefined).then((answer) => (finished.push('first'), answer)),
      model.write(second, () => undefined).then((answer) => (finished.push('second'), answer)),
    ]);
    expect(finished).toEqual(['first', 'second']);
    expect(first).toMatch(/3시|15시|세 시/);
    expect(next).toMatch(/11시|오전 열한 시/);
    // The second answer does not carry over the first conversation.
    expect(next).not.toMatch(/3시|15시/);
  }, 300_000);
});
