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

/**
 * Whether a source file of a saved answer can still be found. It is checked by
 * `FileId` each time a conversation is opened, so a moved file is `available`
 * at its current path.
 */
export type SourceFileState = 'available' | 'missing';

/**
 * A source in a saved conversation. When the file is `available`, `path`,
 * `name`, and `relativeFolder` are its current values. When it is `missing`,
 * they are the values saved with the answer. The other fields are always the
 * saved values.
 */
export interface ConversationSource extends Source {
  fileState: SourceFileState;
}

/**
 * A question and, once it has been answered, its answer. A question is saved
 * as `incomplete` when it is asked, and becomes `answered` before `done` is
 * sent. It stays `incomplete` if the answer fails or the app quits.
 */
export type ConversationTurn = AnsweredTurn | IncompleteTurn;

/** The fields every turn has, answered or not. */
interface AskedQuestion {
  question: string;
  askedAt: string;
  attachedNames: string[];
}

interface AnsweredTurn extends AskedQuestion {
  status: 'answered';
  /** The whole answer. An answer that found nothing is answered with no sources. */
  answer: string;
  sources: ConversationSource[];
}

/** A question whose answer failed, or was not finished when the app quit. It has no answer text. */
interface IncompleteTurn extends AskedQuestion {
  status: 'incomplete';
}

export interface Conversation extends ConversationSummary {
  turns: ConversationTurn[];
}

export type ModelName = 'embedding' | 'answer';

/**
 * The size in bytes of each model file the app downloads (MVP spec "모델 출처").
 * Main pins them with the hashes, and the renderer falls back on them when it
 * has to show the install notice without a status from main.
 */
export const MODEL_FILE_BYTES: Readonly<Record<ModelName, number>> = {
  embedding: 634_554_272,
  answer: 3_032_091_584,
};

/**
 * The install state of one model. `totalBytes` is the size of the model file
 * pinned in the app, so the renderer can show sizes and progress in every state.
 */
export type ModelStatus =
  /** Not downloaded yet. */
  | { state: 'missing'; totalBytes: number }
  | { state: 'downloading'; receivedBytes: number; totalBytes: number }
  /**
   * Downloading stopped (network lost, disk full, or the app quit). The bytes
   * received stay on disk, and the next install resumes from them.
   */
  | { state: 'interrupted'; receivedBytes: number; totalBytes: number }
  /** The whole file arrived but its SHA-256 differed. The file was deleted. */
  | { state: 'verify-failed'; totalBytes: number }
  | { state: 'ready'; totalBytes: number };
