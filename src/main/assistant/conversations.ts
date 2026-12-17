import { basename } from 'node:path';
import type {
  Conversation,
  ConversationSource,
  ConversationSummary,
  ConversationTurn,
  Source,
} from '../../shared/assistant';
import type { FileId } from '../../shared/files';
import type { Result } from '../../shared/result';
import type {
  LocatedSource,
  SavedQuestion,
  StoredTurn,
  WorkerCall,
  WorkerCallResults,
} from '../../workers/indexing/protocol';
import { fileIdAt, relativeFolder } from './sources';

/** Characters of a conversation title before it is cut with `…`. */
const TITLE_CHARS = 42;

/**
 * The title of a conversation, made from its first question as the
 * prototype's `generatedTitle` does (preload API, "제목"): spaces are
 * collapsed, the ending `?`, `？`, `.`, `!` are dropped, and the first 42
 * code points are kept, with `…` when there were more. A question that is
 * only punctuation keeps its first 42 code points as they are.
 */
export function generatedTitle(question: string): string {
  const text = question
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[?？.!]+$/u, '');
  const kept = Array.from(text || question)
    .slice(0, TITLE_CHARS)
    .join('');
  return Array.from(text).length > TITLE_CHARS ? `${kept}…` : kept;
}

type ConversationMethod =
  'conversationRoot' | 'saveQuestion' | 'saveAnswer' | 'conversations' | 'conversation';

/** The part of the indexing worker that stores conversations. `IndexingWorker` is one. */
export interface ConversationWorker {
  request<M extends ConversationMethod>(
    call: Extract<WorkerCall, { method: M }>,
  ): Promise<Result<WorkerCallResults[M]>>;
}

/** A question as `ask` saves it. */
export interface AskedQuestion {
  /** The conversation it goes on, or undefined to start one. */
  conversationId: string | undefined;
  /** The folder a new conversation is fixed to. Unused for a follow-up. */
  rootPath: string;
  question: string;
  attachedPaths: readonly string[];
  askedAt: Date;
}

/**
 * Saved conversations (AIF-39). They are kept in the index database by the
 * indexing worker, and this class adds what main decides: the title, the
 * attached names, and, when a conversation is opened, whether each source
 * file is still there.
 */
export class Conversations {
  constructor(
    private readonly worker: ConversationWorker,
    private readonly fileIdOf: (path: string) => Promise<FileId | undefined> = fileIdAt,
  ) {}

  /**
   * The folder fixed when the conversation began. An unknown `conversationId`
   * is `not-found`, without a path.
   */
  rootPathOf(conversationId: string): Promise<Result<string>> {
    return this.worker.request({ method: 'conversationRoot', conversationId });
  }

  /**
   * Saves the question as an `incomplete` turn and makes its time the
   * conversation's `lastAskedAt` (preload API, "저장 규칙" steps 2 and 3).
   */
  saveQuestion(asked: AskedQuestion): Promise<Result<SavedQuestion>> {
    const common = {
      question: asked.question,
      askedAt: asked.askedAt.toISOString(),
      attachedNames: asked.attachedPaths.map((path) => basename(path)),
    };
    return this.worker.request({
      method: 'saveQuestion',
      record:
        asked.conversationId === undefined
          ? { ...common, title: generatedTitle(asked.question), rootPath: asked.rootPath }
          : { ...common, conversationId: asked.conversationId },
    });
  }

  /** Makes the turn `answered` with its whole answer and the sources sent for it, at once. */
  saveAnswer(turnId: number, answer: string, sources: Source[]): Promise<Result<null>> {
    return this.worker.request({ method: 'saveAnswer', turnId, answer, sources });
  }

  /** Every conversation, last asked first. */
  list(): Promise<Result<ConversationSummary[]>> {
    return this.worker.request({ method: 'conversations' });
  }

  /**
   * A conversation with its turns in the order asked. Each source is checked
   * now, and the saved conversation is left as it is (preload API, "근거 파일
   * 상태"): the file the index has for the source's current id, or the saved
   * path when the index does not have it, is `available` when the file at that
   * path has that id. Otherwise the source is `missing` with its saved values.
   */
  async open(conversationId: string): Promise<Result<Conversation>> {
    const stored = await this.worker.request({ method: 'conversation', conversationId });
    if (!stored.ok) return stored;
    const { turns, ...summary } = stored.value;
    return {
      ok: true,
      value: {
        ...summary,
        turns: await Promise.all(turns.map((turn) => this.turnOf(turn, summary.rootPath))),
      },
    };
  }

  private async turnOf(turn: StoredTurn, rootPath: string): Promise<ConversationTurn> {
    if (turn.status === 'incomplete') return turn;
    const sources = await Promise.all(
      turn.sources.map((source) => this.sourceOf(source, rootPath)),
    );
    return { ...turn, sources };
  }

  private async sourceOf(located: LocatedSource, rootPath: string): Promise<ConversationSource> {
    const { saved, currentFileId, indexedPath } = located;
    const path = indexedPath ?? saved.path;
    if ((await this.fileIdOf(path)) !== currentFileId) return { ...saved, fileState: 'missing' };
    return {
      ...saved,
      path,
      name: basename(path),
      relativeFolder: relativeFolder(rootPath, path),
      fileState: 'available',
    };
  }
}
