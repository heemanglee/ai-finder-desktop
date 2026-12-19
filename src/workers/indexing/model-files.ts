// File names of the models in the app's model folder (`<userData>/models`).
// The model installer in main (src/main/models) downloads and verifies them and
// saves them under these names, which need not match the names in the source
// repositories. Main checks them before a question is answered or a search
// scope job is made, and the indexing worker loads them.

/** KURE-v1 embedding model, Q8_0 GGUF, about 0.6 GB. */
export const EMBEDDING_MODEL_FILE = 'KURE-v1-Q8_0.gguf';

/** Qwen3.5-4B instruct answer model, Q4 GGUF, about 3 GB. */
export const ANSWER_MODEL_FILE = 'Qwen3.5-4B-Instruct-Q4_K_M.gguf';
