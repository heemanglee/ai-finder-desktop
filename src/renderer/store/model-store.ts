import { create } from 'zustand';
import { MODEL_FILE_BYTES, type ModelName, type ModelStatus } from '../../shared/assistant';
import type { Result } from '../../shared/result';
import { aiFinder } from '../api';
import { modelNotice } from '../panel/model-notice';

// The install state of the two models (preload API "모델 설치 상태와 설정 열기").
// The panel shows the install notice from it, and the question box is blocked
// while the notice shows.

interface ModelState {
  /** The last states main reported. Null while unknown: then no notice shows. */
  statuses: Record<ModelName, ModelStatus> | null;
  /** Whether the last `models.install()` failed. The notice then says so at its bottom. */
  installFailed: boolean;
  /** Reads the states and follows `models.onStatus`. Returns the unsubscribe. */
  start: () => () => void;
  /** Starts the download. A failure shows at the bottom of the panel notice. */
  install: () => Promise<void>;
  /**
   * A question failed with `model-not-installed`: the notice shows as before
   * downloading, unless it already shows another notice.
   */
  notInstalled: () => void;
}

/** A rejected call has no Result: it counts as `internal`. */
async function settle<T>(call: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await call();
  } catch (error) {
    return { ok: false, error: { code: 'internal', message: String(error) } };
  }
}

/** Both models before downloading, with the sizes pinned in the app. */
function allMissing(): Record<ModelName, ModelStatus> {
  return {
    embedding: { state: 'missing', totalBytes: MODEL_FILE_BYTES.embedding },
    answer: { state: 'missing', totalBytes: MODEL_FILE_BYTES.answer },
  };
}

/** Both model files together: from main's states, or the sizes pinned in the app until they are known. */
export function modelsTotalBytes(): number {
  const statuses = useModelStore.getState().statuses ?? allMissing();
  return statuses.embedding.totalBytes + statuses.answer.totalBytes;
}

export const useModelStore = create<ModelState>()((set, get) => {
  /**
   * Takes new states. The install failure line goes once the notice changes:
   * another notice, or none (MVP spec "`install()` 실패 문구의 세부").
   */
  const receive = (statuses: Record<ModelName, ModelStatus>) => {
    const before = modelNotice(get().statuses)?.state;
    const after = modelNotice(statuses)?.state;
    set((state) => ({
      statuses,
      installFailed: state.installFailed && before === after,
    }));
  };

  return {
    statuses: null,
    installFailed: false,
    start: () => {
      // An event newer than the read wins, so a late reply cannot bring older states back.
      let events = 0;
      const unsubscribe = aiFinder().models.onStatus((statuses) => {
        events += 1;
        receive(statuses);
      });
      const seen = events;
      void settle(() => aiFinder().models.status()).then((result) => {
        // A failed read shows no notice and leaves the question box open.
        if (result.ok && events === seen) receive(result.value);
      });
      return unsubscribe;
    },
    install: async () => {
      const result = await settle(() => aiFinder().models.install());
      if (result.ok) set({ installFailed: false });
      else if (result.error.code !== 'cancelled') set({ installFailed: true });
    },
    notInstalled: () => {
      if (modelNotice(get().statuses) === null) receive(allMissing());
    },
  };
});
