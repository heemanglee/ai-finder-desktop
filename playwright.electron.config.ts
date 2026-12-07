import { defineConfig } from '@playwright/test';

// End-to-end tests of the built Electron app (`npm run build` first). They need
// the KURE-v1 model file, so they run only when AIF_MODEL_PATH points to it.
export default defineConfig({
  testDir: 'tests/electron',
  reporter: [['list']],
  forbidOnly: Boolean(process.env.CI),
  timeout: 180_000,
});
