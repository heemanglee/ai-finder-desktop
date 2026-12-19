import type { ApiErrorCode } from '../../shared/result';
import { ACCESS_HELP, offersSettings, openAccessSettings } from '../access-settings';
import { aiFinder } from '../api';
import { useMenuStore } from '../store/menu-store';

/**
 * Shows a failure notice with 닫기, titled with the menu item's name. A
 * permission failure on macOS adds the fix as a second paragraph and a blue
 * "설정 열기" (MVP spec "접근 권한이 없을 때", 안내 대화상자).
 */
export function showFailureNotice(
  title: string,
  text: string,
  code: ApiErrorCode,
  closed?: () => void,
): void {
  const settings = offersSettings(code, aiFinder().platform);
  useMenuStore.getState().showDialog(
    settings
      ? {
          kind: 'notice',
          title,
          text: [text, ACCESS_HELP],
          closed,
          action: { label: '설정 열기', run: () => void openAccessSettings() },
        }
      : { kind: 'notice', title, text, closed },
  );
}
