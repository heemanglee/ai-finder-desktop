import { defineConfig } from '@playwright/test';

// Checks of an installed app from `npm run package`. AIF_APP_EXECUTABLE points to the
// app's executable, for example `<folder>/AI Finder.app/Contents/MacOS/AI Finder`.
// The app under test keeps its window hidden and stays out of the Dock and the focus, so a
// run does not interrupt the person at the computer. AIF_TEST_HIDE_WINDOW=0 shows it.
process.env.AIF_TEST_HIDE_WINDOW ??= '1';

export default defineConfig({
  testDir: 'tests/package',
  reporter: [['list']],
  forbidOnly: Boolean(process.env.CI),
  timeout: 180_000,
  workers: 1,
});
