import { mkdirSync, rmSync } from 'node:fs';
import { chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnswerGenerator } from '../../../src/main/assistant/answer-generator';
import { NOTHING_FOUND_ANSWER } from '../../../src/main/assistant/answer-prompt';
import { AssistantService } from '../../../src/main/assistant/assistant-service';
import { Conversations } from '../../../src/main/assistant/conversations';
import type { AnswerEvent, AskRequest, Source } from '../../../src/shared/assistant';
import type { Result } from '../../../src/shared/result';
import type { AnswerPrompt } from '../../../src/workers/indexing/protocol';
import { searchBodies } from '../../../src/workers/indexing/question-search';
import { QuestionIndex } from '../../workers/indexing/question-helpers';
import { allowListing, denyListing, permissionsApply } from '../files/helpers';
import { storeWorker } from './conversation-helpers';

const QUESTION = '제주 숙소 체크인은 몇 시야?';

/**
 * Stands in for Qwen3.5-4B: answers from the first source's text the way the
 * prompt asks (with its number), streaming a few characters at a time.
 */
class ScriptedAnswers implements AnswerGenerator {
  prompts: AnswerPrompt[] = [];
  failWith: Result<string> | undefined;
  /** How many times loading was started. */
  prepareCalls = 0;
  /** What `prepare` resolves with. Tests that hold the load replace it with a pending promise. */
  loaded: Promise<Result<null>> = Promise.resolve({ ok: true, value: null });

  prepare(): Promise<Result<null>> {
    this.prepareCalls += 1;
    return this.loaded;
  }

  async write(prompt: AnswerPrompt, onText: (text: string) => void): Promise<Result<string>> {
    this.prompts.push(prompt);
    if (this.failWith) return this.failWith;
    const time = /오후 \d+시/.exec(prompt.user)?.[0] ?? '확인할 수 없는 시각';
    const answer = `체크인은 ${time}부터예요 [1]. 예약 확인서에 적혀 있어요 [1].`;
    for (let i = 0; i < answer.length; i += 4) {
      onText(answer.slice(i, i + 4));
      await Promise.resolve();
    }
    return { ok: true, value: answer };
  }
}

let index: QuestionIndex;
let answers: ScriptedAnswers;
let installed: boolean;
let service: AssistantService;

beforeEach(() => {
  index = new QuestionIndex();
  answers = new ScriptedAnswers();
  installed = true;
  service = new AssistantService({
    modelsInstalled: () => Promise.resolve(installed),
    searchBodies: async (request) => ({
      ok: true,
      value: await searchBodies(index.store, index.embedder, request),
    }),
    answers,
    conversations: new Conversations(storeWorker(() => index.store)),
  });
});

afterEach(() => {
  index.close();
});

/** Asks and collects the events until `done` or `failed`. */
async function ask(request: Partial<AskRequest> = {}) {
  const events: AnswerEvent[] = [];
  let finish: () => void = () => undefined;
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const started = await service.ask(
    { rootPath: index.root, attachedPaths: [], question: QUESTION, ...request },
    (event) => {
      events.push(event);
      if (event.type === 'done' || event.type === 'failed') finish();
    },
  );
  if (started.ok) await finished;
  const answer = events.flatMap((e) => (e.type === 'answer-delta' ? [e.text] : [])).join('');
  const sources = events.find((e) => e.type === 'sources')?.sources ?? [];
  return { started, events, answer, sources };
}

function sourcePaths(sources: Source[]): string[] {
  return sources.map((source) => source.path);
}

