import type {
  Conversation,
  ConversationSource,
  ConversationSummary,
  ConversationTurn,
} from '../../shared/assistant';
import type { ApiErrorCode } from '../../shared/result';
import { columnFolders } from '../format';

// The wording of the conversation history. The functions here are pure so the
// text of each state can be tested without a browser. The failure wording is
// the MVP spec's "대화 기록을 불러오지 못할 때" (AIF-40).

/** What the history view shows below its heading. */
export type HistoryContent =
  /** The list. Null while `conversations()` is read, and after it was cancelled. */
  | { view: 'list'; conversations: ConversationSummary[] | null }
  /** `conversations()` failed: one line in place of the list. */
  | { view: 'list-failed'; message: string }
  | { view: 'detail'; conversation: Conversation }
  /** `conversation(id)` failed: the back button and one line in place of the conversation. */
  | { view: 'detail-failed'; message: string };

/** The list when there is no conversation yet, as in the prototype's `showHistory`. */
export const NO_CONVERSATIONS = '아직 질문한 대화가 없어요.';

/** The answer of a turn that was not answered (preload API, "대화 기록" 화면). */
export const INCOMPLETE_ANSWER = '답변이 완료되기 전에 기록된 질문입니다.';

const LIST_FAILED = '대화 기록을 불러오지 못했어요. 다시 열어 주세요.';
const CONVERSATION_NOT_FOUND = '이 대화를 찾을 수 없어요.';
const CONVERSATION_FAILED = '대화를 불러오지 못했어요. 다시 열어 주세요.';

/**
 * What the list shows when `conversations()` fails, or null for nothing
 * (`cancelled`). Every other code, and a rejected call (passed as `internal`),
 * has one wording: the history is read again when it is opened again.
 */
export function conversationsFailure(code: ApiErrorCode): string | null {
  return code === 'cancelled' ? null : LIST_FAILED;
}

/** What the detail shows when `conversation(id)` fails, or null for nothing (`cancelled`). */
export function conversationFailure(code: ApiErrorCode): string | null {
  if (code === 'cancelled') return null;
  return code === 'not-found' ? CONVERSATION_NOT_FOUND : CONVERSATION_FAILED;
}

/**
 * The folder of a conversation as the prototype writes it under the title:
 * `홈 / ai-finder`. Steps start at the home folder when the folder is inside it,
 * as the panel's scope line does.
 */
export function conversationFolder(rootPath: string, homePath: string | undefined): string {
  return columnFolders(rootPath, homePath)
    .map((step) => step.name)
    .join(' / ');
}

/**
 * A time in the local time zone as the prototype's `toLocaleString('ko-KR')`
 * writes it in Chromium: `2026. 12. 6. 오전 10:00:00`. It is written out here
 * because ICU builds differ (Node writes `2026/12/6 오전 10:00:00`).
 */
export function askedAtLabel(iso: string): string {
  const date = new Date(iso);
  const hours = date.getHours();
  const two = (value: number) => String(value).padStart(2, '0');
  const day = `${String(date.getFullYear())}. ${String(date.getMonth() + 1)}. ${String(date.getDate())}.`;
  const time = `${String(hours % 12 || 12)}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
  return `${day} ${hours < 12 ? '오전' : '오후'} ${time}`;
}

/** The line under a title in the list: when it was last asked, then its folder. */
export function summaryLine(summary: ConversationSummary, homePath: string | undefined): string {
  return `${askedAtLabel(summary.lastAskedAt)} · ${conversationFolder(summary.rootPath, homePath)}`;
}

/**
 * A source line of a saved answer: `[n] relative/folder/name · excerpt`. A file
 * that cannot be found now gets ` · 파일을 찾을 수 없어요` at the end.
 */
export function sourceLine(source: ConversationSource): string {
  const path = [...source.relativeFolder, source.name].join('/');
  const excerpt = source.excerpt ? ` · ${source.excerpt}` : '';
  const missing = source.fileState === 'missing' ? ' · 파일을 찾을 수 없어요' : '';
  return `[${String(source.number)}] ${path}${excerpt}${missing}`;
}

/** The answer text of a saved turn and its source lines. An incomplete turn has no source lines. */
export function savedAnswer(turn: ConversationTurn): { answer: string; sources: string[] } {
  if (turn.status === 'incomplete') return { answer: INCOMPLETE_ANSWER, sources: [] };
  return { answer: turn.answer, sources: turn.sources.map(sourceLine) };
}
