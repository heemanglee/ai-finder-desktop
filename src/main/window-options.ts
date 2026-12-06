import type { BrowserWindowConstructorOptions } from 'electron';

const WINDOW_WIDTH = 1280;
const WINDOW_HEIGHT = 800;

/**
 * Options for the main window. The renderer is sandboxed and isolated, so it
 * reaches files only through the preload API.
 */
export function createWindowOptions(
  platform: NodeJS.Platform,
  preloadPath: string,
): BrowserWindowConstructorOptions {
  return {
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    show: false,
    // macOS keeps the traffic-light buttons inside the Finder-style toolbar.
    ...(platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const } : {}),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  };
}
