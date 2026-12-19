import { createMockApi } from './index';

// Loaded before the renderer by the browser-only dev server (vite.renderer.config.ts), where
// there is no Electron preload. It defines `window.aiFinder` the way contextBridge does.
// The address query sets up states only the real app reaches, as the prototype's scenario
// queries do (preload API "mock preload와 시나리오 쿼리").
const scenario = new URLSearchParams(window.location.search);
const api = createMockApi({
  models: scenario.get('models') === 'missing' ? 'missing' : 'ready',
  downloadFails: scenario.get('download') === 'fail',
  summaryDelayMs: scenario.get('summary') === 'slow' ? 3000 : 0,
  denied: scenario.getAll('denied'),
  unavailable: scenario.getAll('unavailable'),
});
Object.defineProperty(window, 'aiFinder', { value: api, enumerable: true });
