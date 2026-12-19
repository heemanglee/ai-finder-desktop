import type { ApiErrorCode } from '../../shared/result';

// What the file operations show when they fail (MVP spec "파일 작업 화면: 복사·이동
// 대상 폴더와 실패 문구"). The words reuse the open folder error and the source
// card messages.

/** Operations with a dialog: their failure shows under the field and the dialog stays open. */
export type DialogOperation = 'rename' | 'newFolder' | 'copy' | 'move';
/** Operations without a dialog: their failure shows in a notice titled with the menu item's name. */
export type NoticeOperation = 'trash' | 'openWithDefaultApp';

/** For `already-exists` and `invalid-name` on rename and new folder (prototype `nameDialog`). */
const NAME_ERROR = '중복되지 않는 유효한 이름을 입력하세요.';
/** For `already-exists` on move (preload API "복사할 때 이름이 겹치면"). */
const MOVE_NAME_TAKEN = '같은 이름의 항목이 있습니다.';
/** The notice after copy or move fails with `not-found`. */
const TRANSFER_NOT_FOUND = '항목이나 대상 폴더를 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.';
/** The notice after 기본 앱으로 열기 fails with `not-found`. */
const OPEN_NOT_FOUND = '파일을 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.';

const ACCESS_DENIED = '이 위치에서 작업할 수 있는 권한이 없어요.';
const UNAVAILABLE = '지금은 이 작업을 할 수 없어요. 잠시 뒤 다시 시도해 주세요.';

/** For `internal`, `invalid-input`, and codes the operation never returns. */
const FAILED: Record<DialogOperation | NoticeOperation, string> = {
  rename: '이름을 바꾸지 못했어요.',
  newFolder: '폴더를 만들지 못했어요.',
  copy: '복사하지 못했어요.',
  move: '이동하지 못했어요.',
  trash: '휴지통으로 이동하지 못했어요.',
  openWithDefaultApp: '파일을 열지 못했어요.',
};

/** The menu item names, which title the notices. */
export const OPERATION_TITLE: Record<DialogOperation | NoticeOperation, string> = {
  rename: '이름 변경',
  newFolder: '새 폴더',
  copy: '복사',
  move: '이동',
  trash: '휴지통으로 이동',
  openWithDefaultApp: '기본 앱으로 열기',
};

/**
 * What a dialog does when its operation fails:
 * - `field`: stays open with `text` under the field (empty `text` shows nothing),
 * - `refresh`: closes and reads the list again,
 * - `notice`: closes and shows `text` in a notice.
 */
export type DialogFailure =
  { kind: 'field'; text: string } | { kind: 'refresh' } | { kind: 'notice'; text: string };

export function dialogFailure(operation: DialogOperation, code: ApiErrorCode): DialogFailure {
  switch (code) {
    case 'cancelled':
      return { kind: 'field', text: '' };
    case 'already-exists':
      if (operation === 'move') return { kind: 'field', text: MOVE_NAME_TAKEN };
      if (operation === 'copy') break;
      return { kind: 'field', text: NAME_ERROR };
    case 'invalid-name':
      if (operation === 'rename' || operation === 'newFolder') {
        return { kind: 'field', text: NAME_ERROR };
      }
      break;
    case 'not-found':
      if (operation === 'rename' || operation === 'newFolder') return { kind: 'refresh' };
      return { kind: 'notice', text: TRANSFER_NOT_FOUND };
    case 'access-denied':
      return { kind: 'field', text: ACCESS_DENIED };
    case 'temporarily-unavailable':
      return { kind: 'field', text: UNAVAILABLE };
    default:
      break;
  }
  return { kind: 'field', text: FAILED[operation] };
}

/**
 * What an operation without a dialog shows when it fails: the notice text and
 * whether to read the list again (right away when there is no notice,
 * otherwise once it closes). Null `text` shows nothing.
 */
