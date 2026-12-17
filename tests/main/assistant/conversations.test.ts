import { mkdirSync, renameSync, rmSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AnswerGenerator } from '../../../src/main/assistant/answer-generator';
import { NOTHING_FOUND_ANSWER } from '../../../src/main/assistant/answer-prompt';
import { AssistantService } from '../../../src/main/assistant/assistant-service';
import {
  type ConversationWorker,
  Conversations,
  generatedTitle,
} from '../../../src/main/assistant/conversations';
import { savedChange } from '../../../src/main/text/text-ipc';
import { TextFiles } from '../../../src/main/text/text-files';
import type {
  AnswerEvent,
  AskRequest,
  Conversation,
  ConversationTurn,
} from '../../../src/shared/assistant';
import type { Result } from '../../../src/shared/result';
import { IndexStore } from '../../../src/workers/indexing/index-store';
import type { AnswerPrompt, StoredTurn, WorkerCall } from '../../../src/workers/indexing/protocol';
import { searchBodies } from '../../../src/workers/indexing/question-search';
import { QuestionIndex } from '../../workers/indexing/question-helpers';
import { storeWorker } from './conversation-helpers';

// AIF-39: questions, answers, and sources are saved in the index database and
// read back, also after the app restarts (preload API, "대화 기록").

const QUESTION = '제주 숙소 체크인은 몇 시야?';
const ANSWER = '체크인은 오후 3시부터예요 [1]. 예약 확인서에 적혀 있어요 [1].';

/**
 * Stands in for the answer model. It streams the answer in pieces, and can
 * fail after some text, or stop for good after some text, as a quit would.
 */
class StreamedAnswers implements AnswerGenerator {
  /** Pieces streamed before the answer fails. */
  failAfter: number | undefined;
  /** Pieces streamed before the answer stops and never finishes. */
  hangAfter: number | undefined;
  /** Resolves when the answer hangs. */
  hung: Promise<void>;
  private markHung: () => void = () => undefined;

  constructor() {
    this.hung = new Promise((resolve) => (this.markHung = resolve));
  }

  prepare(): Promise<Result<null>> {
    return Promise.resolve({ ok: true, value: null });
  }

