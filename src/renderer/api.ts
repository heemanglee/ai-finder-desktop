import type { AiFinderApi } from '../shared/api';

/**
 * The preload API. In Electron the preload script defines it. In the
 * browser-only dev server the mock preload (src/preload/mock) does.
 */
export function aiFinder(): AiFinderApi {
  if (typeof window === 'undefined' || !('aiFinder' in window)) {
    throw new Error(
      'window.aiFinder is missing. Start the app with npm run dev or npm run dev:renderer.',
    );
  }
  return window.aiFinder;
}
