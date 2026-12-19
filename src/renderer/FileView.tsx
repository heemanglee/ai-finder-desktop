import { openAccessSettings } from './access-settings';
import { aiFinder } from './api';
import { type FolderFailure, folderFailure } from './folder-failure';
import { Icon } from './Icon';
import { type SummaryBar, useBrowserStore } from './store/browser-store';
import { useUiStore } from './store/ui-store';
import { ColumnView } from './views/ColumnView';
import { GalleryView } from './views/GalleryView';
import { IconView } from './views/IconView';
import { ListView } from './views/ListView';

/** The open folder in the view mode chosen in the toolbar, with the summary bar above it. */
export function FileView() {
  const view = useBrowserStore((state) => state.view);
  const summary = useBrowserStore((state) => state.summary);
  const error = useBrowserStore((state) => state.error);
  const viewMode = useUiStore((state) => state.viewMode);
  if (!view) return null;

  // A folder that cannot be read shows why in place of the list, in every view mode.
  const failure = error && folderFailure(error.code, aiFinder().platform);
  if (failure) {
    const path = view.folder.path;
    // Opening the same folder reads it again, without a history entry.
    return (
      <FolderFailureView
        failure={failure}
        onRetry={() => void useBrowserStore.getState().openFolder(path)}
      />
    );
  }

  // The column view still shows its columns for an empty folder, as in the prototype.
  const empty = view.entries.length === 0 && viewMode !== 'columns';

  return (
    <>
      <Summary summary={summary} />
      <div id="view" className="view">
        {!empty && viewMode === 'list' && <ListView view={view} />}
        {!empty && viewMode === 'icons' && <IconView view={view} />}
        {!empty && viewMode === 'columns' && <ColumnView view={view} />}
        {!empty && viewMode === 'gallery' && <GalleryView view={view} />}
      </div>
      <p id="empty">{empty ? '빈 폴더입니다.' : ''}</p>
    </>
  );
}

/**
 * Why the open folder is not listed, in the place of "빈 폴더입니다." (`#empty`),
 * with the fix below it. There is no summary bar: the store hides it for a
 * folder it cannot read.
 */
export function FolderFailureView({
  failure,
  onRetry,
}: {
  failure: FolderFailure;
  onRetry: () => void;
}) {
  return (
    <>
      <div id="view" className="view" />
      <p id="empty">
        <span className="empty-title">{failure.title}</span>
        {failure.help && <span className="empty-help">{failure.help}</span>}
        {failure.retry && (
          <button type="button" className="empty-action" onClick={onRetry}>
            다시 시도
          </button>
        )}
        {failure.settings && (
          <button type="button" className="empty-action" onClick={() => void openAccessSettings()}>
            설정 열기
          </button>
        )}
      </p>
    </>
  );
}

/**
 * The summary bar: the ✦ and up to two lines of the sentence, the whole of it
 * on hover. While the sentence is on its way the bar keeps its place, and after
 * a while says it is still looking, in a fainter color and without a tooltip.
 */
function Summary({ summary }: { summary: SummaryBar }) {
  if (summary.state === 'hidden') return null;
  const pending = summary.state === 'pending';
  return (
    <div
      id="summary"
      className={pending ? 'summary pending' : 'summary'}
      title={summary.state === 'shown' ? summary.text : undefined}
    >
      <Icon name="sparkle" />
      <span>
        {summary.state === 'shown' ? summary.text : pending ? '폴더 내용을 살펴보는 중이에요…' : ''}
      </span>
    </div>
  );
}
