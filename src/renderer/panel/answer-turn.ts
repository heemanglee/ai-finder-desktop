import type { AnswerEvent, Source } from '../../shared/assistant';
import type { ApiError, ApiErrorCode } from '../../shared/result';
import type { ItemSearchState } from '../../shared/search-scope';

// One question in the panel and the answer the preload events build for it.
// The functions here are pure so the wording and the event order can be tested
// without a browser.

/** Where the answer of a turn is. `scope` is shown from the moment `ask` is called. */
export type TurnStage = 'scope' | 'match' | 'answer' | 'done' | 'failed';

export interface Turn {
  /** Numbers the turns of the panel. Card ids and keys use it. */
  key: number;
  question: string;
  /** Names of the attached items, shown under the question as "우선 검색 · …". */
  attachedNames: string[];
  /** The request the events belong to. Null until `ask` returns. */
  requestId: string | null;
  stage: TurnStage;
  /** n: the files whose names are compared. Null until the `match` event. */
  candidateCount: number | null;
  /** The source cards. Null until the `sources` event. */
  sources: Source[] | null;
  /** The answer text so far. */
  answer: string;
  /** The state next to each source's name, by path. */
  marks: Record<string, ItemSearchState>;
  /** Why the turn failed, shown in place of the progress text. */
  failure: string | null;
  /** Whether "설정 열기" follows the failure: `ask` failed with `access-denied` on macOS. */
  failureSettings: boolean;
}

export function newTurn(key: number, question: string, attachedNames: string[]): Turn {
  return {
    key,
    question,
    attachedNames,
    requestId: null,
    stage: 'scope',
    candidateCount: null,
    sources: null,
    answer: '',
    marks: {},
    failure: null,
    failureSettings: false,
  };
}

/** Whether no more events change the turn. */
export function isFinished(turn: Turn): boolean {
  return turn.stage === 'done' || turn.stage === 'failed';
}

/**
 * Applies one event of the turn's request. Events after the turn finished are
 * ignored, so a late event cannot bring the progress back.
 */
export function applyAnswerEvent(turn: Turn, event: AnswerEvent): Turn {
  if (isFinished(turn)) return turn;
  switch (event.type) {
    case 'stage':
      if (event.stage === 'match') {
        return { ...turn, stage: 'match', candidateCount: event.candidateCount };
      }
      return { ...turn, stage: event.stage };
    case 'sources':
      return { ...turn, sources: event.sources };
    case 'answer-delta':
      return { ...turn, answer: turn.answer + event.text };
    case 'done':
      return { ...turn, stage: 'done' };
    case 'failed':
      return { ...turn, stage: 'failed', failure: ANSWER_FAILED };
  }
}

const ANSWER_FAILED = '답변을 만들지 못했어요. 다시 물어봐 주세요.';

/**
 * The text that replaces the progress when `ask` itself fails. Main checks the
 * conversation, the model, the conversation's folder, and the attachments
 * before it saves anything, and sends the path that failed. A path among this
 * question's attachments gets the attachment wording, any other path the
 * open-folder wording. `not-found` without a path means the conversation being
 * continued is gone. `cancelled` is not shown (preload API "질문 시작 전 경로
 * 확인과 패널 문구").
 */
export function askFailure(error: ApiError, attachedPaths: readonly string[]): string | null {
  const attached = error.path !== undefined && attachedPaths.includes(error.path);
  switch (error.code) {
    case 'cancelled':
      return null;
    case 'model-not-installed':
      // The panel shows the install notice as well (MVP spec "모델 설치 안내를 보여 주는 곳").
      return '모델을 내려받은 뒤에 물어볼 수 있어요.';
    case 'not-found':
      if (error.path === undefined) {
        return '이전 대화를 찾을 수 없어요. 새 대화에서 다시 물어봐 주세요.';
      }
      return attached
        ? '첨부한 항목을 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.'
        : '폴더를 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.';
    case 'access-denied':
      return attached
        ? '첨부한 항목을 열 수 있는 권한이 없어요.'
        : '이 폴더를 열 수 있는 권한이 없어요.';
    case 'temporarily-unavailable':
      return attached ? '지금은 첨부한 항목을 열 수 없어요.' : '지금은 이 폴더를 열 수 없어요.';
    default:
      return ANSWER_FAILED;
  }
}

