import { describe, expect, it } from 'vitest';
import {
  activeStep,
  answerParts,
  applyAnswerEvent,
  askFailure,
  newTurn,
  progressText,
  sourceErrorMessage,
  sourceFolderLabel,
  sourceReason,
  stepLabels,
} from '../../src/renderer/panel/answer-turn';
import type { Source } from '../../src/shared/assistant';
import type { FileId } from '../../src/shared/files';

const source = (change: Partial<Source> = {}): Source => ({
  number: 1,
  fileId: 'f1' as FileId,
  path: '/홈/ai-finder/AGENTS.md',
  name: 'AGENTS.md',
  relativeFolder: [],
  matchedIn: 'body',
  matchedTerms: ['agents.md', '작업'],
  excerpt: '작업 지침',
  attached: false,
  ...change,
});

describe('progress of an answer', () => {
  it('shows the scope step without a count until the match event brings n (AIF-10 follow-up)', () => {
    const asked = newTurn(1, 'AGENTS.md의 작업 지침은 뭐야?', []);

    expect(activeStep(asked.stage)).toBe(0);
    expect(stepLabels('ai-finder', asked.candidateCount)).toEqual([
      'ai-finder 및 하위 폴더 범위 확인',
      '파일 이름과 본문 대조',
      '답변 정리',
    ]);
    expect(progressText(asked, 'ai-finder')).toBe('검색 중 · ai-finder 폴더와 하위 경로 확인');

    const matching = applyAnswerEvent(asked, {
      type: 'stage',
      requestId: 'r1',
      stage: 'match',
      candidateCount: 9,
    });
    expect(activeStep(matching.stage)).toBe(1);
    expect(stepLabels('ai-finder', matching.candidateCount)[1]).toBe('파일 9개의 이름과 본문 대조');
    expect(progressText(matching, 'ai-finder')).toBe(
      '검색 중 · 파일 9개의 이름 및 검색 대상 본문 대조',
    );
  });

  it('reports n from candidateCount and m from the number of sources when done', () => {
    let turn = newTurn(1, 'q', []);
    turn = applyAnswerEvent(turn, { type: 'stage', requestId: 'r', stage: 'scope' });
    turn = applyAnswerEvent(turn, {
      type: 'stage',
      requestId: 'r',
      stage: 'match',
      candidateCount: 9,
    });
    turn = applyAnswerEvent(turn, { type: 'stage', requestId: 'r', stage: 'answer' });
    expect(activeStep(turn.stage)).toBe(2);
    turn = applyAnswerEvent(turn, {
      type: 'sources',
      requestId: 'r',
      sources: [source(), source({ number: 2 })],
    });
    turn = applyAnswerEvent(turn, { type: 'answer-delta', requestId: 'r', text: '찾았어요 ' });
    turn = applyAnswerEvent(turn, { type: 'answer-delta', requestId: 'r', text: '[1].' });
    turn = applyAnswerEvent(turn, { type: 'done', requestId: 'r' });

    expect(turn.answer).toBe('찾았어요 [1].');
    expect(progressText(turn, 'ai-finder')).toBe('검색 완료 · 파일 9개 확인 · 관련 파일 2개');
  });

  it('counts m as 0 when no source is found', () => {
    let turn = newTurn(1, 'q', []);
    turn = applyAnswerEvent(turn, {
      type: 'stage',
      requestId: 'r',
      stage: 'match',
      candidateCount: 9,
    });
    turn = applyAnswerEvent(turn, { type: 'sources', requestId: 'r', sources: [] });
    turn = applyAnswerEvent(turn, { type: 'done', requestId: 'r' });

    expect(progressText(turn, 'ai-finder')).toBe('검색 완료 · 파일 9개 확인 · 관련 파일 0개');
  });

  it('ignores events after the turn finished', () => {
    const failed = applyAnswerEvent(newTurn(1, 'q', []), {
      type: 'failed',
      requestId: 'r',
      message: 'model crashed',
    });

    expect(applyAnswerEvent(failed, { type: 'done', requestId: 'r' })).toBe(failed);
    expect(progressText(failed, 'x')).toBe('답변을 만들지 못했어요. 다시 물어봐 주세요.');
    // The message from main is for logs and is not shown.
    expect(progressText(failed, 'x')).not.toContain('model crashed');
  });

  it('shows nothing for a cancelled ask', () => {
    expect(askFailure('cancelled')).toBeNull();
    expect(askFailure('internal')).toBe('답변을 만들지 못했어요. 다시 물어봐 주세요.');
  });
});

describe('answer and source cards', () => {
  it('splits the answer at the source numbers', () => {
    expect(answerParts('‘AGENTS.md’에서 찾았어요 [1]. 또 [2]')).toEqual([
      { text: '‘AGENTS.md’에서 찾았어요 ' },
      { cite: 1 },
      { text: '. 또 ' },
      { cite: 2 },
    ]);
  });

  it('writes the folder, relative to the conversation folder, and the reason as the prototype', () => {
    expect(sourceFolderLabel(source())).toBe('현재 폴더');
    expect(sourceFolderLabel(source({ relativeFolder: ['docs', 'specs'] }))).toBe('./docs/specs');
    expect(sourceReason(source())).toBe('본문에 ‘agents.md’, ‘작업’가 있어요.');
    expect(sourceReason(source({ matchedIn: 'name', matchedTerms: ['readme.md'] }))).toBe(
      '파일명에 ‘readme.md’가 있어요.',
    );
    expect(sourceReason(source({ matchedIn: 'attachment', matchedTerms: [] }))).toBe(
      '질문에 첨부한 자료예요.',
    );
  });

  it('tells why a source cannot be opened, and stays quiet for cancelled and invalid input', () => {
    expect(sourceErrorMessage('access-denied')).toBe('이 파일을 열 수 있는 권한이 없어요.');
    expect(sourceErrorMessage('not-found')).toBe(
      '파일을 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.',
    );
    expect(sourceErrorMessage('temporarily-unavailable')).toBe('지금은 이 파일을 열 수 없어요.');
    expect(sourceErrorMessage('internal')).toBe('파일을 열지 못했어요.');
    expect(sourceErrorMessage('cancelled')).toBeNull();
    expect(sourceErrorMessage('invalid-input')).toBeNull();
  });
});
