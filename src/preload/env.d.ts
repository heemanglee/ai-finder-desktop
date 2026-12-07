import type { PreloadMode } from './mode';

declare global {
  /** Replaced at build time from AIF_PRELOAD. See electron.vite.config.ts. */
  const __AIF_PRELOAD__: PreloadMode;
}
