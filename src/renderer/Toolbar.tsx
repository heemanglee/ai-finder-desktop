import { Icon } from './Icon';
import { useBrowserStore } from './store/browser-store';
import { useUiStore } from './store/ui-store';

export function Toolbar() {
  const panelOpen = useUiStore((state) => state.panelOpen);
  const togglePanel = useUiStore((state) => state.togglePanel);
  const title = useBrowserStore((state) => state.view?.folder.name ?? '');

  return (
    <header className="toolbar">
      {/* Holds the folder name. It also pushes the capsules to the right edge. */}
      <strong id="title">{title}</strong>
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
