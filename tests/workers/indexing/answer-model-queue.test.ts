import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LlamaAnswerModel } from '../../../src/workers/indexing/answer-model';

/**
 * A stand-in for node-llama-cpp whose context has one sequence, like the real
 * one. A disposed sequence is given back only after a later tick, which is
 * when the real library frees it, so a new sequence asked for right after an
 * answer is not available.
 */
const fake = vi.hoisted(() => {
  const state = {
    sequencesLeft: 0,
    getSequenceCalls: 0,
    clearHistoryCalls: 0,
    /** Answers to give, in order. An Error is thrown instead of answered. */
    replies: [] as (string | Error)[],
    /** The user message each session was prompted with. */
    prompted: [] as string[],
  };

  class FakeSequence {
    disposed = false;
    clearHistory(): Promise<void> {
      state.clearHistoryCalls += 1;
      return Promise.resolve();
    }
    dispose(): void {
      this.disposed = true;
      setTimeout(() => {
        state.sequencesLeft += 1;
      }, 10);
    }
  }

  class FakeContext {
    getSequence(): FakeSequence {
      state.getSequenceCalls += 1;
      if (state.sequencesLeft === 0) throw new Error('No sequences left');
      state.sequencesLeft -= 1;
      return new FakeSequence();
    }
    dispose(): Promise<void> {
      return Promise.resolve();
    }
  }

  class LlamaChatSession {
    private readonly sequence: FakeSequence;
    constructor(options: { contextSequence: FakeSequence; autoDisposeSequence?: boolean }) {
      if (options.contextSequence.disposed) throw new Error('Sequence is disposed');
      this.sequence = options.contextSequence;
    }
    async prompt(user: string, options: { onTextChunk?: (text: string) => void }) {
      state.prompted.push(user);
      await new Promise((resolve) => setTimeout(resolve, 5));
      const reply = state.replies.shift() ?? '';
      if (reply instanceof Error) throw reply;
      options.onTextChunk?.(reply);
      return reply;
    }
    dispose(options?: { disposeSequence?: boolean }): void {
      if (options?.disposeSequence) this.sequence.dispose();
    }
  }

  class QwenChatWrapper {
    constructor(readonly options: unknown) {}
  }

  const getLlama = () =>
    Promise.resolve({
      loadModel: () =>
        Promise.resolve({
          createContext: () => {
            state.sequencesLeft = 1;
            return Promise.resolve(new FakeContext());
          },
          dispose: () => Promise.resolve(),
        }),
    });

  return { state, module: { getLlama, LlamaChatSession, QwenChatWrapper } };
});

vi.mock('node-llama-cpp', () => fake.module);

const prompt = (user: string) => ({ system: '근거로만 답한다.', user });

describe('the answer model queue', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aif-answer-queue-'));
  const modelPath = join(dir, 'answer.gguf');
  writeFileSync(modelPath, '');
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    fake.state.getSequenceCalls = 0;
    fake.state.clearHistoryCalls = 0;
    fake.state.replies = [];
    fake.state.prompted = [];
  });

  it('answers questions asked at the same time one after another, on one sequence', async () => {
    const model = new LlamaAnswerModel(modelPath);
    fake.state.replies = ['체크인은 오후 3시입니다 [1]', '체크아웃은 오전 11시입니다 [1]'];
    const answers = await Promise.all([
      model.write(prompt('체크인은 몇 시야?'), () => undefined),
      model.write(prompt('체크아웃은 몇 시야?'), () => undefined),
    ]);
    expect(answers).toEqual(['체크인은 오후 3시입니다 [1]', '체크아웃은 오전 11시입니다 [1]']);
    expect(fake.state.prompted).toEqual(['체크인은 몇 시야?', '체크아웃은 몇 시야?']);
    expect(fake.state.getSequenceCalls).toBe(1);
    // Each answer starts from an empty sequence.
    expect(fake.state.clearHistoryCalls).toBe(2);
    await model.dispose();
  });

  it('answers the next question after the one before it failed', async () => {
    const model = new LlamaAnswerModel(modelPath);
    fake.state.replies = [new Error('decode failed'), '체크아웃은 오전 11시입니다 [1]'];
    const [first, second] = await Promise.allSettled([
      model.write(prompt('체크인은 몇 시야?'), () => undefined),
      model.write(prompt('체크아웃은 몇 시야?'), () => undefined),
    ]);
    expect(first).toMatchObject({ status: 'rejected', reason: new Error('decode failed') });
    expect(second).toEqual({ status: 'fulfilled', value: '체크아웃은 오전 11시입니다 [1]' });
    await model.dispose();
  });

  it('answers a question asked right after the previous answer finished', async () => {
    const model = new LlamaAnswerModel(modelPath);
    fake.state.replies = ['첫 답변', '둘째 답변'];
    await expect(model.write(prompt('첫 질문'), () => undefined)).resolves.toBe('첫 답변');
    await expect(model.write(prompt('둘째 질문'), () => undefined)).resolves.toBe('둘째 답변');
    await model.dispose();
  });
});
