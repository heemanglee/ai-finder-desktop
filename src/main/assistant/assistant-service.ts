import { randomUUID } from 'node:crypto';
import type {
  AnswerEvent,
  AskRequest,
  AskStarted,
  Conversation,
  ConversationSummary,
  Source,
} from '../../shared/assistant';
import { questionTerms } from '../../shared/question-terms';
import type { Result } from '../../shared/result';
import type { BodySearchRequest, BodySearchResult } from '../../workers/indexing/protocol';
import type { AnswerGenerator } from './answer-generator';
import { checkAskPaths } from './ask-paths';
import { NOTHING_FOUND_ANSWER, answerPrompt } from './answer-prompt';
import { type Candidate, collectCandidates } from './candidates';
import type { Conversations } from './conversations';
import { SentenceStream } from './sentences';
import { buildSources, matchNames } from './sources';

export interface AssistantDeps {
  /** Whether both models are in the model folder. Questions need both. */
  modelsInstalled(): Promise<boolean>;
  /** The body search in the indexing worker. */
  searchBodies(request: BodySearchRequest): Promise<Result<BodySearchResult>>;
  answers: AnswerGenerator;
  collectCandidates?: (rootPath: string, attachedPaths: readonly string[]) => Promise<Candidate[]>;
  /** Where questions and answers are saved (AIF-39). */
  conversations: Conversations;
  /** The time a question is asked. Tests fix it. */
  now?: () => Date;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Answers `assistant.ask` (AIF-43). `ask` returns the request id right away,
 * and the work goes on in the background, reported through `emit` in this
 * order (preload API, "답변 진행 개수"):
 *
 * 1. `stage: 'scope'`, then the files whose names are compared are listed.
 *    A failure here, after `ask` checked the paths, sends `failed` without
 *    `match`.
 * 2. `stage: 'match'` with their count, then names are compared in main and
 *    document text is searched in the indexing worker (keyword and vector).
 * 3. `stage: 'answer'`, the `sources`, the answer a sentence at a time as
 *    `answer-delta`, and `done`. With no source the answer says nothing was
 *    found and no model is asked. A failure after the sources sends `failed`.
 *
 * The answer model starts loading when the question is accepted, alongside
 * steps 1 and 2, and only its answer waits for the load (MVP spec, "모델과
 * 실행 방식"). The sources are sent without waiting for it.
 *
 * The question is saved as an `incomplete` turn before `ask` resolves, and the
 * turn becomes `answered`, with the whole answer and the sources, before `done`
 * is sent (preload API, "대화 기록 > 저장 규칙"). After `failed`, or when the
 * app quits while answering, it stays `incomplete` with no streamed text.
 */
export class AssistantService {
  private readonly conversations: Conversations;
  private readonly collect: NonNullable<AssistantDeps['collectCandidates']>;
  private readonly now: () => Date;

  constructor(private readonly deps: AssistantDeps) {
    this.conversations = deps.conversations;
    this.now = deps.now ?? (() => new Date());
    this.collect =
      deps.collectCandidates ?? ((root, attached) => collectCandidates(root, attached));
  }

  /**
   * Starts answering a validated request. Events go to `emit` after this resolves.
   *
   * Before anything is saved or loaded, it checks, in this order (preload API,
   * "정책 2"): that a follow-up's conversation exists, that the models are
   * installed, and that the conversation's folder and the attached items can
   * be opened. The first failure is returned, with no event, no saved
   * question, and no model loading.
   */
  async ask(request: AskRequest, emit: (event: AnswerEvent) => void): Promise<Result<AskStarted>> {
    let rootPath = request.rootPath;
    if (request.conversationId !== undefined) {
      const fixed = await this.conversations.rootPathOf(request.conversationId);
      if (!fixed.ok) return fixed;
      rootPath = fixed.value;
    }
    if (!(await this.deps.modelsInstalled()))
      return {
        ok: false,
        error: { code: 'model-not-installed', message: 'The search models are not installed.' },
      };
    const checked = await checkAskPaths(rootPath, request.attachedPaths);
    if (!checked.ok) return checked;

    const saved = await this.conversations.saveQuestion({
      conversationId: request.conversationId,
      rootPath,
      question: request.question,
      attachedPaths: request.attachedPaths,
      askedAt: this.now(),
    });
    if (!saved.ok) return saved;
    const { conversationId, turnId } = saved.value;
    const requestId = randomUUID();
    const ready = this.deps.answers.prepare().catch((error: unknown): Result<null> => ({
      ok: false,
      error: { code: 'internal', message: messageOf(error) },
    }));
    // Start after the reply, so the renderer knows the request id before its first event.
    setTimeout(() => {
      void this.answer(requestId, turnId, { ...request, rootPath }, ready, emit).catch(
        (error: unknown) => {
          emit({ type: 'failed', requestId, message: messageOf(error) });
        },
      );
    }, 0);
    return { ok: true, value: { requestId, conversationId } };
  }

  /** Saved conversations, last asked first. */
  conversationList(): Promise<Result<ConversationSummary[]>> {
    return this.conversations.list();
  }

  /** A saved conversation, with the state of each source file checked now. */
  conversation(conversationId: string): Promise<Result<Conversation>> {
    return this.conversations.open(conversationId);
  }

  private async answer(
    requestId: string,
    turnId: number,
    request: AskRequest,
    ready: Promise<Result<null>>,
    emit: (event: AnswerEvent) => void,
  ): Promise<void> {
    const { rootPath, attachedPaths } = request;
    const question = request.question.trim();
    const failed = (message: string) => {
      emit({ type: 'failed', requestId, message });
    };
    // What the renderer was sent, saved as the answer only when it is whole.
    let answer = '';
    const delta = (text: string) => {
      answer += text;
      emit({ type: 'answer-delta', requestId, text });
    };
    /** Saves the whole answer with its sources, then sends `done`. A turn that cannot be saved ends `failed`. */
    const finish = async (sources: Source[]) => {
      const stored = await this.conversations.saveAnswer(turnId, answer, sources);
      if (!stored.ok) {
        failed(`The answer could not be saved: ${stored.error.code}: ${stored.error.message}`);
        return;
      }
      emit({ type: 'done', requestId });
    };

    emit({ type: 'stage', requestId, stage: 'scope' });
    let candidates: Candidate[];
    try {
      candidates = await this.collect(rootPath, attachedPaths);
    } catch (error) {
      failed(`The search scope could not be read: ${messageOf(error)}`);
      return;
    }
    emit({ type: 'stage', requestId, stage: 'match', candidateCount: candidates.length });

    const terms = questionTerms(question);
    const attachedFiles = new Set(attachedPaths);
    const body = await this.deps.searchBodies({
      question,
      terms,
      within: [rootPath, ...attachedPaths],
      attachedFiles: candidates
        .filter((candidate) => attachedFiles.has(candidate.path))
        .map((c) => c.path),
    });
    if (!body.ok) {
      failed(`${body.error.code}: ${body.error.message}`);
      return;
    }
    const found = await buildSources({
      rootPath,
      attachedPaths,
      body: body.value,
      names: matchNames(candidates, terms),
    });

    emit({ type: 'stage', requestId, stage: 'answer' });
    const sources = found.map((item) => item.source);
    emit({ type: 'sources', requestId, sources });
    if (found.length === 0) {
      delta(NOTHING_FOUND_ANSWER);
      await finish(sources);
      return;
    }

    const prepared = await ready;
    if (!prepared.ok) {
      failed(`${prepared.error.code}: ${prepared.error.message}`);
      return;
    }
    const sentences = new SentenceStream();
    const written = await this.deps.answers.write(answerPrompt(question, found), (text) => {
      for (const sentence of sentences.push(text)) delta(sentence);
    });
    if (!written.ok) {
      failed(`${written.error.code}: ${written.error.message}`);
      return;
    }
    const rest = sentences.flush();
    if (rest !== '') delta(rest);
    await finish(sources);
  }
}
