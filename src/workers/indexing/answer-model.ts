import { access } from 'node:fs/promises';
import type { LlamaContext, LlamaContextSequence, LlamaModel } from 'node-llama-cpp';
import { ModelNotInstalledError } from './llama-embedder';
import type { AnswerPrompt } from './protocol';

/** Writes an answer from a prompt, streaming its text as it is produced. */
export interface AnswerModel {
  /**
   * Starts loading the model so it is ready when the sources are. Resolves
   * when it is loaded, and rejects as `write` would when it cannot be.
   */
  prepare(): Promise<void>;
  /** Resolves with the whole answer after `onText` has received all of it. */
  write(prompt: AnswerPrompt, onText: (text: string) => void): Promise<string>;
  dispose(): Promise<void>;
}

/** Tokens for the instructions, up to five sources of about 800 characters, and the answer. */
const CONTEXT_TOKENS = 8192;
/** A short answer of a few sentences fits well within this. */
const MAX_ANSWER_TOKENS = 1024;
/**
 * The answer model is unloaded when no question has been asked for this long
 * (MVP spec, "모델과 실행 방식"). The worker process may exit earlier when it
 * is idle, which unloads both models.
 */
const ANSWER_IDLE_MS = 3 * 60 * 1000;

interface Loaded {
  model: LlamaModel;
  context: LlamaContext;
  /**
   * The context has room for one sequence, and every answer is written on it.
   * A disposed sequence is not given back to the context right away, so asking
   * the context for a new one per answer fails with "No sequences left" when
   * the next question is already waiting.
   */
  sequence: LlamaContextSequence;
}

/**
 * Qwen3.5-4B instruct through node-llama-cpp, with thinking turned off (MVP
 * spec, "모델과 실행 방식"). It is loaded when a question is asked (`prepare`)
 * and unloaded after `ANSWER_IDLE_MS` without one. Answers are written one at
 * a time, in the order they were asked.
 */
export class LlamaAnswerModel implements AnswerModel {
  private loading: Promise<Loaded> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private idleTimer: NodeJS.Timeout | undefined;
  /** Answers queued or being written. The model is not unloaded while any is. */
  private writing = 0;

  constructor(
    private readonly modelPath: string,
    private readonly idleMs = ANSWER_IDLE_MS,
  ) {}

  async prepare(): Promise<void> {
    clearTimeout(this.idleTimer);
    try {
      await this.load();
    } finally {
      // A question with no sources never writes, so the wait starts here too.
      if (this.writing === 0) this.armIdle();
    }
  }

  write(prompt: AnswerPrompt, onText: (text: string) => void): Promise<string> {
    this.writing += 1;
    clearTimeout(this.idleTimer);
    const run = this.queue.then(() => this.writeNow(prompt, onText));
    this.queue = run.catch(() => undefined);
    return run.finally(() => {
      this.writing -= 1;
      if (this.writing === 0) this.armIdle();
    });
  }

  async dispose(): Promise<void> {
    clearTimeout(this.idleTimer);
    const loading = this.loading;
    this.loading = undefined;
    if (!loading) return;
    const { model, context } = await loading.catch((): Partial<Loaded> => ({}));
    await context?.dispose();
    await model?.dispose();
  }

  private async writeNow(prompt: AnswerPrompt, onText: (text: string) => void): Promise<string> {
    const { sequence } = await this.load();
    const { LlamaChatSession, QwenChatWrapper } = await import('node-llama-cpp');
    // Each question starts from an empty sequence, so an earlier answer, even
    // one that failed partway, is not part of this one.
    await sequence.clearHistory();
    const session = new LlamaChatSession({
      contextSequence: sequence,
      autoDisposeSequence: false,
      systemPrompt: prompt.system,
      // `discourage` and a zero thought budget keep the model from thinking.
      chatWrapper: new QwenChatWrapper({ variation: '3.5', thoughts: 'discourage' }),
    });
    try {
      return await session.prompt(prompt.user, {
        maxTokens: MAX_ANSWER_TOKENS,
        budgets: { thoughtTokens: 0 },
        onTextChunk: onText,
      });
    } finally {
      session.dispose({ disposeSequence: false });
    }
  }

  private armIdle(): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => void this.dispose(), this.idleMs);
    // The timer alone does not keep the worker process running.
    this.idleTimer.unref();
  }

  private load(): Promise<Loaded> {
    this.loading ??= this.open().catch((error: unknown) => {
      // Let the next question try again, for example after the model is installed.
      this.loading = undefined;
      throw error;
    });
    return this.loading;
  }

  private async open(): Promise<Loaded> {
    try {
      await access(this.modelPath);
    } catch {
      throw new ModelNotInstalledError(this.modelPath);
    }
    const { getLlama } = await import('node-llama-cpp');
    const llama = await getLlama();
    const model = await llama.loadModel({ modelPath: this.modelPath });
    const context = await model.createContext({ contextSize: CONTEXT_TOKENS, sequences: 1 });
    return { model, context, sequence: context.getSequence() };
  }
}
