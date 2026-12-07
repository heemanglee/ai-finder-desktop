import { IconSprite } from './Icon';
import { useUiStore } from './store/ui-store';
import { Toolbar } from './Toolbar';

/**
 * The window frame: sidebar, toolbar, file view, assistant panel, and path bar.
 * Element names and classes follow docs/prototypes/finder/index.html so the
 * prototype CSS and the visual reference tests apply unchanged.
 */
export function App() {
  const panelOpen = useUiStore((state) => state.panelOpen);

  return (
    <>
      <IconSprite />
      <main className="window" aria-label="AI Finder">
        <nav className="sidebar" aria-label="사이드바">
          {/* Space for the macOS traffic-light buttons drawn by the system (titleBarStyle 'hiddenInset'). */}
          <div className="traffic" aria-hidden="true">
            <span></span>
            <span></span>
            <span></span>
          </div>
        </nav>
        <section className="content">
          <Toolbar />
          <div className="body">
            <article id="browser"></article>
            <aside id="panel" aria-label="파일 도우미" hidden={!panelOpen}></aside>
          </div>
          <nav id="path" className="pathbar" aria-label="경로"></nav>
        </section>
      </main>
    </>
  );
}
