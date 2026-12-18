import { aiFinder } from './api';
import { Icon, type IconName } from './Icon';
import { ActivityButton } from './search-scope/Activity';
import { shortcutLabel } from './shortcuts';
import { useBrowserStore } from './store/browser-store';
import { useUiStore, type ViewMode } from './store/ui-store';

// In toolbar order, which is also the order of the ⌘1~⌘4 keys (shortcuts.ts).
const VIEW_MODES: { mode: ViewMode; label: string; icon: IconName }[] = [
  { mode: 'icons', label: '아이콘 보기', icon: 'view-icons' },
  { mode: 'list', label: '목록 보기', icon: 'view-list' },
  { mode: 'columns', label: '계층 보기', icon: 'view-columns' },
  { mode: 'gallery', label: '갤러리 보기', icon: 'view-gallery' },
];

export function Toolbar() {
  const panelOpen = useUiStore((state) => state.panelOpen);
  const togglePanel = useUiStore((state) => state.togglePanel);
  const viewMode = useUiStore((state) => state.viewMode);
  const setViewMode = useUiStore((state) => state.setViewMode);
  const title = useBrowserStore((state) => state.view?.folder.name ?? '');
  const canGoBack = useBrowserStore((state) => state.backStack.length > 0);
  const canGoForward = useBrowserStore((state) => state.forwardStack.length > 0);
  const goBack = useBrowserStore((state) => state.goBack);
  const goForward = useBrowserStore((state) => state.goForward);
  const { platform } = aiFinder();

  return (
    <header className="toolbar">
      <div className="capsule">
        <button
          id="back"
          type="button"
          className="icon-button"
          aria-label="뒤로"
          title={`뒤로 (${shortcutLabel('[', platform)})`}
          disabled={!canGoBack}
          onClick={() => void goBack()}
        >
          <Icon name="back" />
        </button>
        <button
          id="forward"
          type="button"
          className="icon-button"
          aria-label="앞으로"
          title={`앞으로 (${shortcutLabel(']', platform)})`}
          disabled={!canGoForward}
          onClick={() => void goForward()}
        >
          <Icon name="forward" />
        </button>
      </div>
      {/* Holds the folder name, cut with an ellipsis in a narrow window. It also pushes the capsules to the right edge. */}
      <strong id="title" title={title}>
        {title}
      </strong>
      <div id="views" className="capsule views" role="radiogroup" aria-label="보기 방식">
        {VIEW_MODES.map(({ mode, label, icon }, index) => (
          <button
            key={mode}
            type="button"
            className="icon-button"
            role="radio"
            aria-checked={viewMode === mode}
            aria-label={label}
            title={`${label} (${shortcutLabel(String(index + 1), platform)})`}
            onClick={() => {
              setViewMode(mode);
            }}
          >
            <Icon name={icon} />
          </button>
        ))}
      </div>
      <ActivityButton />
      <div className="capsule">
        <button
          id="toggle"
          type="button"
          className="icon-button"
          aria-label="문서 검색 패널"
          aria-controls="panel"
          aria-expanded={panelOpen}
          title="문서 검색 패널"
          onClick={togglePanel}
        >
          <Icon name="panel" />
        </button>
      </div>
    </header>
  );
}
