import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, normalizePath, type Plugin, type UserConfig } from 'vite';

// The browser-only renderer server (npm run dev:renderer) listens on a fixed port so that
// Playwright and the prototype's visual reference tests can reach it. RENDERER_PORT overrides it.
const port = process.env.RENDERER_PORT;

/**
 * Renderer build and dev server settings. electron-vite uses them for the app window,
 * and Vite uses them on their own to serve the renderer in a browser without Electron.
 */
export const rendererConfig: UserConfig = {
  root: resolve(import.meta.dirname, 'src/renderer'),
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: port ? Number(port) : 5173,
    strictPort: port !== undefined,
  },
  build: {
    rolldownOptions: {
      input: { index: resolve(import.meta.dirname, 'src/renderer/index.html') },
    },
  },
};

/**
 * A browser has no Electron preload, so the browser-only server loads the mock preload
 * (src/preload/mock) before the renderer. The renderer code itself does not import it.
 */
export function mockPreload(): Plugin {
  const script = resolve(import.meta.dirname, 'src/preload/mock/browser.ts');
  return {
    name: 'aif-mock-preload',
    apply: 'serve',
    transformIndexHtml: () => [
      {
        tag: 'script',
        attrs: { type: 'module', src: `/@fs/${normalizePath(script).replace(/^\//, '')}` },
        injectTo: 'head',
      },
    ],
  };
}

export default defineConfig({
  ...rendererConfig,
  plugins: [...(rendererConfig.plugins ?? []), mockPreload()],
});
