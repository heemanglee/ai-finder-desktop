import { MODEL_FILE_BYTES, type ModelName } from '../../shared/assistant';
import { ANSWER_MODEL_FILE, EMBEDDING_MODEL_FILE } from '../../workers/indexing/model-files';

/** Where one model file comes from, and what it must hash to. */
export interface ModelSource {
  name: ModelName;
  /** The file name in the app's model folder, which the indexing worker loads. */
  fileName: string;
  url: string;
  /** Lowercase hex SHA-256 of the whole file. */
  sha256: string;
  /** File size in bytes. */
  size: number;
}

/** The download address of a file at a fixed Hugging Face commit. */
function huggingFace(repository: string, revision: string, file: string): string {
  return `https://huggingface.co/${repository}/resolve/${revision}/${file}`;
}

/**
 * The model files the app downloads, pinned to a repository commit and the
 * file's SHA-256 so a later change to the repository cannot change what users
 * get. The values follow the "모델 출처" table of the MVP spec (AIF-37, project
 * repository PR #22). Neither model maker publishes GGUF files, so these are
 * converted copies, accepted as the source by the user on 2026-12-17:
 *
 * - KURE-v1 (nlpai-lab) Q8_0 from huggingface.co/mykor/KURE-v1-gguf,
 *   `KURE-v1-Q8_0.gguf` at commit 65128e4341eee21ccd8bc86c033fbc44ff7b4871.
 * - Qwen3.5-4B (Qwen team) Q4_K_M from huggingface.co/ggml-org/Qwen3.5-4B-GGUF,
 *   `Qwen3.5-4B-Q4_K_M.gguf` at commit 8d43d974efc48399cb58957ad49c8b26bf5a109c.
 *
 * Both hashes and sizes match the repository's LFS records at those commits
 * (checked 2026-12-19) and the files measured in AIF-43
 * (`eval/results/2026-12-17-macos-arm64-aif43-first-search.json`). Embedding
 * comes first: it is smaller, and the search scope needs only it.
 */
export const MODEL_SOURCES: readonly ModelSource[] = [
  {
    name: 'embedding',
    fileName: EMBEDDING_MODEL_FILE,
    url: huggingFace(
      'mykor/KURE-v1-gguf',
      '65128e4341eee21ccd8bc86c033fbc44ff7b4871',
      'KURE-v1-Q8_0.gguf',
    ),
    sha256: '055cd596a1c1001fbe44cb4813b007396bc6e93b9fdfa7ce5004e92c03e96a3d',
    size: MODEL_FILE_BYTES.embedding,
  },
  {
    name: 'answer',
    fileName: ANSWER_MODEL_FILE,
    url: huggingFace(
      'ggml-org/Qwen3.5-4B-GGUF',
      '8d43d974efc48399cb58957ad49c8b26bf5a109c',
      'Qwen3.5-4B-Q4_K_M.gguf',
    ),
    sha256: '217002fa8008ef4fc6d548353a3aebef055a96e6ff8e0e2c0953ef8254a89c14',
    size: MODEL_FILE_BYTES.answer,
  },
];
