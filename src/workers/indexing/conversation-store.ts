import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { ConversationSummary, Source } from '../../shared/assistant';
import type { Result } from '../../shared/result';
import type {
  LocatedSource,
  QuestionRecord,
  SavedQuestion,
  StoredConversation,
  StoredTurn,
  WorkerCall,
  WorkerCallResults,
} from './protocol';

/**
 * Saved conversations: questions, answers, and their sources (AIF-39). They
 * live in the index database next to the index, as the MVP spec's "로컬 저장소"
 * says, so a conversation can find its source files by `FileId` in the index's
 * file table and id change records.
 *
 * A question is saved `incomplete` when it is asked, and becomes `answered`
 * with its whole answer and sources in one statement before `done` is sent
 * (preload API, "대화 기록 > 저장 규칙"). Nothing else changes a saved turn, so
 * a failed answer or a quit leaves it `incomplete` without any streamed text.
 */
export class ConversationStore {
  constructor(private readonly db: Database.Database) {
    db.exec(`
      -- seq is the creation order: of two conversations last asked at the same
      -- time, the one made later comes first.
      CREATE TABLE IF NOT EXISTS conversations (
        seq INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        root_path TEXT NOT NULL,
        last_asked_at TEXT NOT NULL
      );
      -- Turns come back in the order they were asked, which is id order.
      -- attached_names and sources are JSON arrays. answer and sources are
      -- set only when status is 'answered'.
      CREATE TABLE IF NOT EXISTS conversation_turns (
        id INTEGER PRIMARY KEY,
        conversation_seq INTEGER NOT NULL REFERENCES conversations(seq) ON DELETE CASCADE,
        question TEXT NOT NULL,
        asked_at TEXT NOT NULL,
        attached_names TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('incomplete', 'answered')),
        answer TEXT,
        sources TEXT
      );
      CREATE INDEX IF NOT EXISTS conversation_turns_conversation
        ON conversation_turns(conversation_seq);
    `);
  }

  /** The folder fixed when the conversation began, or undefined for an unknown id. */
  rootPathOf(conversationId: string): string | undefined {
    const row = this.db
      .prepare('SELECT root_path AS rootPath FROM conversations WHERE id = ?')
      .get(conversationId) as { rootPath: string } | undefined;
    return row?.rootPath;
  }

  /**
   * Saves an asked question as an `incomplete` turn and moves the
   * conversation's `lastAskedAt` to it, in one transaction. A record without
   * `conversationId` starts a conversation. Returns undefined, saving nothing,
   * when `conversationId` is unknown.
   */
  saveQuestion(record: QuestionRecord): SavedQuestion | undefined {
    return this.db.transaction((): SavedQuestion | undefined => {
      let conversation: { seq: number; id: string } | undefined;
      if ('conversationId' in record) {
        conversation = this.db
          .prepare('SELECT seq, id FROM conversations WHERE id = ?')
          .get(record.conversationId) as { seq: number; id: string } | undefined;
        if (!conversation) return undefined;
        this.db
          .prepare('UPDATE conversations SET last_asked_at = ? WHERE seq = ?')
          .run(record.askedAt, conversation.seq);
      } else {
        const id = randomUUID();
        const seq = this.db
          .prepare(
            'INSERT INTO conversations (id, title, root_path, last_asked_at) VALUES (?, ?, ?, ?)',
          )
          .run(id, record.title, record.rootPath, record.askedAt).lastInsertRowid;
        conversation = { seq: Number(seq), id };
      }
      const turnId = this.db
        .prepare(
          `INSERT INTO conversation_turns (conversation_seq, question, asked_at, attached_names, status)
           VALUES (?, ?, ?, ?, 'incomplete')`,
        )
        .run(
          conversation.seq,
          record.question,
          record.askedAt,
          JSON.stringify(record.attachedNames),
        ).lastInsertRowid;
      return { conversationId: conversation.id, turnId: Number(turnId) };
    })();
  }

  /**
   * Makes an `incomplete` turn `answered` with its whole answer and sources.
   * Returns false, changing nothing, when there is no such incomplete turn.
   */
  saveAnswer(turnId: number, answer: string, sources: Source[]): boolean {
    const { changes } = this.db
      .prepare(
        `UPDATE conversation_turns SET status = 'answered', answer = ?, sources = ?
         WHERE id = ? AND status = 'incomplete'`,
      )
      .run(answer, JSON.stringify(sources), turnId);
    return changes === 1;
  }

