import { defineConfig } from '@playwright/test';

// Interface tests run against the renderer in a browser, served by Vite without Electron.
// Browser settings match the visual reference environment in docs/prototypes/finder/SCREEN-CONTRACT.md.
const port = Number(process.env.RENDERER_PORT ?? 5174);

export default defineConfig({
  testDir: 'tests/ui',
  reporter: [['list']],
  forbidOnly: Boolean(process.env.CI),
  use: {
    baseURL: `http://127.0.0.1:${String(port)}/`,
    browserName: 'chromium',
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
    colorScheme: 'light',
    launchOptions: { args: ['--disable-partial-raster', '--force-color-profile=srgb'] },
  },
  webServer: {
    command: 'npm run dev:renderer',
    url: `http://127.0.0.1:${String(port)}/`,
    env: { RENDERER_PORT: String(port) },
    reuseExistingServer: !process.env.CI,
  },
});
