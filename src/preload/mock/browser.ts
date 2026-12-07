import { createMockApi } from './index';

// Loaded before the renderer by the browser-only dev server (vite.renderer.config.ts), where
// there is no Electron preload. It defines `window.aiFinder` the way contextBridge does.
Object.defineProperty(window, 'aiFinder', { value: createMockApi(), enumerable: true });