  async write(_prompt: AnswerPrompt, onText: (text: string) => void): Promise<Result<string>> {
    const pieces = ANSWER.match(/[^.]+\.\s*/g) ?? [ANSWER];
    for (const [i, piece] of pieces.entries()) {
      if (i === this.failAfter)
        return { ok: false, error: { code: 'internal', message: 'the model stopped' } };
      if (i === this.hangAfter) {
        this.markHung();
        return new Promise(() => undefined);
      }
      onText(piece);
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    return { ok: true, value: ANSWER };
  }
}

let index: QuestionIndex;
/** The index database that the in-process worker reads, replaced when the app "restarts". */
let store: IndexStore;
let answers: StreamedAnswers;
let clock: Date;

function serviceOn(worker: ConversationWorker): AssistantService {
  return new AssistantService({
    modelsInstalled: () => Promise.resolve(true),
    searchBodies: async (request) => ({
      ok: true,
      value: await searchBodies(index.store, index.embedder, request),
    }),
    answers,
    conversations: new Conversations(worker),
    now: () => clock,
  });
}

let service: AssistantService;

beforeEach(() => {
  index = new QuestionIndex();
  store = index.store;
  answers = new StreamedAnswers();
  clock = new Date('2026-12-17T09:00:00.000Z');
  service = serviceOn(storeWorker(() => store));
});

afterEach(() => {
  store.close();
  index.close();
});

/** Opens the index database again from its file, as the next app run does. */
function restart(): void {
  store.close();
  store = new IndexStore(join(index.dir, 'index.db'), {
    dimensions: 8,
    separator: process.platform === 'win32' ? '\\' : '/',
  });
  service = serviceOn(storeWorker(() => store));
}

/** Asks and collects the events until `done` or `failed`. */
async function ask(request: Partial<AskRequest> = {}) {
  const events: AnswerEvent[] = [];
  let finish: () => void = () => undefined;
  const finished = new Promise<void>((resolve) => (finish = resolve));
  const started = await service.ask(
    { rootPath: index.root, attachedPaths: [], question: QUESTION, ...request },
    (event) => {
      events.push(event);
      if (event.type === 'done' || event.type === 'failed') finish();
    },
  );
  if (!started.ok) throw new Error(`ask failed: ${started.error.code}`);
  await finished;
  return { ...started.value, events };
}

async function opened(conversationId: string): Promise<Conversation> {
  const result = await service.conversation(conversationId);
  if (!result.ok) throw new Error(`conversation failed: ${result.error.code}`);
  return result.value;
}

function answered(turn: ConversationTurn | undefined) {
  if (turn?.status !== 'answered') throw new Error(`The turn is ${String(turn?.status)}.`);
  return turn;
}

async function fileIdOf(path: string): Promise<string> {
  const info = await lstat(path, { bigint: true });
  return `${info.dev.toString()}:${info.ino.toString()}`;
}

describe('saved conversations', () => {
  it('keeps the conversation list and contents after the app restarts', async () => {
    const booking = index.write(
      '여행/제주 예약 확인서.md',
      '제주 바다 숙소 예약 확인서\n체크인은 오후 3시부터, 체크아웃은 오전 11시까지입니다.',
    );
    await index.include(index.root);
    const first = await ask({ attachedPaths: [index.path('여행')] });
    clock = new Date('2026-12-17T09:05:00.000Z');
    await ask({ conversationId: first.conversationId, question: '체크아웃은?' });
    clock = new Date('2026-12-17T09:10:00.000Z');
    const other = await ask({ question: '회의록 어디 있어' });
    const before = await opened(first.conversationId);

    restart();

    expect(await service.conversationList()).toEqual({
      ok: true,
      value: [
        {
          id: other.conversationId,
          title: '회의록 어디 있어',
          rootPath: index.root,
          lastAskedAt: '2026-12-17T09:10:00.000Z',
        },
        {
          id: first.conversationId,
          title: '제주 숙소 체크인은 몇 시야',
          rootPath: index.root,
          lastAskedAt: '2026-12-17T09:05:00.000Z',
        },
      ],
    });
    const after = await opened(first.conversationId);
    expect(after).toEqual(before);
    expect(after.turns.map((turn) => [turn.question, turn.status, turn.attachedNames])).toEqual([
      [QUESTION, 'answered', ['여행']],
      ['체크아웃은?', 'answered', []],
    ]);
    const turn = answered(after.turns[0]);
    expect(turn.askedAt).toBe('2026-12-17T09:00:00.000Z');
    expect(turn.answer).toBe(ANSWER);
    expect(turn.sources).toEqual([
      expect.objectContaining({
        number: 1,
        fileId: await fileIdOf(booking),
        path: booking,
        name: '제주 예약 확인서.md',
        relativeFolder: ['여행'],
        matchedIn: 'body',
        attached: true,
        fileState: 'available',
      }),
    ]);
  });

  it('saves the answer that found nothing as answered with no sources', async () => {
    const { conversationId } = await ask({ question: '없는 이야기' });

    const turn = answered((await opened(conversationId)).turns[0]);

    expect(turn).toMatchObject({ answer: NOTHING_FOUND_ANSWER, sources: [] });
  });

  it('has the answer saved by the time done is sent', async () => {
    index.write('여행/제주 숙소.md', '제주 숙소 체크인은 오후 3시.');
    await index.include(index.root);
    let atDone: StoredTurn | undefined;
    const events: AnswerEvent[] = [];
    const started = await service.ask(
      { rootPath: index.root, attachedPaths: [], question: QUESTION },
      (event) => {
        events.push(event);
        if (event.type !== 'done' || !started.ok) return;
        // Read synchronously from the database, the moment done is sent.
        atDone = store.conversations
          .conversation(started.value.conversationId, (saved) => ({
            saved,
            currentFileId: saved.fileId,
            indexedPath: undefined,
          }))
          ?.turns.at(-1);
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(events.at(-1)?.type).toBe('done');
    expect(atDone).toMatchObject({ status: 'answered', answer: ANSWER });
  });

  it('saves the question as incomplete before ask resolves', async () => {
    answers.hangAfter = 0;
    index.write('여행/제주 숙소.md', '제주 숙소 체크인은 오후 3시.');
    await index.include(index.root);

    const started = await service.ask(
      { rootPath: index.root, attachedPaths: [], question: QUESTION },
      () => undefined,
    );
    if (!started.ok) throw new Error('ask failed');

    expect((await opened(started.value.conversationId)).turns).toEqual([
      { question: QUESTION, askedAt: clock.toISOString(), attachedNames: [], status: 'incomplete' },
    ]);
    await answers.hung;
  });

  it('leaves the turn incomplete, without the streamed text, when the answer fails', async () => {
    index.write('여행/제주 숙소.md', '제주 숙소 체크인은 오후 3시.');
    await index.include(index.root);
    answers.failAfter = 1;

    const { conversationId, events } = await ask();
    restart();

    expect(events.filter((e) => e.type === 'answer-delta')).not.toHaveLength(0);
    expect(events.at(-1)?.type).toBe('failed');
    const { turns } = await opened(conversationId);
    expect(turns).toEqual([
      {
        question: QUESTION,
        askedAt: '2026-12-17T09:00:00.000Z',
        attachedNames: [],
        status: 'incomplete',
      },
    ]);
  });

  it('leaves the turn incomplete, without the streamed text, when the app quits while answering', async () => {
    index.write('여행/제주 숙소.md', '제주 숙소 체크인은 오후 3시.');
    await index.include(index.root);
    answers.hangAfter = 1;
    const deltas: string[] = [];
    const started = await service.ask(
      { rootPath: index.root, attachedPaths: [], question: QUESTION },
      (event) => {
        if (event.type === 'answer-delta') deltas.push(event.text);
      },
    );
    if (!started.ok) throw new Error('ask failed');
    await answers.hung;

    // The app quits: the database is closed with the answer half written.
    restart();

    expect(deltas).toHaveLength(1);
    const { turns } = await opened(started.value.conversationId);
    expect(turns).toEqual([expect.objectContaining({ question: QUESTION, status: 'incomplete' })]);
    expect(turns[0]).not.toHaveProperty('answer');
  });

  it('keeps a follow-up incomplete and the earlier answer as it was when the follow-up fails', async () => {
    index.write('여행/제주 숙소.md', '제주 숙소 체크인은 오후 3시.');
    await index.include(index.root);
    const { conversationId } = await ask();
    answers.failAfter = 1;
    clock = new Date('2026-12-17T09:30:00.000Z');

    const followUp = await ask({ conversationId, question: '제주 숙소 체크인 시간 다시 알려줘' });

    expect(followUp.events.at(-1)?.type).toBe('failed');
    const conversation = await opened(conversationId);
    expect(conversation.lastAskedAt).toBe('2026-12-17T09:30:00.000Z');
    expect(conversation.turns.map((turn) => turn.status)).toEqual(['answered', 'incomplete']);
    expect(answered(conversation.turns[0]).answer).toBe(ANSWER);
  });

  it('sends failed instead of done, and keeps the turn incomplete, when the answer cannot be saved', async () => {
    index.write('여행/제주 숙소.md', '제주 숙소 체크인은 오후 3시.');
    await index.include(index.root);
    const worker = storeWorker(() => store);
    service = serviceOn({
      request: (call) =>
        (call as WorkerCall).method === 'saveAnswer'
          ? Promise.resolve({
              ok: false,
              error: { code: 'internal', message: 'The indexing worker stopped.' },
            })
          : worker.request(call),
    });

    const { conversationId, events } = await ask();

    expect(events.map((e) => e.type)).not.toContain('done');
    expect(events.at(-1)).toMatchObject({ type: 'failed' });
    expect((await opened(conversationId)).turns[0]?.status).toBe('incomplete');
  });

  it('saves nothing when ask fails', async () => {
    const { conversationId } = await ask({ question: '첫 질문' });
    const before = await opened(conversationId);
    clock = new Date('2026-12-17T10:00:00.000Z');

    const failures = [
      await service.ask(
        { rootPath: index.path('없는 폴더'), attachedPaths: [], question: '새 질문' },
        () => undefined,
      ),
      await service.ask(
        {
          conversationId,
          rootPath: index.root,
          attachedPaths: [index.path('없는 첨부.md')],
          question: '이어서',
        },
        () => undefined,
      ),
      await service.ask(
        {
          conversationId: 'no-such-conversation',
          rootPath: index.root,
          attachedPaths: [],
          question: 'x',
        },
        () => undefined,
      ),
    ];

    expect(failures.map((result) => result.ok)).toEqual([false, false, false]);
    expect(await service.conversationList()).toMatchObject({
      ok: true,
      value: [{ id: conversationId }],
    });
    expect(await opened(conversationId)).toEqual(before);
  });

  it('fails with not-found for a conversation it does not know', async () => {
    expect(await service.conversation('no-such-conversation')).toEqual({
      ok: false,
      error: { code: 'not-found', message: 'No conversation no-such-conversation.' },
    });
  });
});

describe('conversation order and titles', () => {
  it('lists the last asked first, the newer first at the same time, and does not reorder on opening', async () => {
    const a = await ask({ question: '가' });
    const b = await ask({ question: '나' });
    clock = new Date('2026-12-17T08:00:00.000Z');
    const c = await ask({ question: '다' });
    clock = new Date('2026-12-17T11:00:00.000Z');
    await ask({ conversationId: a.conversationId, question: '가 다시' });

    await opened(c.conversationId);
    const list = await service.conversationList();

    expect(list.ok && list.value.map((item) => item.id)).toEqual([
      a.conversationId,
      b.conversationId,
      c.conversationId,
    ]);
    expect(list.ok && list.value[0]?.title).toBe('가');
  });

  it('makes the title from the first question, as the prototype does', () => {
    expect(generatedTitle('  제주   숙소 체크인은?? ')).toBe('제주 숙소 체크인은');
    expect(generatedTitle('끝에 마침표.')).toBe('끝에 마침표');
    expect(generatedTitle('전각 물음표？')).toBe('전각 물음표');
    expect(generatedTitle('???')).toBe('???');
    const long = '가'.repeat(42);
    expect(generatedTitle(long)).toBe(long);
    expect(generatedTitle(`${long}나`)).toBe(`${long}…`);
    // Code points, not UTF-16 units: each emoji counts once.
    expect(generatedTitle('😀'.repeat(43))).toBe(`${'😀'.repeat(42)}…`);
  });
});

describe('source file state', () => {
  it('is available after the file was saved in the editor and got a new FileId', async () => {
    const booking = index.write('여행/제주 숙소.md', '제주 숙소 체크인은 오후 3시.');
    await index.include(index.root);
    const { conversationId } = await ask();
    const savedId = await fileIdOf(booking);

    const texts = new TextFiles({ platform: process.platform });
    const changes: Promise<void>[] = [];
    texts.onSaved((saved) => changes.push(index.fileChanged(savedChange(saved))));
    const read = await texts.readText(booking);
    if (!read.ok) throw new Error('readText failed');
    const written = await texts.writeText({ ...read.value, text: '제주 숙소 체크인은 오후 4시.' });
    if (!written.ok) throw new Error('writeText failed');
    await Promise.all(changes);

    expect(written.value.id).not.toBe(savedId);
    const source = answered((await opened(conversationId)).turns[0]).sources[0];
    expect(source).toMatchObject({
      fileId: savedId,
      path: booking,
      name: '제주 숙소.md',
      relativeFolder: ['여행'],
      fileState: 'available',
    });
  });

  it('is available for a source outside the search scope saved in the editor', async () => {
    // Found by its name only: nothing is in the search scope.
    const memo = index.write('여행/제주 숙소 메모.txt', '메모');
    const { conversationId } = await ask();
    const savedId = await fileIdOf(memo);
    expect(answered((await opened(conversationId)).turns[0]).sources[0]).toMatchObject({
      path: memo,
      matchedIn: 'name',
      fileState: 'available',
    });

    const texts = new TextFiles({ platform: process.platform });
    const changes: Promise<void>[] = [];
    texts.onSaved((saved) => changes.push(index.fileChanged(savedChange(saved))));
    const read = await texts.readText(memo);
    if (!read.ok) throw new Error('readText failed');
    await texts.writeText({ ...read.value, text: '고친 메모' });
    await Promise.all(changes);

    expect(await fileIdOf(memo)).not.toBe(savedId);
    expect(answered((await opened(conversationId)).turns[0]).sources[0]).toMatchObject({
      fileId: savedId,
      path: memo,
      fileState: 'available',
    });
  });

  it('is missing for a file replaced at its path without an id change record, until a refresh links it', async () => {
    // The known limit of AIF-57: the save's record is lost when the worker
    // request fails. A file in the search scope is linked again on refresh.
    const booking = index.write('여행/제주 숙소.md', '제주 숙소 체크인은 오후 3시.');
    await index.include(index.root);
    const { conversationId } = await ask();
    const replacement = index.write('여행/.저장 임시', '제주 숙소 체크인은 오후 4시.');
    renameSync(replacement, booking);

    expect(answered((await opened(conversationId)).turns[0]).sources[0]).toMatchObject({
      path: booking,
      fileState: 'missing',
    });
    await index.refresh();
    expect(answered((await opened(conversationId)).turns[0]).sources[0]).toMatchObject({
      path: booking,
      fileState: 'available',
    });
  });

  it('is available at the current path after a move the index followed', async () => {
    const booking = index.write('여행/제주 예약 확인서.md', '제주 숙소 체크인은 오후 3시.');
    await index.include(index.root);
    const { conversationId } = await ask({ rootPath: index.path('여행') });
    mkdirSync(index.path('여행/2026'));
    const moved = index.path('여행/2026/제주 예약 확인서.md');
    renameSync(booking, moved);
    await index.refresh();

    const source = answered((await opened(conversationId)).turns[0]).sources[0];

    expect(source).toMatchObject({
      path: moved,
      name: '제주 예약 확인서.md',
      relativeFolder: ['2026'],
      fileState: 'available',
    });
  });

  it('is missing, with the saved values, after the file was deleted', async () => {
    const booking = index.write('여행/제주 숙소.md', '제주 숙소 체크인은 오후 3시.');
    await index.include(index.root);
    const { conversationId } = await ask();
    const saved = answered((await opened(conversationId)).turns[0]).sources[0];
    rmSync(booking);

    const source = answered((await opened(conversationId)).turns[0]).sources[0];

    expect(source).toEqual({ ...saved, fileState: 'missing' });
  });
});
