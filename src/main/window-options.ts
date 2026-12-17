import type { BrowserWindowConstructorOptions } from 'electron';

/** The size the window opens at, the prototype's 1280 × 800. */
const WINDOW_SIZE = { width: 1280, height: 800 };

/**
 * The smallest window. The 640 × 480 editor and Quick Look still fit inside, and
 * with the panel open the file list keeps about 410px.
 */
const MIN_WINDOW_SIZE = { width: 960, height: 600 };

/**
 * The Windows minimize, maximize, and close buttons. They are as tall as the
 * toolbar (--toolbar-height) and drawn on the toolbar background
 * (--color-window-bg) with the primary text color (--color-text) from
 * src/renderer/styles/tokens.css.
 */
export const WINDOWS_TITLE_BAR_OVERLAY = { color: '#ffffff', symbolColor: '#1d1d1f', height: 52 };

interface Size {
  width: number;
  height: number;
}

/**
 * Options for the main window. The renderer is sandboxed and isolated, so it
 * reaches files only through the preload API.
 *
 * `workArea` is the screen without the taskbar or menu bar. A window that does
 * not fit is made smaller to fit it, but never smaller than the minimum size.
 *
 * `hiddenForTests` is for a window that tests drive without ever showing it. Chromium
 * slows timers and rendering in a page it considers in the background, so that window
 * turns the slowdown off.
 */
export function createWindowOptions(
  platform: NodeJS.Platform,
  preloadPath: string,
  workArea: Size,
  hiddenForTests = false,
): BrowserWindowConstructorOptions {
  return {
    width: fit(WINDOW_SIZE.width, workArea.width, MIN_WINDOW_SIZE.width),
    height: fit(WINDOW_SIZE.height, workArea.height, MIN_WINDOW_SIZE.height),
    minWidth: MIN_WINDOW_SIZE.width,
    minHeight: MIN_WINDOW_SIZE.height,
    show: false,
    ...titleBarOptions(platform),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      ...(hiddenForTests ? { backgroundThrottling: false } : {}),
    },
  };
}

function fit(size: number, available: number, minimum: number): number {
  return Math.max(minimum, Math.min(size, Math.floor(available)));
}

/**
 * Both systems hide the OS title bar so the toolbar is the top of the window.
 * macOS keeps the traffic-light buttons inside the toolbar row. Windows draws its
 * own buttons over the right end of the toolbar, and the renderer leaves that
 * space free through the titlebar-area CSS variables.
 */
function titleBarOptions(platform: NodeJS.Platform): BrowserWindowConstructorOptions {
  if (platform === 'darwin') return { titleBarStyle: 'hiddenInset' };
  if (platform === 'win32') {
    return { titleBarStyle: 'hidden', titleBarOverlay: { ...WINDOWS_TITLE_BAR_OVERLAY } };
  }
  return {};
}
