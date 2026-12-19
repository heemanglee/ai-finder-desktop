import type { ApiErrorCode } from '../../shared/result';

// What the editor shows when `files.readText` or `files.writeText` fails (MVP
// spec "편집 창과 훑어보기 화면: 실패 문구와 구현 세부"). `too-large` and `not-text`
// on reading open quick look without a message (MVP spec "편집 창 저장 규칙"),
// and a failed save keeps the editor open with the notice in its footer.

/**
 * What opening the editor does when `files.readText` fails:
 * - `quicklook`: opens quick look instead, without a message,
 * - `notice`: closes and shows `text` in a notice titled 열기, then reads the
 *   list again if `refresh`,
 * - `close`: closes without a message (`cancelled`).
 */
export type ReadFailure =
  { kind: 'quicklook' } | { kind: 'notice'; text: string; refresh: boolean } | { kind: 'close' };

/** The notice title for a file that could not be opened. */
export const OPEN_TITLE = '열기';

export function readFailure(code: ApiErrorCode): ReadFailure {
  switch (code) {
    case 'too-large':
    case 'not-text':
      return { kind: 'quicklook' };
    case 'cancelled':
      return { kind: 'close' };
    case 'not-found':
      return {
        kind: 'notice',
        text: '파일을 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.',
        refresh: true,
      };
    case 'access-denied':
      return { kind: 'notice', text: '이 파일을 열 수 있는 권한이 없어요.', refresh: false };
    case 'temporarily-unavailable':
      return { kind: 'notice', text: '지금은 이 파일을 열 수 없어요.', refresh: false };
    default:
      return { kind: 'notice', text: '파일을 열지 못했어요.', refresh: false };
  }
}

/**
 * The notice the editor shows when `files.writeText` fails. The editor stays
 * open with the edited text. Null shows nothing (`cancelled`).
 */
export function saveFailure(code: ApiErrorCode): string | null {
  switch (code) {
    case 'cancelled':
      return null;
    case 'modified-on-disk':
      return '다른 곳에서 파일이 바뀌어 저장하지 못했어요. 닫은 뒤 다시 열어 주세요.';
    case 'access-denied':
      return '이 파일을 저장할 수 있는 권한이 없어요.';
    case 'not-found':
      return '파일을 찾을 수 없어 저장하지 못했어요. 옮겨졌거나 삭제됐을 수 있어요.';
    case 'too-large':
      return '800KB를 넘어 저장하지 못했어요.';
    case 'temporarily-unavailable':
      return '지금은 저장할 수 없어요. 잠시 뒤 다시 시도해 주세요.';
    default:
      return '저장하지 못했어요.';
  }
}
