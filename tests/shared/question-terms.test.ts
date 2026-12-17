import { describe, expect, it } from 'vitest';
import { normalizeForMatch, questionTerms } from '../../src/shared/question-terms';

describe('questionTerms', () => {
  it('keeps the words of the prototype question and drops particles and one-character words', () => {
    expect(questionTerms('제주 숙소 체크인은 몇 시야?')).toEqual(['제주', '숙소', '체크인']);
  });

  it('drops question words, keeps file name parts, and lists each word once', () => {
    expect(questionTerms('AGENTS.md에서 작업 지침은 어디 있어? 작업 지침')).toEqual([
      'agents.md',
      '작업',
      '지침',
    ]);
  });

  it('keeps a word whole when removing an ending would leave one character', () => {
    expect(questionTerms('회의는 언제야')).toEqual(['회의']);
    expect(questionTerms('포도 휴가')).toEqual(['포도', '휴가']);
  });

  it('matches a decomposed (NFD) macOS name with typed text', () => {
    const nfdName = '제주 예약 확인서.pdf'.normalize('NFD');
    expect(normalizeForMatch(nfdName).includes('예약')).toBe(true);
  });
});
