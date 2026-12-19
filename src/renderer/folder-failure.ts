import type { AppPlatform } from '../shared/api';
import type { ApiErrorCode } from '../shared/result';

// What the list area says when the open folder cannot be read (MVP spec "열린 폴더를
// 읽지 못할 때" and "모델 설치, 접근 권한, 일시적 실패 안내"). It takes the place of
// "빈 폴더입니다." (`#empty`).

/** The lines and the button shown in place of the list. */
export interface FolderFailure {
  /** The first line: why the folder is not shown. */
  title: string;
  /** The line below it: what the user can do. */
  help: string | null;
  /** Whether to show "다시 시도", which reads the same folder again. */
  retry: boolean;
}

/** The fix for `access-denied` where macOS can block an app (Full Disk Access). */
const ACCESS_HELP =
  'macOS가 막은 항목이라면 시스템 설정의 ‘전체 디스크 접근 권한’에서 AI Finder를 켜 주세요.';
const UNAVAILABLE_HELP = '외장 드라이브나 네트워크 위치라면 다시 연결한 뒤 다시 시도해 주세요.';

/**
 * The failure to show for a `files.listFolder` error, or null for the codes the
 * list area does not show: `cancelled` (a newer request decides), and
 * `invalid-input` (a bug, logged instead). The settings button for
 * `access-denied` is not here yet: AIF-45 adds it with `system.openAccessSettings`.
 */
export function folderFailure(code: ApiErrorCode, platform: AppPlatform): FolderFailure | null {
  switch (code) {
    case 'cancelled':
    case 'invalid-input':
      return null;
    case 'not-found':
      return {
        title: '폴더를 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.',
        help: null,
        retry: false,
      };
    case 'access-denied':
      // Windows has no such setting, so it shows the first line only.
      return {
        title: '이 폴더를 열 수 있는 권한이 없어요.',
        help: platform === 'darwin' ? ACCESS_HELP : null,
        retry: false,
      };
    case 'temporarily-unavailable':
      return { title: '지금은 이 폴더를 열 수 없어요.', help: UNAVAILABLE_HELP, retry: true };
    default:
      return { title: '폴더를 열지 못했어요.', help: null, retry: false };
  }
}
