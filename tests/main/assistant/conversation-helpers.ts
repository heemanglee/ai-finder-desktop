import type { ConversationWorker } from '../../../src/main/assistant/conversations';
import { conversationCall } from '../../../src/workers/indexing/conversation-store';
import type { IndexStore } from '../../../src/workers/indexing/index-store';

/**
 * Answers conversation calls the way the indexing worker does, from a real
 * index database, in this process.
 */
export function storeWorker(store: () => IndexStore): ConversationWorker {
  return {
    request: (call) => {
      const current = store();
      return Promise.resolve(conversationCall(current.conversations, current, call));
    },
  };
}
