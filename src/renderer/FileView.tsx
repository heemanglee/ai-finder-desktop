import { Icon } from './Icon';
import { useBrowserStore } from './store/browser-store';
import { useUiStore } from './store/ui-store';
import { ColumnView } from './views/ColumnView';
import { GalleryView } from './views/GalleryView';
import { IconView } from './views/IconView';
import { ListView } from './views/ListView';

/** The open folder in the view mode chosen in the toolbar, with the summary bar above it. */
export function FileView() {
  const view = useBrowserStore((state) => state.view);
  const viewMode = useUiStore((state) => state.viewMode);
  if (!view) return null;

  // The column view still shows its columns for an empty folder, as in the prototype.
  const empty = view.entries.length === 0 && viewMode !== 'columns';

  return (
    <>
      {view.summary !== null && (
        <div id="summary" className="summary" title={view.summary}>
          <Icon name="sparkle" />
          <span>{view.summary}</span>
        </div>
      )}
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
