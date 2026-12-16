import { defineConfig } from '@playwright/test';

// Checks of an installed app from `npm run package`. AIF_APP_EXECUTABLE points to the
// app's executable, for example `<folder>/AI Finder.app/Contents/MacOS/AI Finder`.
export default defineConfig({
  testDir: 'tests/package',
  reporter: [['list']],
  forbidOnly: Boolean(process.env.CI),
  timeout: 180_000,
  workers: 1,
});
