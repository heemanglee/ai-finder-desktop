import type { FileId } from './files';

export interface AskRequest {
  /** Continue this conversation, or start a new one when omitted. */
  conversationId?: string;
  /** The folder the conversation searches. It is fixed when the first question is asked. */
  rootPath: string;
  /** Files and folders dragged onto the panel. They are searched first. */
  attachedPaths: string[];
  question: string;
}

export interface AskStarted {
  requestId: string;
  conversationId: string;
}

/** The checklist shown while a question is answered. */
export type AnswerStage = 'scope' | 'match' | 'answer';

export interface Source {
  /** The number used in the answer, such as [1]. */
  number: number;
  fileId: FileId;
  path: string;
  name: string;
  /** Folder path relative to the conversation's root folder. Empty for the root itself. */
  relativeFolder: string[];
  /** Where the question matched. `attachment` means the item was attached without a match. */
  matchedIn: 'body' | 'name' | 'attachment';
  matchedTerms: string[];
  /** Text from the document that supports the answer. Absent for name-only matches. */
  excerpt?: string;
  attached: boolean;
}

/**
 * Events for one asked question. Stages arrive in the order `scope`, `match`,
 * `answer`. Sources arrive before the answer text, so the cards can show while
 * the answer is still being written. A failure while the scope is checked sends
 * `failed` without `match`.
 */
export type AnswerEvent =
  | { type: 'stage'; requestId: string; stage: 'scope' }
  | {
      type: 'stage';
      requestId: string;
      stage: 'match';
      /**
       * Files whose names are compared: every file below the conversation's
       * folder and the attached items, of any format, each counted once.
       * Folders are not counted. It is first known when the scope is checked.
       */
      candidateCount: number;
    }
  | { type: 'stage'; requestId: string; stage: 'answer' }
  | { type: 'sources'; requestId: string; sources: Source[] }
  | { type: 'answer-delta'; requestId: string; text: string }
  | { type: 'done'; requestId: string }
  | { type: 'failed'; requestId: string; message: string };

export interface ConversationSummary {
  id: string;
  title: string;
  rootPath: string;
  /** ISO 8601. The list is sorted by this, newest first. */
  lastAskedAt: string;
}

export interface ConversationTurn {
  question: string;
  askedAt: string;
  attachedNames: string[];
  answer: string;
  sources: Source[];
}

export interface Conversation extends ConversationSummary {
  turns: ConversationTurn[];
}

export type ModelName = 'embedding' | 'answer';

export type ModelStatus =
  | { state: 'missing' }
  | { state: 'downloading'; receivedBytes: number; totalBytes: number }
  | { state: 'verify-failed' }
  | { state: 'ready' };
