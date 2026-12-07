import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import { parsePreloadMode } from './src/preload/mode';
import { rendererConfig } from './vite.renderer.config';

// AIF_PRELOAD=mock npm run dev opens the app with the prototype's sample data instead of main.
const preloadMode = parsePreloadMode(process.env.AIF_PRELOAD);

export default defineConfig({
  main: {
    build: {
      rolldownOptions: {
        input: {
          index: resolve(import.meta.dirname, 'src/main/index.ts'),
          // The indexing worker runs in its own utilityProcess, so it is built as a separate entry.
          'indexing-worker': resolve(import.meta.dirname, 'src/workers/indexing/index.ts'),
        },
      },
    },
  },
  preload: {
    define: { __AIF_PRELOAD__: JSON.stringify(preloadMode) },
    build: {
      rolldownOptions: {
        input: { index: resolve(import.meta.dirname, 'src/preload/index.ts') },
        // Sandboxed preload scripts must be CommonJS.
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: rendererConfig,
});
