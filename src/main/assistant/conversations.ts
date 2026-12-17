import { randomUUID } from 'node:crypto';
import type { Result } from '../../shared/result';

/**
 * The conversations of this app run, for `assistant.ask`: a follow-up question
 * searches the folder fixed when its conversation began, not the folder it is
 * asked from (preload API, "대화 기록" step 2).
 *
 * Only that fixed folder is kept, in memory. Saving questions, answers, and
 * titles to the local database, and `conversations()` and `conversation(id)`,
 * belong to AIF-39, which replaces this class.
 */
export class ConversationFolders {
  private readonly rootPaths = new Map<string, string>();

  /**
   * The folder fixed when the conversation began. An unknown `conversationId`
   * is `not-found`, without a path.
   */
  rootPathOf(conversationId: string): Result<string> {
    const fixed = this.rootPaths.get(conversationId);
    if (fixed === undefined)
      return {
        ok: false,
        error: { code: 'not-found', message: `No conversation ${conversationId}.` },
      };
    return { ok: true, value: fixed };
  }

  /** Begins a conversation that searches `rootPath`, and returns its id. */
  start(rootPath: string): string {
    const id = randomUUID();
    this.rootPaths.set(id, rootPath);
    return id;
  }
}
