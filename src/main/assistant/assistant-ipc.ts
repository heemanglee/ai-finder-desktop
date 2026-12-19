import { access } from 'node:fs/promises';
import { join } from 'node:path';
import type { AnswerEvent } from '../../shared/assistant';
import { IPC } from '../../shared/ipc-channels';
import { ipcInput } from '../../shared/ipc-schemas';
import { ANSWER_MODEL_FILE, EMBEDDING_MODEL_FILE } from '../../workers/indexing/model-files';
import type { AssistantService } from './assistant-service';

/** The parts of the window's `webContents` used here. */
interface SenderLike {
  send(channel: string, payload: AnswerEvent): void;
  isDestroyed(): boolean;
}

/** The parts of `ipcMain` used here, so the handler can be tested without Electron. */
export interface AssistantIpcMainLike {
  handle(
    channel: string,
    listener: (event: { sender: SenderLike }, ...args: unknown[]) => unknown,
  ): void;
}

/** Whether both models are in `<userData>/models`. */
export async function modelsInstalledIn(userDataDir: string): Promise<boolean> {
  const files = [EMBEDDING_MODEL_FILE, ANSWER_MODEL_FILE].map((name) =>
    access(join(userDataDir, 'models', name)),
  );
  return Promise.all(files).then(
    () => true,
    () => false,
  );
}

/**
 * Handles `assistant.ask`, `conversations`, and `conversation`. The request is
 * validated with `ipcInput.ask`, and its answer events go only to the window
 * that asked. A conversation id is validated with `ipcInput.conversationId`.
 *
 * `folderSummary` needs no model and is handled in `folder-summary-ipc.ts`.
 * `suggestedQuestions` is another ticket's work and is not handled here yet.
 */
export function registerAssistantIpc(
  ipcMain: AssistantIpcMainLike,
  service: AssistantService,
): void {
  ipcMain.handle(IPC.assistant.ask, (event, request) => {
    const parsed = ipcInput.ask.safeParse(request);
    if (!parsed.success)
      return { ok: false, error: { code: 'invalid-input', message: parsed.error.message } };
    const { sender } = event;
    const { conversationId, ...rest } = parsed.data;
    return service.ask(
      conversationId === undefined ? rest : { ...rest, conversationId },
      (answerEvent) => {
        if (!sender.isDestroyed()) sender.send(IPC.assistant.event, answerEvent);
      },
    );
  });
  ipcMain.handle(IPC.assistant.conversations, () => service.conversationList());
  ipcMain.handle(IPC.assistant.conversation, (_event, id) => {
    const parsed = ipcInput.conversationId.safeParse(id);
    if (!parsed.success)
      return { ok: false, error: { code: 'invalid-input', message: parsed.error.message } };
    return service.conversation(parsed.data);
  });
}
