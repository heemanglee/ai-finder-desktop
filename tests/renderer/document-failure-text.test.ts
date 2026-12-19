import { describe, expect, it } from 'vitest';
import type { ApiErrorCode } from '../../src/shared/result';
import { OPEN_TITLE, readFailure, saveFailure } from '../../src/renderer/document/failure-text';

// The texts are the tables in MVP spec "편집 창과 훑어보기 화면: 실패 문구와 구현 세부".

describe('readFailure (AIF-23)', () => {
  it('opens quick look without a message for too-large and not-text', () => {
    expect(readFailure('too-large')).toEqual({ kind: 'quicklook' });
    expect(readFailure('not-text')).toEqual({ kind: 'quicklook' });
  });

  it('closes without a message when cancelled', () => {
    expect(readFailure('cancelled')).toEqual({ kind: 'close' });
  });

  it('shows the spec notices titled 열기, and reads the list again only for not-found', () => {
    expect(OPEN_TITLE).toBe('열기');
    const notices: [ApiErrorCode, string, boolean][] = [
      ['not-found', '파일을 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.', true],
      ['access-denied', '이 파일을 열 수 있는 권한이 없어요.', false],
      ['temporarily-unavailable', '지금은 이 파일을 열 수 없어요.', false],
      ['internal', '파일을 열지 못했어요.', false],
      ['invalid-input', '파일을 열지 못했어요.', false],
      ['modified-on-disk', '파일을 열지 못했어요.', false],
    ];
    for (const [code, text, refresh] of notices) {
      expect(readFailure(code), code).toEqual({ kind: 'notice', text, refresh });
    }
  });
});

describe('saveFailure (AIF-23)', () => {
  it('shows the spec texts, and nothing when cancelled', () => {
    const texts: [ApiErrorCode, string | null][] = [
      [
        'modified-on-disk',
        '다른 곳에서 파일이 바뀌어 저장하지 못했어요. 닫은 뒤 다시 열어 주세요.',
      ],
      ['access-denied', '이 파일을 저장할 수 있는 권한이 없어요.'],
      ['not-found', '파일을 찾을 수 없어 저장하지 못했어요. 옮겨졌거나 삭제됐을 수 있어요.'],
      ['too-large', '800KB를 넘어 저장하지 못했어요.'],
      ['temporarily-unavailable', '지금은 저장할 수 없어요. 잠시 뒤 다시 시도해 주세요.'],
      ['internal', '저장하지 못했어요.'],
      ['invalid-input', '저장하지 못했어요.'],
      ['not-text', '저장하지 못했어요.'],
      ['cancelled', null],
    ];
    for (const [code, text] of texts) expect(saveFailure(code), code).toBe(text);
  });
});
