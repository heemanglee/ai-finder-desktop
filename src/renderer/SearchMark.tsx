import type { EntryKind } from '../shared/files';
import type { ItemSearchState, SkipReason } from '../shared/search-scope';
import { Icon } from './Icon';

/** Wording fixed in the screen contract, "건너뜀 사유 문구". */
export const SKIP_REASONS: Record<SkipReason, string> = {
  'no-text-layer': '스캔한 PDF라 텍스트를 추출할 수 없어요',
  empty: '본문이 비어 있어요',
  'access-denied': '열 수 있는 권한이 없어요',
  'too-large': '파일이 너무 커서 본문을 읽지 않았어요',
  unreadable: '손상됐거나 읽을 수 없는 파일이에요',
  'temporarily-unavailable': '지금은 열 수 없어 이전 검색 결과를 유지했어요',
};

function label(state: NonNullable<ItemSearchState>, kind: EntryKind): string {
  switch (state.state) {
    case 'indexed':
      return kind === 'folder'
        ? '이 폴더에서 검색 대상에 포함된 파일은 질문에 답변할 때 근거로 사용됩니다.'
        : '이 파일의 본문은 질문에 답변할 때 근거로 사용됩니다.';
    case 'queued':
      return '검색 대상 포함 대기 중';
    case 'busy':
      return '검색 대상에 포함하는 중';
    case 'processed':
      return '본문 읽기 완료 · 모두 끝나면 검색에 반영됩니다';
    case 'failed':
      return `검색 대상에 넣지 못함 · ${SKIP_REASONS[state.reason]}`;
  }
}

function Symbol({ state }: { state: NonNullable<ItemSearchState> }) {
  switch (state.state) {
    case 'indexed':
      return <Icon name="sparkle" />;
    case 'busy':
      return <span className="spinner"></span>;
    case 'queued':
      return <span className="queue-dot"></span>;
    case 'processed':
      return <Icon name="check" />;
    case 'failed':
      return <Icon name="warn" />;
  }
}

/**
 * The state next to a name. The slot (`mark-slot`) is always there and takes no
 * space when empty, so progress can change the mark without redrawing the row.
 */
export function SearchMark({ state, kind }: { state: ItemSearchState; kind: EntryKind }) {
  const text = state ? label(state, kind) : '';
  return (
    <span className="mark-slot">
      {state && (
        <span className={`index-mark ${state.state}`} role="img" aria-label={text} title={text}>
          <Symbol state={state} />
        </span>
      )}
    </span>
  );
}
