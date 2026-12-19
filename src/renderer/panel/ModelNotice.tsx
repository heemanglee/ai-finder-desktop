import { Icon } from '../Icon';
import { useModelStore } from '../store/model-store';
import {
  gigabytes,
  INSTALL_FAILED,
  modelSizeLine,
  type ModelNotice as Notice,
} from './model-notice';

/** The progress bar of the download, gray while it is stopped. */
function ModelBar({ notice }: { notice: Notice }) {
  return (
    <div
      className={notice.state === 'interrupted' ? 'job-bar model-bar stopped' : 'job-bar model-bar'}
      role="progressbar"
      aria-label="검색 모델 내려받기 진행률"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={notice.percent}
    >
      <span style={{ width: `${String(notice.percent)}%` }}></span>
    </div>
  );
}

/** The purple button of the notice. Every one of them starts the download. */
function InstallButton({ label }: { label: string }) {
  return (
    <button
      type="button"
      className="notice-action"
      onClick={() => void useModelStore.getState().install()}
    >
      <Icon name="sparkle" />
      {label}
    </button>
  );
}

/**
 * The model install notice in the panel's notice place (prototype
 * `modelNotice`): before downloading, downloading, stopped, or a corrupt file.
 * A failed `models.install()` adds a line at the bottom.
 */
export function ModelNotice({ notice }: { notice: Notice }) {
  const installFailed = useModelStore((state) => state.installFailed);
  const amount = `${gigabytes(notice.receivedBytes)} / ${gigabytes(notice.totalBytes)}`;
  return (
    <div id="index-notice" className="index-notice">
      {notice.state === 'downloading' && (
        <>
          <p className="notice-title">{`검색 모델을 내려받는 중 · ${String(notice.percent)}%`}</p>
          <ModelBar notice={notice} />
          <p>{`${amount} · 내려받는 동안에도 파일을 둘러볼 수 있어요.`}</p>
        </>
      )}
      {notice.state === 'interrupted' && (
        <>
          <p className="notice-title" role="alert">
            {`내려받기가 멈췄어요 · ${String(notice.percent)}%`}
          </p>
          <ModelBar notice={notice} />
          <p>
            {`${amount} · 인터넷 연결과 저장 공간을 확인한 뒤 다시 시도해 주세요. 받은 부분부터 이어서 받아요.`}
          </p>
          <InstallButton label="다시 시도" />
        </>
      )}
      {notice.state === 'verify-failed' && (
        <>
          <p className="notice-title" role="alert">
            내려받은 모델 파일이 손상됐어요
          </p>
          <p>처음부터 다시 내려받아야 질문할 수 있어요.</p>
          <InstallButton label="다시 내려받기" />
        </>
      )}
      {notice.state === 'missing' && (
        <>
          <p className="notice-title">검색 모델을 내려받으면 질문할 수 있어요</p>
          <p>
            {`${modelSizeLine(notice.totalBytes)} 내려받은 뒤에는 인터넷 없이 동작하고, 문서 내용은 컴퓨터 밖으로 보내지 않아요.`}
          </p>
          <InstallButton label="모델 내려받기" />
        </>
      )}
      {installFailed && <p role="alert">{INSTALL_FAILED}</p>}
    </div>
  );
}
