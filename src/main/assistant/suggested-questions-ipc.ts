import { IPC } from '../../shared/ipc-channels';
import { ipcInput } from '../../shared/ipc-schemas';
import { fail } from '../files/errors';
import { type ContentQuestionsFn, suggestedQuestions } from './suggested-questions';
import type { IpcMainLike } from '../ipc-main-like';

export type { IpcMainLike as SuggestedQuestionsIpcMainLike } from '../ipc-main-like';

/**
 * Handles `assistant.suggestedQuestions`. The path is validated with
 * `ipcInput.path`. A request is not cancelled by a later one: it never returns
 * `cancelled` (MVP spec "추천 질문 규칙"), and the renderer ignores the
 * questions of a folder it has left.
 */
export function registerSuggestedQuestionsIpc(
  ipcMain: IpcMainLike,
  contentQuestions: ContentQuestionsFn,
): void {
  ipcMain.handle(IPC.assistant.suggestedQuestions, async (_event, path) => {
    const parsed = ipcInput.path.safeParse(path);
    if (!parsed.success) return fail('invalid-input', parsed.error.message);
    return suggestedQuestions(parsed.data, contentQuestions).catch((error: unknown) =>
      fail('internal', error instanceof Error ? error.message : String(error), parsed.data),
    );
  });
}