describe('AssistantService.ask', () => {
  it('answers the prototype question with its source, in the contract event order', async () => {
    const booking = index.write(
      '여행/제주 예약 확인서.md',
      '제주 바다 숙소 예약 확인서\n체크인은 오후 3시부터, 체크아웃은 오전 11시까지입니다.',
    );
    index.write('업무/예산 회의.md', '다음 분기 예산 회의에서 비용을 검토했다.');
    index.write('사진/바다.jpg', 'not text');
    await index.include(index.root);

    const { started, events, answer, sources } = await ask();

    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const { requestId } = started.value;
    expect(events.every((event) => event.requestId === requestId)).toBe(true);
    expect(events.map((e) => (e.type === 'stage' ? `stage:${e.stage}` : e.type))).toEqual([
      'stage:scope',
      'stage:match',
      'stage:answer',
      'sources',
      ...events.filter((e) => e.type === 'answer-delta').map(() => 'answer-delta'),
      'done',
    ]);
    // Every file below the folder, of any format.
    expect(events[1]).toEqual({ type: 'stage', requestId, stage: 'match', candidateCount: 3 });

    expect(sourcePaths(sources)).toEqual([booking]);
    expect(sources[0]).toMatchObject({
      number: 1,
      name: '제주 예약 확인서.md',
      relativeFolder: ['여행'],
      matchedIn: 'body',
      attached: false,
    });
    expect(sources[0]?.matchedTerms).toEqual(expect.arrayContaining(['제주', '숙소', '체크인']));
    expect(sources[0]?.excerpt).toContain('체크인은 오후 3시부터');
    expect(sources[0]?.fileId).toMatch(/^\d+:\d+$/);

    expect(answer).toBe('체크인은 오후 3시부터예요 [1]. 예약 확인서에 적혀 있어요 [1].');
    // The answer arrives a sentence at a time.
    expect(events.filter((e) => e.type === 'answer-delta').map((e) => e.text)).toEqual([
      '체크인은 오후 3시부터예요 [1]. ',
      '예약 확인서에 적혀 있어요 [1].',
    ]);
    // The model read the source's text and was told to answer only from it.
    expect(answers.prompts[0]?.user).toContain('[1] 여행/제주 예약 확인서.md');
    expect(answers.prompts[0]?.user).toContain('체크인은 오후 3시부터');
    expect(answers.prompts[0]?.system).toContain('근거 목록에 적힌 내용만 쓴다');
  });

  it('says nothing was found, without asking the model, when no file matches', async () => {
    index.write('업무/예산 회의.md', '다음 분기 예산 회의에서 비용을 검토했다.');
    await index.include(index.root);

    const { events, answer, sources } = await ask();

    expect(sources).toEqual([]);
    expect(answer).toBe(NOTHING_FOUND_ANSWER);
    expect(events.at(-1)?.type).toBe('done');
    expect(answers.prompts).toEqual([]);
  });

  it('does not use the text of documents outside the search scope as sources', async () => {
    const excluded = index.write(
      '개인/제주 숙소 메모.md',
      '제주 숙소 체크인은 오후 5시. 비밀번호 1234.',
    );
    const included = index.write('여행/안내.md', '제주 숙소 체크인은 오후 3시부터입니다.');
    await index.include(index.root);
    index.exclude(index.path('개인'));

    const { sources } = await ask();

    // The excluded file is still found by its name, but none of its text is used.
    expect(sourcePaths(sources).sort()).toEqual([excluded, included].sort());
    const byName = sources.find((source) => source.path === excluded);
    expect(byName).toMatchObject({ matchedIn: 'name' });
    expect(byName?.excerpt).toBeUndefined();
    expect(answers.prompts[0]?.user).not.toContain('오후 5시');
    expect(answers.prompts[0]?.user).toContain('개인/제주 숙소 메모.md (파일명만 일치)');
  });

  it('does not use documents below other folders that are not attached', async () => {
    index.write('여행/메모.md', '바다 사진 정리');
    const elsewhere = index.write('보관/숙소.md', '제주 숙소 체크인은 오후 2시.');
    await index.include(index.root);

    const { sources } = await ask({ rootPath: index.path('여행') });
    expect(sourcePaths(sources)).not.toContain(elsewhere);

    const attached = await ask({ rootPath: index.path('여행'), attachedPaths: [elsewhere] });
    expect(attached.sources).toEqual([
      expect.objectContaining({ path: elsewhere, attached: true, relativeFolder: ['..', '보관'] }),
    ]);
  });

  it('leaves hidden items out of the name search and the count', async () => {
    index.write('제주 숙소.txt', '');
    index.write('.제주 숙소 백업.txt', '');
    index.write('.숨은 폴더/제주 숙소 사본.txt', '');
    await index.include(index.root);

    const { events, sources } = await ask();

    expect(events.find((e) => e.type === 'stage' && e.stage === 'match')).toMatchObject({
      candidateCount: 1,
    });
    expect(sources.map((source) => source.name)).toEqual(['제주 숙소.txt']);
  });

  it('puts attached matches first', async () => {
    const inFolder = index.write('여행/제주 숙소.md', '제주 숙소 체크인은 오후 3시.');
    const attached = index.write('첨부/호텔 안내.md', '호텔 체크인은 오후 4시.');
    await index.include(index.root);

    const { sources } = await ask({
      rootPath: index.path('여행'),
      attachedPaths: [index.path('첨부')],
    });

    expect(sourcePaths(sources)).toEqual([attached, inFolder]);
    expect(sources.map((source) => [source.number, source.attached])).toEqual([
      [1, true],
      [2, false],
    ]);
  });

  it('sends failed without match when the scope cannot be read after the paths were checked', async () => {
    service = new AssistantService({
      modelsInstalled: () => Promise.resolve(true),
      searchBodies: () => Promise.reject(new Error('Not reached.')),
      answers,
      collectCandidates: () => Promise.reject(new Error('EIO: the drive went away')),
      conversations: new Conversations(storeWorker(() => index.store)),
    });

    const { started, events } = await ask();

    expect(started.ok).toBe(true);
    expect(events.map((e) => e.type)).toEqual(['stage', 'failed']);
    expect(events[0]).toMatchObject({ stage: 'scope' });
  });

  it('sends failed after the sources when the answer cannot be written', async () => {
    index.write('여행/제주 숙소.md', '제주 숙소 체크인은 오후 3시.');
    await index.include(index.root);
    answers.failWith = { ok: false, error: { code: 'model-not-installed', message: 'gone' } };

    const { events } = await ask();

    expect(events.map((e) => e.type).slice(-2)).toEqual(['sources', 'failed']);
  });

  it('starts loading the answer model when the question is accepted, before any stage', async () => {
    index.write('여행/제주 숙소.md', '제주 숙소 체크인은 오후 3시.');
    await index.include(index.root);
    const events: AnswerEvent[] = [];

    const started = await service.ask(
      { rootPath: index.root, attachedPaths: [], question: QUESTION },
      (event) => events.push(event),
    );

    expect(started.ok).toBe(true);
    expect(answers.prepareCalls).toBe(1);
    expect(events).toEqual([]);
  });

  it('sends the sources without waiting for the answer model, and answers once it is loaded', async () => {
    const booking = index.write('여행/제주 숙소.md', '제주 숙소 체크인은 오후 3시.');
    await index.include(index.root);
    let finishLoading: (result: Result<null>) => void = () => undefined;
    answers.loaded = new Promise((resolve) => {
      finishLoading = resolve;
    });
    const events: AnswerEvent[] = [];
    let sourcesSent: () => void = () => undefined;
    const sent = new Promise<void>((resolve) => {
      sourcesSent = resolve;
    });
    let finish: () => void = () => undefined;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });

    await service.ask({ rootPath: index.root, attachedPaths: [], question: QUESTION }, (event) => {
      events.push(event);
      if (event.type === 'sources') sourcesSent();
      if (event.type === 'done' || event.type === 'failed') finish();
    });
    await sent;
    // Give the service a chance to go past the sources, which it must not do.
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(events.find((e) => e.type === 'sources')?.sources.map((s) => s.path)).toEqual([booking]);
    expect(events.at(-1)?.type).toBe('sources');
    expect(answers.prompts).toEqual([]);

    finishLoading({ ok: true, value: null });
    await finished;
    expect(events.at(-1)?.type).toBe('done');
    expect(answers.prompts).toHaveLength(1);
  });

  it('sends failed after the sources, without writing, when the answer model cannot be loaded', async () => {
    index.write('여행/제주 숙소.md', '제주 숙소 체크인은 오후 3시.');
    await index.include(index.root);
    answers.loaded = Promise.resolve({
      ok: false,
      error: { code: 'model-not-installed', message: 'gone' },
    });

    const { events } = await ask();

    expect(events.map((e) => e.type).slice(-2)).toEqual(['sources', 'failed']);
    expect(events.at(-1)).toMatchObject({ message: 'model-not-installed: gone' });
    expect(answers.prompts).toEqual([]);
  });

  it('says nothing was found without waiting for the answer model to load', async () => {
    index.write('업무/예산 회의.md', '다음 분기 예산 회의에서 비용을 검토했다.');
    await index.include(index.root);
    // A load that never finishes.
    answers.loaded = new Promise(() => undefined);

    const { answer } = await ask();

    expect(answer).toBe(NOTHING_FOUND_ANSWER);
  });

  it('fails with model-not-installed before starting when a model is missing', async () => {
    installed = false;
    const { started, events } = await ask();
    expect(started).toMatchObject({ ok: false, error: { code: 'model-not-installed' } });
    expect(events).toEqual([]);
    expect(answers.prepareCalls).toBe(0);
  });

  it('searches the folder fixed by the first question when the conversation goes on', async () => {
    mkdirSync(index.path('다른 폴더'));
    const booking = index.write('여행/제주 숙소.md', '제주 숙소 체크인은 오후 3시.');
    await index.include(index.root);

    const first = await ask({ rootPath: index.path('여행') });
    if (!first.started.ok) throw new Error('The first question failed.');
    const followUp = await ask({
      conversationId: first.started.value.conversationId,
      rootPath: join(index.root, '다른 폴더'),
    });

    expect(followUp.started).toMatchObject({
      ok: true,
      value: { conversationId: first.started.value.conversationId },
    });
    expect(sourcePaths(followUp.sources)).toEqual([booking]);
    expect(followUp.sources[0]?.relativeFolder).toEqual([]);
  });

  it('fails with not-found for a conversation it does not know', async () => {
    const { started } = await ask({ conversationId: 'no-such-conversation' });
    expect(started).toMatchObject({ ok: false, error: { code: 'not-found' } });
  });

  describe('checks the folder and attached items before the question is saved', () => {
    let conversations: Conversations;
    let started: MockInstance<Conversations['saveQuestion']>;

    beforeEach(() => {
      conversations = new Conversations(storeWorker(() => index.store));
      started = vi.spyOn(conversations, 'saveQuestion');
      service = new AssistantService({
        modelsInstalled: () => Promise.resolve(installed),
        searchBodies: () => Promise.reject(new Error('Not reached.')),
        answers,
        conversations,
      });
    });

    /** Asks and waits a little, so any event the service sends would arrive. */
    async function askAndWait(request: Partial<AskRequest>) {
      const events: AnswerEvent[] = [];
      const result = await service.ask(
        { rootPath: index.root, attachedPaths: [], question: QUESTION, ...request },
        (event) => events.push(event),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { result, events };
    }

    function expectNothingStarted(events: AnswerEvent[]) {
      expect(events).toEqual([]);
      expect(answers.prepareCalls).toBe(0);
      expect(started).not.toHaveBeenCalled();
    }

    it('fails with not-found and the folder when the folder is gone', async () => {
      const gone = index.path('없는 폴더');

      const { result, events } = await askAndWait({ rootPath: gone });

      expect(result).toMatchObject({ ok: false, error: { code: 'not-found', path: gone } });
      expectNothingStarted(events);
    });

    it('fails with not-found and the attached path when an attached item is gone', async () => {
      index.write('여행/메모.md', '바다');
      const kept = index.path('여행');
      const gone = index.path('첨부/없는 파일.md');

      const { result, events } = await askAndWait({ attachedPaths: [kept, gone] });

      expect(result).toMatchObject({ ok: false, error: { code: 'not-found', path: gone } });
      expectNothingStarted(events);
    });

    it('fails with access-denied and the folder when the OS refuses to list it', async (context) => {
      const denied = index.path('막힌 폴더');
      mkdirSync(denied);
      if (!(await denyListing(denied))) {
        await allowListing(denied);
        context.skip('This process can still list a denied folder.');
      }
      try {
        const { result, events } = await askAndWait({ rootPath: denied });

        expect(result).toMatchObject({ ok: false, error: { code: 'access-denied', path: denied } });
        expectNothingStarted(events);
      } finally {
        await allowListing(denied);
      }
    });

    it('fails with access-denied and the attached path for an attached folder the OS refuses to list', async (context) => {
      const denied = index.path('막힌 첨부');
      mkdirSync(denied);
      if (!(await denyListing(denied))) {
        await allowListing(denied);
        context.skip('This process can still list a denied folder.');
      }
      try {
        const { result, events } = await askAndWait({ attachedPaths: [denied] });

        expect(result).toMatchObject({ ok: false, error: { code: 'access-denied', path: denied } });
        expectNothingStarted(events);
      } finally {
        await allowListing(denied);
      }
    });

    it.skipIf(process.platform === 'win32' || !permissionsApply)(
      'fails with access-denied and the attached path for an attached file it cannot read',
      async () => {
        const denied = index.write('비밀.md', '제주 숙소');
        await chmod(denied, 0o000);
        try {
          const { result, events } = await askAndWait({ attachedPaths: [denied] });

          expect(result).toMatchObject({
            ok: false,
            error: { code: 'access-denied', path: denied },
          });
          expectNothingStarted(events);
        } finally {
          await chmod(denied, 0o644);
        }
      },
    );

    it('checks the folder fixed by the first question, and leaves the conversation as it was', async () => {
      const travel = index.path('여행');
      mkdirSync(travel);
      const first = await askAndWait({ rootPath: travel });
      if (!first.result.ok) throw new Error('The first question failed.');
      const { conversationId } = first.result.value;
      rmSync(travel, { recursive: true });
      started.mockClear();
      answers.prepareCalls = 0;

      // Asked from a folder that exists, but the conversation searches the one that is gone.
      const { result, events } = await askAndWait({ conversationId, rootPath: index.root });

      expect(result).toMatchObject({ ok: false, error: { code: 'not-found', path: travel } });
      expectNothingStarted(events);
      expect(await conversations.rootPathOf(conversationId)).toEqual({ ok: true, value: travel });
      const kept = await conversations.open(conversationId);
      expect(kept.ok && kept.value.turns).toHaveLength(1);
    });

    it('checks the conversation, then the models, then the folder, then the attached items in order', async () => {
      installed = false;
      const gone = index.path('없는 폴더');

      expect(
        (await askAndWait({ conversationId: 'no-such-conversation', rootPath: gone })).result,
      ).toEqual({
        ok: false,
        error: { code: 'not-found', message: 'No conversation no-such-conversation.' },
      });
      expect((await askAndWait({ rootPath: gone })).result).toMatchObject({
        ok: false,
        error: { code: 'model-not-installed' },
      });
      installed = true;
      const goneFirst = index.path('첫째.md');
      const goneSecond = index.path('둘째.md');
      expect(
        (await askAndWait({ rootPath: gone, attachedPaths: [goneFirst] })).result,
      ).toMatchObject({ ok: false, error: { path: gone } });
      expect((await askAndWait({ attachedPaths: [goneFirst, goneSecond] })).result).toMatchObject({
        ok: false,
        error: { path: goneFirst },
      });
      expect(answers.prepareCalls).toBe(0);
      expect(started).not.toHaveBeenCalled();
    });
  });
});
