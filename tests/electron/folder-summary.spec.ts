import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';

// The built app with its home folder moved to a temporary one, which it opens on start. The
// summary bar shows the sentence main makes from the folder (AIF-26). No model is needed.

test('the summary bar shows the sentence made from the open folder', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'aif-summary-e2e-')));
  const home = join(dir, 'home');
  mkdirSync(join(home, '기획'), { recursive: true });
  writeFileSync(join(home, '기획', '계획.pdf'), 'x');
  writeFileSync(join(home, '회의록-1215.md'), 'x');
  const modified = new Date(2026, 11, 15, 12);
  utimesSync(join(home, '회의록-1215.md'), modified, modified);
  const older = new Date(2026, 0, 2, 12);
  utimesSync(join(home, '기획', '계획.pdf'), older, older);

  const app = await electron.launch({
    args: [join(import.meta.dirname, '../../out/main/index.js')],
    env: { ...process.env, AIF_USER_DATA_DIR: join(dir, 'data') },
  });
  try {
    const window = await app.firstWindow();
    await app.evaluate(({ app: electronApp }, path) => {
      electronApp.setPath('home', path);
    }, home);
    await window.reload();

    await expect(window.locator('#summary')).toHaveText(
      '기획 폴더에 PDF, Markdown 파일이 있어요. 가장 최근에 바뀐 파일: 회의록-1215.md (2026년 12월 15일)',
    );
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
