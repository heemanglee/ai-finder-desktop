import type { ConversationSummary, Source } from '../../shared/assistant';
import type { Result } from '../../shared/result';
import type {
  IncludedItem,
  IndexEvent,
  IndexJob,
  ItemSearchState,
} from '../../shared/search-scope';

/**
 * A file whose FileId changed while it stayed the same file: the editor's save
 * writes a temporary file and renames it over the original, so the path gets a
 * new OS file number (AIF-57).
 */
export interface FileIdChange {
  previousId: string;
  fileId: string;
}

/**
 * A change the app itself made to files: a file operation (copy, new folder,
 * move, rename, trash) or a save in the editor. Main forwards it so the search
 * scope follows the files without waiting for a manual refresh (AIF-34).
 * `created` is a new item, `changed` an item whose content was saved. A save
 * carries the FileIds it replaced in `idChanges`; the worker records them at
 * once, also for files outside the search scope.
 */
export type FileChange =
  | { type: 'created' | 'trashed'; paths: string[] }
  | { type: 'changed'; paths: string[]; idChanges?: FileIdChange[] }
  | { type: 'moved'; moves: { fromPath: string; toPath: string }[] };

/**
 * Messages between main and the indexing worker. Main validates renderer input
 * before sending a request, and the worker answers each request with a Result.
 */
export type WorkerCall =
  | { method: 'include'; path: string }
  | { method: 'exclude'; path: string }
  | { method: 'includedItems' }
  | { method: 'fileChanged'; change: FileChange }
  | { method: 'refresh' }
  /** The marks next to names (`searchScope.itemStates`) of items main found on disk. */
  | { method: 'itemStates'; items: MarkedItem[] }
  | { method: 'cancelJob'; jobId: string }
  | { method: 'confirmJob'; jobId: string }
  | ({ method: 'search' } & BodySearchRequest)
  /** Starts loading the answer model when a question is asked (AIF-43). */
  | { method: 'prepareAnswer' }
  | { method: 'answer'; prompt: AnswerPrompt }
  /** Saved conversations (AIF-39). They live in the index database, which only the worker opens. */
  | { method: 'conversationRoot'; conversationId: string }
  | { method: 'saveQuestion'; record: QuestionRecord }
  | { method: 'saveAnswer'; turnId: number; answer: string; sources: Source[] }
  | { method: 'conversations' }
  | { method: 'conversation'; conversationId: string }
  /** The document content questions stored for a folder with the published index (AIF-44). */
  | { method: 'folderQuestions'; folder: string };

/**
 * An item whose mark main asks for, with its kind as the file list shows it:
 * a symbolic link takes the kind of what it points to (`list-folder.ts`).
 */
export interface MarkedItem {
  path: string;
  folder: boolean;
}

/**
 * A question to save as an `incomplete` turn. With `conversationId` it goes
 * on that conversation; without it, it starts one with `title` and `rootPath`.
 */
export type QuestionRecord = {
  question: string;
  /** ISO 8601. It also becomes the conversation's `lastAskedAt`. */
  askedAt: string;
  attachedNames: string[];
} & ({ conversationId: string } | { title: string; rootPath: string });

/** Where a saved question went. `turnId` is used to save its answer. */
export interface SavedQuestion {
  conversationId: string;
  turnId: number;
}

/**
 * A saved source with what the index knows of its file now. Main checks the
 * file on disk and fills in `fileState` from this (preload API, "근거 파일 상태").
 */
export interface LocatedSource {
  /** The source as saved with the answer. */
  saved: Source;
  /** The saved `fileId` after following the id change records once. */
  currentFileId: string;
  /** The path of `currentFileId` in the published index, or undefined when it is not indexed. */
  indexedPath: string | undefined;
}

interface StoredQuestion {
  question: string;
  askedAt: string;
  attachedNames: string[];
}

export type StoredTurn =
  | (StoredQuestion & { status: 'answered'; answer: string; sources: LocatedSource[] })
  | (StoredQuestion & { status: 'incomplete' });

export interface StoredConversation extends ConversationSummary {
  turns: StoredTurn[];
}

/**
 * A body search for a question (AIF-43). Only published files at or under the
 * `within` paths that are in the search scope are searched.
 */
export interface BodySearchRequest {
  /** The question, embedded for the vector search. */
  question: string;
  /** Words from the question for the keyword search. */
  terms: string[];
  /** The conversation's folder and the attached items. */
  within: string[];
  /** Attached files, whose first chunk is returned when they did not match. */
  attachedFiles: string[];
}

/** A published document that matched the question. */
export interface BodyHit {
  /** The OS file number, the same value as the file's `FileId`. */
  fileKey: string;
  path: string;
  /** The chunk that matched best. */
  excerpt: string;
  /** Question terms the excerpt contains. */
  matchedTerms: string[];
}

export interface BodySearchResult {
  /** Best match first. */
  hits: BodyHit[];
  /** The first chunk of attached files that are indexed but did not match. */
  attachedLeads: BodyHit[];
}

/** What the answer model is asked: instructions and the question with its sources. */
export interface AnswerPrompt {
  system: string;
  user: string;
}

/** A document content question stored for a folder (MVP spec "추천 질문 규칙", rank 1). */
export interface FolderQuestion {
  /** The published file the question is about. */
  path: string;
  question: string;
}

/** What each call resolves to. */
export interface WorkerCallResults {
  include: IndexJob;
  exclude: null;
  includedItems: IncludedItem[];
  /** The job queued to follow the change, or null when the change is outside the search scope. */
  fileChanged: IndexJob | null;
  refresh: IndexJob;
  /** The mark of each item, by its path. */
  itemStates: Record<string, ItemSearchState>;
  cancelJob: null;
  confirmJob: IndexJob;
  search: BodySearchResult;
  /** Answers once the answer model is loaded. */
  prepareAnswer: null;
  /** The whole answer. Its text also streams as `answer-text` messages while it is written. */
  answer: string;
  conversationRoot: string;
  saveQuestion: SavedQuestion;
  saveAnswer: null;
  conversations: ConversationSummary[];
  conversation: StoredConversation;
  folderQuestions: FolderQuestion[];
}

export type ToWorker =
  | ({ type: 'request'; id: number } & WorkerCall)
  /** Main asks the worker to exit, after an idle notice or when the app quits. */
  | { type: 'shutdown' };

export type FromWorker =
  | { type: 'response'; id: number; result: Result<unknown> }
  | { type: 'event'; event: IndexEvent }
  /** Text of the answer the request `id` is writing, as the model produces it. */
  | { type: 'answer-text'; id: number; text: string }
  /**
   * No job has run for the idle time. Main replies with `shutdown` unless it
   * has a request in flight, so the process exits and the model is unloaded.
   */
  | { type: 'idle' };
