import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import type { AppPlatform } from '../shared/api';
import type { ApiErrorCode, Result } from '../shared/result';
import { aiFinder } from './api';

// "설정 열기" where a permission message shows (MVP spec "접근 권한이 없을 때").
// It opens the Full Disk Access page of System Settings through
// `system.openAccessSettings()`, and shows only on macOS: Windows has no such page.

/** The fix under a permission message, where there is room for it. */
export const ACCESS_HELP =
  'macOS가 막은 항목이라면 시스템 설정의 ‘전체 디스크 접근 권한’에서 AI Finder를 켜 주세요.';

/** Shown when the settings cannot be opened. */
const SETTINGS_FAILED =
  '설정을 열지 못했어요. 시스템 설정 › 개인정보 보호 및 보안 › 전체 디스크 접근 권한에서 AI Finder를 켜 주세요.';

/** Whether a failure with `code` gets "설정 열기": a permission failure on macOS. */
export function offersSettings(code: ApiErrorCode, platform: AppPlatform): boolean {
  return code === 'access-denied' && platform === 'darwin';
}

/** Whether the notice that the settings did not open is up. */
const useSettingsFailure = create<{ shown: boolean }>()(() => ({ shown: false }));

/**
 * Opens the settings. A failure shows its own notice over whatever is open,
 * so a dialog or the editor behind it keeps what was typed in it.
 */
export async function openAccessSettings(): Promise<void> {
  let result: Result<null>;
  try {
    result = await aiFinder().system.openAccessSettings();
  } catch (error) {
    result = { ok: false, error: { code: 'internal', message: String(error) } };
  }
  if (!result.ok) useSettingsFailure.setState({ shown: true });
}

/** The text button after a permission message in a narrow place. */
export function SettingsButton() {
  return (
    <button type="button" className="text-action" onClick={() => void openAccessSettings()}>
      설정 열기
    </button>
  );
}

/** The notice titled 설정 열기 with only 닫기, shown when the settings did not open. */
export function SettingsFailureDialog() {
  const shown = useSettingsFailure((state) => state.shown);
  return shown ? <SettingsFailureWindow /> : null;
}

function SettingsFailureWindow() {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      id="settings-failure"
      ref={ref}
      onClose={() => {
        useSettingsFailure.setState({ shown: false });
      }}
    >
      <form method="dialog">
        <h2>설정 열기</h2>
        <p>{SETTINGS_FAILED}</p>
        <div className="end">
          <button value="cancel">닫기</button>
        </div>
      </form>
    </dialog>
  );
}
