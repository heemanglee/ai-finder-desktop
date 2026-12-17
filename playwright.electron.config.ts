import { defineConfig } from '@playwright/test';

// End-to-end tests of the built Electron app (`npm run build` first). They need
// the KURE-v1 model file, so they run only when AIF_MODEL_PATH points to it.
// The app under test keeps its window hidden and stays out of the Dock and the focus, so a
// run does not interrupt the person at the computer. AIF_TEST_HIDE_WINDOW=0 shows it.
process.env.AIF_TEST_HIDE_WINDOW ??= '1';

export default defineConfig({
  testDir: 'tests/electron',
  reporter: [['list']],
  forbidOnly: Boolean(process.env.CI),
  timeout: 180_000,
});
