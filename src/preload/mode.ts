/**
 * Which API the preload script exposes as `window.aiFinder`. `ipc` forwards to
 * main. `mock` answers from the prototype's sample data without main, for
 * working on the interface before the main services exist.
 */
export type PreloadMode = 'ipc' | 'mock';

/** Reads the `AIF_PRELOAD` setting. Unset means `ipc`. */
export function parsePreloadMode(value: string | undefined): PreloadMode {
  if (value === undefined || value === '' || value === 'ipc') return 'ipc';
  if (value === 'mock') return 'mock';
  throw new Error(`AIF_PRELOAD must be "ipc" or "mock", not "${value}".`);
}
