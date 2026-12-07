/// <reference types="vite/client" />
import type { AiFinderApi } from '../shared/api';

declare global {
  interface Window {
    /** Exposed by the preload script. See src/shared/api.ts. */
    readonly aiFinder: AiFinderApi;
  }
}