  /** Every conversation, last asked first, and of those asked at the same time the newer first. */
  list(): ConversationSummary[] {
    return this.db
      .prepare(
        `SELECT id, title, root_path AS rootPath, last_asked_at AS lastAskedAt
         FROM conversations ORDER BY last_asked_at DESC, seq DESC`,
      )
      .all() as ConversationSummary[];
  }

  /**
   * A conversation with its turns in the order asked, or undefined for an
   * unknown id. `locate` is asked where each saved source's file is now.
   */
  conversation(
    conversationId: string,
    locate: (source: Source) => LocatedSource,
  ): StoredConversation | undefined {
    const head = this.db
      .prepare(
        `SELECT seq, id, title, root_path AS rootPath, last_asked_at AS lastAskedAt
         FROM conversations WHERE id = ?`,
      )
      .get(conversationId) as (ConversationSummary & { seq: number }) | undefined;
    if (!head) return undefined;
    const rows = this.db
      .prepare(
        `SELECT question, asked_at AS askedAt, attached_names AS attachedNames, status, answer, sources
         FROM conversation_turns WHERE conversation_seq = ? ORDER BY id`,
      )
      .all(head.seq) as TurnRow[];
    return {
      id: head.id,
      title: head.title,
      rootPath: head.rootPath,
      lastAskedAt: head.lastAskedAt,
      turns: rows.map((row) => turnOf(row, locate)),
    };
  }
}

interface TurnRow {
  question: string;
  askedAt: string;
  attachedNames: string;
  status: 'incomplete' | 'answered';
  answer: string | null;
  sources: string | null;
}

function turnOf(row: TurnRow, locate: (source: Source) => LocatedSource): StoredTurn {
  const asked = {
    question: row.question,
    askedAt: row.askedAt,
    attachedNames: JSON.parse(row.attachedNames) as string[],
  };
  if (row.status === 'incomplete') return { ...asked, status: 'incomplete' };
  const sources = JSON.parse(row.sources ?? '[]') as Source[];
  return { ...asked, status: 'answered', answer: row.answer ?? '', sources: sources.map(locate) };
}

/** The worker calls that read and write saved conversations. */
export type ConversationCall = Extract<
  WorkerCall,
  { method: 'conversationRoot' | 'saveQuestion' | 'saveAnswer' | 'conversations' | 'conversation' }
>;

/** What the index tells a saved source about its file now. */
interface FileLookup {
  /** The id the file has now, following the id change records once (AIF-57). */
  currentFileId(fileKey: string): string;
  /** Where the published index has the file, if it has it. */
  liveFile(fileKey: string): { path: string } | undefined;
}

function notFound(conversationId: string): Result<never> {
  return {
    ok: false,
    error: { code: 'not-found', message: `No conversation ${conversationId}.` },
  };
}

/**
 * Answers a conversation call from the store. A saved source is located by
 * first turning its `fileId` into the id the file has now, then finding that
 * id's path in the index (preload API, "근거 파일 상태" step 1). Checking the
 * file on disk is main's part.
 */
export function conversationCall<M extends ConversationCall['method']>(
  store: ConversationStore,
  files: FileLookup,
  call: Extract<ConversationCall, { method: M }>,
): Result<WorkerCallResults[M]>;
export function conversationCall(
  store: ConversationStore,
  files: FileLookup,
  call: ConversationCall,
): Result<unknown> {
  switch (call.method) {
    case 'conversationRoot': {
      const rootPath = store.rootPathOf(call.conversationId);
      return rootPath === undefined ? notFound(call.conversationId) : { ok: true, value: rootPath };
    }
    case 'saveQuestion': {
      const saved = store.saveQuestion(call.record);
      if (saved) return { ok: true, value: saved };
      return notFound('conversationId' in call.record ? call.record.conversationId : '');
    }
    case 'saveAnswer':
      return store.saveAnswer(call.turnId, call.answer, call.sources)
        ? { ok: true, value: null }
        : {
            ok: false,
            error: { code: 'not-found', message: `No unanswered turn ${String(call.turnId)}.` },
          };
    case 'conversations':
      return { ok: true, value: store.list() };
    case 'conversation': {
      const found = store.conversation(call.conversationId, (source) => {
        const currentFileId = files.currentFileId(source.fileId);
        return {
          saved: source,
          currentFileId,
          indexedPath: files.liveFile(currentFileId)?.path,
        };
      });
      return found ? { ok: true, value: found } : notFound(call.conversationId);
    }
  }
}
