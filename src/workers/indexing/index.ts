// Entry point of the indexing worker, started by main with utilityProcess.fork.
// It owns the index database and runs search scope jobs; main talks to it
// through the messages in protocol.ts.
import { mkdirSync } from 'node:fs';
import { join, sep } from 'node:path';
import { LlamaAnswerModel } from './answer-model';
import { startHost } from './host';
import { IndexStore } from './index-store';
import { LlamaEmbedder } from './llama-embedder';
import { ANSWER_MODEL_FILE, EMBEDDING_MODEL_FILE } from './model-files';

const dataDir = process.argv[2];
if (!dataDir)
  throw new Error('The indexing worker needs the app data folder as its first argument.');
mkdirSync(dataDir, { recursive: true });

const store = new IndexStore(join(dataDir, 'index.db'), { separator: sep === '\\' ? '\\' : '/' });
const embedder = new LlamaEmbedder(join(dataDir, 'models', EMBEDDING_MODEL_FILE));
const answerModel = new LlamaAnswerModel(join(dataDir, 'models', ANSWER_MODEL_FILE));

startHost({
  port: {
    post: (message) => {
      process.parentPort.postMessage(message);
    },
    onMessage: (listener) => {
      process.parentPort.on('message', (event) => {
        listener(event.data);
      });
    },
  },
  store,
  embedder,
  answerModel,
  exit: () => {
    store.close();
    void Promise.allSettled([embedder.dispose(), answerModel.dispose()]).finally(() =>
      process.exit(0),
    );
  },
});
