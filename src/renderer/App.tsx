import { useEffect } from 'react';
import { FileView } from './FileView';
import { IconSprite } from './Icon';
import { PathBar } from './PathBar';
import { aiFinder } from './api';
import { shortcutAction } from './shortcuts';
import { Sidebar } from './Sidebar';
import { useBrowserStore } from './store/browser-store';
import { useUiStore } from './store/ui-store';
import { useViewStore } from './store/view-store';
import { Toolbar } from './Toolbar';

/** Clicks on these keep the selection: items, buttons, column headers, and the previews. */
const KEEPS_SELECTION = '[data-path], button, th, .preview-column, .stage';

/**
 * The window frame: sidebar, toolbar, file view, assistant panel, and path bar.
 * Element names and classes follow docs/prototypes/finder/index.html so the
 * prototype CSS and the visual reference tests apply unchanged.
 */
export function App() {
  const panelOpen = useUiStore((state) => state.panelOpen);
  const start = useBrowserStore((state) => state.start);

  useEffect(() => {
    void start();
  }, [start]);

  // Main reports changes made outside the app in the folder now open.
  useEffect(
    () =>
      aiFinder().files.onFolderChanged((change) => {
        void useBrowserStore.getState().folderChanged(change.path);
      }),
    [],
  );

  useEffect(() => {
    const { platform } = aiFinder();
    const onKeyDown = (event: KeyboardEvent) => {
      // Text fields keep their own ⌘↑ and Alt+arrow keys, as in the prototype.
      if (event.target instanceof Element && event.target.closest('textarea, input')) return;
      const action = shortcutAction(event, platform);
      if (!action) return;
      event.preventDefault();
      const browser = useBrowserStore.getState();
      if (action === 'back') void browser.goBack();
      else if (action === 'forward') void browser.goForward();
      else if (action === 'up') void browser.goUp();
      else useUiStore.getState().setViewMode(action.view);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  return (
    <>
      <IconSprite />
      {/* data-platform leaves room for the Windows window buttons at the right end of the toolbar. */}
      <main className="window" aria-label="AI Finder" data-platform={aiFinder().platform}>
        <nav className="sidebar" aria-label="사이드바">
          {/* Space for the macOS traffic-light buttons drawn by the system (titleBarStyle 'hiddenInset').
              Both systems drag the window by it. */}
          <div className="traffic" aria-hidden="true">
            <span></span>
            <span></span>
            <span></span>
          </div>
          <Sidebar />
        </nav>
        <section className="content">
          <Toolbar />
          <div className="body">
            {/* A click on empty space clears the selection, as in the prototype. */}
            <article
              id="browser"
              onClick={(event) => {
                if (event.target instanceof Element && !event.target.closest(KEEPS_SELECTION)) {
                  useViewStore.getState().clearSelection();
                }
              }}
            >
              <FileView />
            </article>
            <aside id="panel" aria-label="파일 도우미" hidden={!panelOpen}></aside>
          </div>
          <nav id="path" className="pathbar" aria-label="경로">
            <PathBar />
          </nav>
        </section>
      </main>
    </>
  );
}
