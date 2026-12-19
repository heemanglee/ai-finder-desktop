import { useEffect } from 'react';
import { SettingsFailureDialog } from './access-settings';
import { FileView } from './FileView';
import { IconSprite } from './Icon';
import { openAreaMenu } from './menu/commands';
import { PathBar } from './PathBar';
import { aiFinder } from './api';
import { ContextMenu } from './ContextMenu';
import { Dialog } from './Dialog';
import { DocumentWindows } from './document/DocumentWindows';
import { followSelection, toggleQuickLook } from './document/quick-look';
import { Panel } from './panel/Panel';
import { ActivityPopover } from './search-scope/Activity';
import { shortcutAction } from './shortcuts';
import { Sidebar } from './Sidebar';
import { useBrowserStore } from './store/browser-store';
import { useModelStore } from './store/model-store';
import { useSearchScopeStore } from './store/search-scope-store';
import { useUiStore } from './store/ui-store';
import { useViewStore } from './store/view-store';
import { Toolbar } from './Toolbar';

/** Clicks on these keep the selection: items, buttons, column headers, and the previews. */
const KEEPS_SELECTION = '[data-path], button, th, .preview-column, .stage';
/** Right-clicks on these do not open the empty area's menu, as in the prototype. */
const NOT_EMPTY_AREA = '[data-path], button, th';

/**
 * The window frame: sidebar, toolbar, file view, assistant panel, and path bar.
 * Element names and classes follow docs/prototypes/finder/index.html so the
 * prototype CSS and the visual reference tests apply unchanged.
 */
export function App() {
  const start = useBrowserStore((state) => state.start);

  useEffect(() => {
    void start();
  }, [start]);

  // Search scope progress: the jobs, the included items, and the marks next to names.
  useEffect(() => useSearchScopeStore.getState().start(), []);

  // The install state of the models, which the panel's install notice shows.
  useEffect(() => useModelStore.getState().start(), []);

  // Main reports changes made outside the app in the folder now open.
  useEffect(
    () =>
      aiFinder().files.onFolderChanged((change) => {
        void useBrowserStore.getState().folderChanged(change.path);
      }),
    [],
  );

  // Quick look shows the item the arrow keys or a click select.
  useEffect(() => followSelection(), []);

  useEffect(() => {
    const { platform } = aiFinder();
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      // Esc closes quick look. Inside a dialog it closes only the dialog.
      if (event.key === 'Escape' && !target?.closest('dialog')) {
        if (useUiStore.getState().openedDocument?.mode === 'quicklook') {
          event.preventDefault();
          useUiStore.getState().closeDocument();
        }
        return;
      }
      // Dialogs, the editor among them, keep their keys.
      if (target?.closest('dialog')) return;
      // Space opens and closes quick look, unless a field or a button has the focus.
      if (
        event.key === ' ' &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !target?.closest('textarea, input, select, button')
      ) {
        event.preventDefault();
        toggleQuickLook();
        return;
      }
      // Text fields keep their own ⌘↑ and Alt+arrow keys, as in the prototype.
      if (target?.closest('textarea, input')) return;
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
              onContextMenu={(event) => {
                if (event.target instanceof Element && event.target.closest(NOT_EMPTY_AREA)) return;
                event.preventDefault();
                void openAreaMenu(event.clientX, event.clientY);
              }}
            >
              <FileView />
            </article>
            <Panel />
          </div>
          <nav id="path" className="pathbar" aria-label="경로">
            <PathBar />
          </nav>
        </section>
      </main>
      <ContextMenu />
      <ActivityPopover />
      <DocumentWindows />
      <Dialog />
      {/* After the dialogs, so it opens over the one whose 설정 열기 failed. */}
      <SettingsFailureDialog />
    </>
  );
}
