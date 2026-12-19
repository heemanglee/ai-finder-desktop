import { defineConfig } from '@playwright/test';

// End-to-end tests of the built Electron app (`npm run build` first). Most need
// the model files, so they run only when AIF_MODEL_PATH (and AIF_ANSWER_MODEL_PATH)
// point to them. CI runs `pdf.spec.ts`, whose first two tests need no model.
// The app under test keeps its window hidden and stays out of the Dock and the focus, so a
// run does not interrupt the person at the computer. AIF_TEST_HIDE_WINDOW=0 shows it.
process.env.AIF_TEST_HIDE_WINDOW ??= '1';

export default defineConfig({
  testDir: 'tests/electron',
  reporter: [['list']],
  forbidOnly: Boolean(process.env.CI),
  timeout: 180_000,
});
