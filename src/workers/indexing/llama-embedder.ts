import { access } from 'node:fs/promises';
import type { LlamaEmbeddingContext, LlamaModel } from 'node-llama-cpp';
import type { Embedder } from './embedder';

/**
 * File name of the KURE-v1 embedding model in the app's model folder (Q8_0
 * GGUF, about 0.6 GB). Downloading and verifying it belongs to the model
 * installer (AIF-37).
 */
export const EMBEDDING_MODEL_FILE = 'KURE-v1-Q8_0.gguf';

/**
 * Tokens per embedding call. A chunk has at most 800 characters, which stays
 * under 1,000 tokens even for text without Korean.
 */
const CONTEXT_TOKENS = 2048;

export class ModelNotInstalledError extends Error {
  constructor(path: string) {
    super(`model-not-installed: ${path}`);
  }
}

/**
 * KURE-v1 through node-llama-cpp, running in the indexing worker. The model is
 * loaded on the first `embed` call, so a job that finds nothing to process
 * never loads it. The worker process exits when idle to unload it.
 */
export class LlamaEmbedder implements Embedder {
  private loading: Promise<{ model: LlamaModel; context: LlamaEmbeddingContext }> | undefined;

  constructor(private readonly modelPath: string) {}

  async embed(texts: string[]): Promise<Float32Array[]> {
    const { context } = await this.load();
    const vectors: Float32Array[] = [];
    for (const text of texts) {
      const embedding = await context.getEmbeddingFor(text);
      vectors.push(Float32Array.from(embedding.vector));
    }
    return vectors;
  }

  async dispose(): Promise<void> {
    const loading = this.loading;
    this.loading = undefined;
    if (!loading) return;
    const { model, context } = await loading;
    await context.dispose();
    await model.dispose();
  }

  private load(): Promise<{ model: LlamaModel; context: LlamaEmbeddingContext }> {
    this.loading ??= this.open().catch((error: unknown) => {
      // Let the next job try again, for example after the model is installed.
      this.loading = undefined;
      throw error;
    });
    return this.loading;
  }

  private async open(): Promise<{ model: LlamaModel; context: LlamaEmbeddingContext }> {
    try {
      await access(this.modelPath);
    } catch {
      throw new ModelNotInstalledError(this.modelPath);
    }
    // Loaded on first use: the native library is large and most worker starts do not need it.
    const { getLlama } = await import('node-llama-cpp');
    const llama = await getLlama();
    const model = await llama.loadModel({ modelPath: this.modelPath });
    const context = await model.createEmbeddingContext({ contextSize: CONTEXT_TOKENS });
    return { model, context };
  }
}