/** The three steps shown while the answer is prepared, as in the prototype's `runSearch`. */
export function stepLabels(rootName: string, candidateCount: number | null): string[] {
  return [
    `${rootName} 및 하위 폴더 범위 확인`,
    // n first arrives with the match event, so the scope step shows no count (screen contract "검색 진행 개수").
    candidateCount === null
      ? '파일 이름과 본문 대조'
      : `파일 ${String(candidateCount)}개의 이름과 본문 대조`,
    '답변 정리',
  ];
}

/** The step in progress: 0 while the scope is checked, 1 while matching, 2 while answering. */
export function activeStep(stage: TurnStage): number {
  return stage === 'scope' ? 0 : stage === 'match' ? 1 : 2;
}

/** The progress line (`role="status"`) above the steps, or the result line once done. */
export function progressText(turn: Turn, rootName: string): string {
  const n = String(turn.candidateCount ?? 0);
  switch (turn.stage) {
    case 'scope':
      return `검색 중 · ${rootName} 폴더와 하위 경로 확인`;
    case 'match':
    case 'answer':
      return `검색 중 · 파일 ${n}개의 이름 및 검색 대상 본문 대조`;
    case 'done':
      return `검색 완료 · 파일 ${n}개 확인 · 관련 파일 ${String(turn.sources?.length ?? 0)}개`;
    case 'failed':
      return turn.failure ?? ANSWER_FAILED;
  }
}

/** The answer split into text and the source numbers written as [n]. */
export function answerParts(answer: string): ({ text: string } | { cite: number })[] {
  return answer
    .split(/(\[\d+\])/)
    .filter((part) => part !== '')
    .map((part) => {
      const match = /^\[(\d+)\]$/.exec(part);
      return match ? { cite: Number(match[1]) } : { text: part };
    });
}

/** The folder line of a source card: `./docs/specs`, or 현재 폴더 for the conversation's folder. */
export function sourceFolderLabel(source: Source): string {
  return source.relativeFolder.length ? `./${source.relativeFolder.join('/')}` : '현재 폴더';
}

/** Why the source matched, as in the prototype's `sourceCard`. */
export function sourceReason(source: Source): string {
  if (source.matchedIn === 'attachment') return '질문에 첨부한 자료예요.';
  // A source found only by vector search has no question word in its text.
  if (source.matchedIn === 'body' && source.matchedTerms.length === 0) {
    return '질문과 비슷한 내용이 본문에 있어요.';
  }
  const where = source.matchedIn === 'body' ? '본문' : '파일명';
  return `${where}에 ‘${source.matchedTerms.join('’, ‘')}’가 있어요.`;
}

/**
 * What a source card says when "열기" or "폴더에서 보기" fails. A source can
 * outlive access to its file: the index is kept when permission is lost or a
 * drive is disconnected (MVP spec "권한을 잃은 문서"). The wording follows the
 * open-folder messages (MVP spec "열린 폴더를 읽지 못할 때"). `access-denied` gets
 * "설정 열기" after it on macOS (the store decides, with the platform).
 */
export function sourceErrorMessage(code: ApiErrorCode): string | null {
  switch (code) {
    case 'cancelled':
    case 'invalid-input':
      return null;
    case 'not-found':
      return '파일을 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.';
    case 'access-denied':
      return '이 파일을 열 수 있는 권한이 없어요.';
    case 'temporarily-unavailable':
      return '지금은 이 파일을 열 수 없어요.';
    default:
      return '파일을 열지 못했어요.';
  }
}