export function noticeFailure(
  operation: NoticeOperation,
  code: ApiErrorCode,
): { text: string | null; refresh: boolean } {
  switch (code) {
    case 'cancelled':
      return { text: null, refresh: false };
    case 'not-found':
      // An item already gone from the trash's point of view needs no notice.
      return operation === 'trash'
        ? { text: null, refresh: true }
        : { text: OPEN_NOT_FOUND, refresh: true };
    case 'access-denied':
      return {
        text:
          operation === 'trash'
            ? '휴지통으로 이동할 수 있는 권한이 없어요.'
            : '이 파일을 열 수 있는 권한이 없어요.',
        refresh: false,
      };
    case 'temporarily-unavailable':
      return {
        text:
          operation === 'trash'
            ? '지금은 휴지통으로 이동할 수 없어요.'
            : '지금은 이 파일을 열 수 없어요.',
        refresh: false,
      };
    default:
      return { text: FAILED[operation], refresh: false };
  }
}

// What the search scope calls show when they fail (MVP spec "검색 대상 반영 화면:
// 호출 실패와 실패한 작업"). A failed call made no job, so the popover does not open.

/** The search scope calls. "include" is the item menu, the empty area menu, and the panel button. */
export type SearchScopeCall = 'include' | 'refresh' | 'exclude';

const SCOPE_FAILED: Record<SearchScopeCall, string> = {
  include: '검색 대상에 포함하지 못했어요.',
  refresh: '검색 대상을 새로 고치지 못했어요.',
  exclude: '검색 대상에서 제거하지 못했어요.',
};

/**
 * The text of a failed search scope call, and whether to read the list again
 * once the notice closes. Null `text` shows nothing (`cancelled`). Codes the
 * table does not list for the call get the `internal` text.
 */
export function searchScopeFailure(
  call: SearchScopeCall,
  code: ApiErrorCode,
): { text: string | null; refresh: boolean } {
  if (code === 'cancelled') return { text: null, refresh: false };
  if (call === 'include') {
    switch (code) {
      case 'not-found':
        return { text: '항목을 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.', refresh: true };
      case 'access-denied':
        return { text: '이 항목을 열 수 있는 권한이 없어요.', refresh: false };
      case 'temporarily-unavailable':
        return {
          text: '지금은 이 항목을 검색 대상에 포함할 수 없어요. 잠시 뒤 다시 시도해 주세요.',
          refresh: false,
        };
      default:
        break;
    }
  }
  return { text: SCOPE_FAILED[call], refresh: false };
}

/**
 * The first paragraph of the notice when `include` or `refresh` fails with
 * `model-not-installed` (MVP spec "모델 없이 검색 대상에 포함할 때").
 */
export function modelNeededText(call: 'include' | 'refresh'): string {
  return call === 'include'
    ? '검색 모델을 내려받은 뒤에 검색 대상에 포함할 수 있어요.'
    : '검색 모델을 내려받은 뒤에 검색 대상을 새로 고칠 수 있어요.';
}

/**
 * What the large folder confirmation does when 포함 (`searchScope.confirmJob`)
 * fails (MVP spec "독립 검증에서 정한 동작"):
 * - `field`: stays open with `text` under the dialog text. 포함 again retries.
 * - `close`: closes without a text and reads the jobs again. `cancelled` means the
 *   job no longer waits for confirmation, so pressing 포함 again would do the same.
 * `notFound` tells 취소 to close and read the jobs again even if cancelling fails.
 */
export type ConfirmJobFailure =
  { kind: 'field'; text: string; notFound: boolean } | { kind: 'close' };

export function confirmJobFailure(code: ApiErrorCode): ConfirmJobFailure {
  if (code === 'cancelled') return { kind: 'close' };
  if (code === 'not-found') {
    return {
      kind: 'field',
      text: '이 작업을 찾을 수 없어요. 취소한 뒤 다시 검색 대상에 포함해 주세요.',
      notFound: true,
    };
  }
  return { kind: 'field', text: SCOPE_FAILED.include, notFound: false };
}
