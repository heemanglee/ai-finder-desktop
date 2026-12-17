/**
 * Whether tests or scripted checks asked the app to stay out of sight with
 * AIF_TEST_HIDE_WINDOW. Only the value `1` turns it on, so the app a user starts always
 * shows its window.
 */
export function windowHiddenForTests(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AIF_TEST_HIDE_WINDOW === '1';
}

interface MacApp {
  setActivationPolicy?: (policy: 'regular' | 'accessory' | 'prohibited') => void;
  dock?: { hide: () => void } | undefined;
}

/**
 * On macOS, removes the Dock icon and makes the app an accessory app, which macOS does not
 * bring to the front or give the keyboard focus. Other systems need nothing: a window that
 * is never shown takes no focus there.
 */
export function keepAppInBackground(app: MacApp, platform: NodeJS.Platform): void {
  if (platform !== 'darwin') return;
  app.setActivationPolicy?.('accessory');
  app.dock?.hide();
}
