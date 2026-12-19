import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';

// The built app with its home folder moved to a temporary one, which it opens on start. Files
// changed there from outside the app must show in the list within a second
// (AIF-50). No model is needed.

test('the open folder updates by itself when files change outside the app', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'aif-watch-e2e-')));
  const home = join(dir, 'home');
  mkdirSync(home);
  writeFileSync(join(home, '처음.txt'), 'x');

  const app = await electron.launch({
    args: [join(import.meta.dirname, '../../out/main/index.js')],
    env: { ...process.env, AIF_USER_DATA_DIR: join(dir, 'data') },
  });
  try {
    const window = await app.firstWindow();
    // The app starts in the home folder. Point it at the temporary one and start again.
    await app.evaluate(({ app: electronApp }, path) => {
      electronApp.setPath('home', path);
    }, home);
    await window.reload();
    const row = (name: string) => window.getByRole('row').filter({ hasText: name });
    await expect(row('처음.txt')).toBeVisible();
    // Let the watch start before changing anything.
    await window.waitForTimeout(500);

    writeFileSync(join(home, '새 문서.txt'), 'x');
    await expect(row('새 문서.txt')).toBeVisible({ timeout: 1000 });

    renameSync(join(home, '새 문서.txt'), join(home, '바뀐 이름.txt'));
    await expect(row('바뀐 이름.txt')).toBeVisible({ timeout: 1000 });
    await expect(row('새 문서.txt')).toHaveCount(0);

    rmSync(join(home, '바뀐 이름.txt'));
    await expect(row('바뀐 이름.txt')).toHaveCount(0, { timeout: 1000 });

    // A hidden file never shows.
    writeFileSync(join(home, '.DS_Store'), 'x');
    await window.waitForTimeout(1500);
    await expect(row('처음.txt')).toBeVisible();
    await expect(row('.DS_Store')).toHaveCount(0);

    // The folder itself going away clears the old list and says why, still on that folder
    // (MVP spec "열린 폴더를 읽지 못할 때", AIF-61).
    rmSync(home, { recursive: true });
    await expect(window.locator('#empty')).toHaveText(
      '폴더를 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.',
    );
    await expect(row('처음.txt')).toHaveCount(0);
    await expect(window.locator('#summary')).toHaveCount(0);
    await expect(window.locator('#title')).toHaveText('home');
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
