import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';

// playwright.electron.config.ts sets AIF_TEST_HIDE_WINDOW=1, so the app under test never
// shows its window, has no Dock icon on macOS, and still renders and takes input. No model
// is needed.

test('the app stays hidden and out of the Dock while tests drive its window', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'aif-hidden-e2e-')));
  const home = join(dir, 'home');
  mkdirSync(home);
  writeFileSync(join(home, '메모.txt'), 'x');
  const app = await electron.launch({
    args: [join(import.meta.dirname, '../../out/main/index.js')],
    env: { ...process.env, AIF_USER_DATA_DIR: join(dir, 'data'), AIF_TEST_HIDE_WINDOW: '1' },
  });
  try {
    const window = await app.firstWindow();
    await app.evaluate(({ app: electronApp }, path) => {
      electronApp.setPath('home', path);
    }, home);
    await window.reload();
    const row = window.getByRole('row').filter({ hasText: '메모.txt' });
    await expect(row).toBeVisible();

    // Clicks and screenshots work in the hidden window.
    await row.click();
    await expect(row).toHaveClass(/chosen/);
    expect((await window.screenshot()).length).toBeGreaterThan(0);

    const state = await app.evaluate(({ app: electronApp, BrowserWindow }) => {
      const windows = BrowserWindow.getAllWindows();
      return {
        count: windows.length,
        visible: windows.some((w) => w.isVisible()),
        focused: windows.some((w) => w.isFocused()),
        dockVisible: electronApp.dock?.isVisible() ?? false,
      };
    });
    expect(state).toEqual({ count: 1, visible: false, focused: false, dockVisible: false });
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
