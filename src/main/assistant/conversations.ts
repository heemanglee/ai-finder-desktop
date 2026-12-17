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
   * The conversation a question belongs to and the folder it searches. A new
   * conversation fixes `rootPath`. An unknown `conversationId` is `not-found`.
   */
  begin(
    conversationId: string | undefined,
    rootPath: string,
  ): Result<{ conversationId: string; rootPath: string }> {
    if (conversationId === undefined) {
      const id = randomUUID();
      this.rootPaths.set(id, rootPath);
      return { ok: true, value: { conversationId: id, rootPath } };
    }
    const fixed = this.rootPaths.get(conversationId);
    if (fixed === undefined)
      return {
        ok: false,
        error: { code: 'not-found', message: `No conversation ${conversationId}.` },
      };
    return { ok: true, value: { conversationId, rootPath: fixed } };
  }
}
