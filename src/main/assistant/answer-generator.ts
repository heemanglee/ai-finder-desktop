import type { Result } from '../../shared/result';
import type { AnswerPrompt } from '../../workers/indexing/protocol';
import type { IndexingWorker } from '../indexing-worker';

/**
 * Writes the answer to a question from its sources. MVP 1 has one kind: the
 * local Qwen3.5-4B model in the indexing worker. A remote API the user agrees
 * to can be added later as another implementation of this interface (MVP
 * spec, "모델과 실행 방식").
 */
export interface AnswerGenerator {
  /**
   * Starts getting ready to write, and resolves when ready. It is called when
   * the question is asked, so loading the model goes on while the sources are
   * found (MVP spec, "모델과 실행 방식"). Fails as `write` would.
   */
  prepare(): Promise<Result<null>>;
  /**
   * Streams the answer text to `onText` as it is written, and resolves with
   * the whole answer. Fails with `model-not-installed` when the model is missing.
   */
  write(prompt: AnswerPrompt, onText: (text: string) => void): Promise<Result<string>>;
}

/** The local answer model, which runs in the indexing worker process. */
export function localAnswerGenerator(worker: IndexingWorker): AnswerGenerator {
  return {
    prepare: () => worker.request({ method: 'prepareAnswer' }),
    write: (prompt, onText) => worker.request({ method: 'answer', prompt }, onText),
  };
}
