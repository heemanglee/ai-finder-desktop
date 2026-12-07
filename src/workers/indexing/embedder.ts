/**
 * Turns text into embedding vectors. The worker uses KURE-v1 through
 * node-llama-cpp; tests use a small deterministic stand-in.
 */
export interface Embedder {
  /** One vector per text, in order. Loads the model on first use. */
  embed(texts: string[]): Promise<Float32Array[]>;
}

/** Chunks embedded per call. The job checks for cancellation between calls. */
export const EMBEDDING_BATCH = 16;
