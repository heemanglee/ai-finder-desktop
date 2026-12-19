import type { ModelName, ModelStatus } from '../../shared/assistant';

// The model install notice of the panel (MVP spec "모델 설치, 접근 권한, 일시적 실패
// 안내", preload API "설치 상태 `ModelStatus`"). The two models are shown as one
// notice with one progress.

/** The four notices: before downloading, downloading, stopped, and a corrupt file. */
export type ModelNoticeState = 'missing' | 'downloading' | 'interrupted' | 'verify-failed';

export interface ModelNotice {
  state: ModelNoticeState;
  /** Bytes received of both models: a ready model counts whole, one not downloading counts 0. */
  receivedBytes: number;
  /** Both model files together. */
  totalBytes: number;
  /** The received share in whole percent, rounded down. */
  percent: number;
}

/** Bytes a model adds to the progress. */
function receivedOf(status: ModelStatus): number {
  switch (status.state) {
    case 'ready':
      return status.totalBytes;
    case 'downloading':
    case 'interrupted':
      return status.receivedBytes;
    default:
      return 0;
  }
}

/**
 * The notice for the two model states, or null when both are ready or the
 * states are unknown (`models.status()` failed or has not answered yet). Any
 * model downloading makes it "downloading", then any stopped one "interrupted",
 * then any corrupt one "verify-failed", and otherwise it is "missing".
 */
export function modelNotice(statuses: Record<ModelName, ModelStatus> | null): ModelNotice | null {
  if (!statuses) return null;
  const all = [statuses.embedding, statuses.answer];
  if (all.every((status) => status.state === 'ready')) return null;
  const has = (state: ModelStatus['state']) => all.some((status) => status.state === state);
  const state: ModelNoticeState = has('downloading')
    ? 'downloading'
    : has('interrupted')
      ? 'interrupted'
      : has('verify-failed')
        ? 'verify-failed'
        : 'missing';
  const receivedBytes = all.reduce((sum, status) => sum + receivedOf(status), 0);
  const totalBytes = all.reduce((sum, status) => sum + status.totalBytes, 0);
  const percent = totalBytes > 0 ? Math.floor((receivedBytes / totalBytes) * 100) : 0;
  return { state, receivedBytes, totalBytes, percent };
}

/** Bytes as GB (10⁹ bytes) with one decimal, as `3.7GB`. */
export function gigabytes(bytes: number): string {
  return `${(bytes / 1e9).toFixed(1)}GB`;
}

/** The text under the include dialogs and the notice: the size of both models. */
export function modelSizeLine(totalBytes: number): string {
  return `모델 2개(약 ${gigabytes(totalBytes)})를 이 컴퓨터에 한 번 내려받아요.`;
}

/** Shown at the bottom of the notice when `models.install()` fails. */
export const INSTALL_FAILED = '내려받기를 시작하지 못했어요. 다시 시도해 주세요.';
