import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type ElectronApplication,
  type Page,
  _electron as electron,
  expect,
  test,
} from '@playwright/test';

// The editor and quick look in the built app, on files in a temporary home folder
// (AIF-23). Esc after Esc must keep asking before closing an editor with changes.
// A key press is not a user activation, so Chromium stops letting a page cancel a
// dialog's cancel event after an Esc or two in a row. The confirmation, opened
// without an activation, then closes together with the editor under it. Both
// dialogs therefore take Esc in their keydown. No model is needed.

let app: ElectronApplication;
let window: Page;
let dir: string;
let home: string;

test.beforeAll(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'aif-editor-e2e-')));
  home = join(dir, 'home');
  mkdirSync(home);
  writeFileSync(join(home, '메모.md'), '첫 줄\n');
  // Not UTF-8, UTF-16, or EUC-KR: readText gives not-text.
  writeFileSync(join(home, '깨진.txt'), Uint8Array.from([0x41, 0xc3, 0x28, 0xff]));
  app = await electron.launch({
    args: [join(import.meta.dirname, '../../out/main/index.js')],
    env: { ...process.env, AIF_USER_DATA_DIR: join(dir, 'data') },
  });
  window = await app.firstWindow();
  // The app starts in the home folder. Point it at the temporary one and start again.
  await app.evaluate(({ app: electronApp }, path) => {
    electronApp.setPath('home', path);
  }, home);
  await window.reload();
});

test.afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

const row = (name: string) => window.getByRole('row').filter({ hasText: name });
const editor = () => window.getByRole('dialog', { name: '메모.md' });
const content = () => window.getByRole('textbox', { name: '파일 내용' });
const confirm = () =>
  window.getByRole('alertdialog', { name: '‘메모.md’의 변경 내용을 저장할까요?' });

test('Esc after Esc keeps asking, then 저장 writes the file and closes the editor', async () => {
  await row('메모.md').dblclick();
  await expect(content()).toHaveValue('첫 줄\n');
  // End goes to the end of the first line, before the file's last line break.
  await content().press('End');
  await window.keyboard.type('고침');
  await expect(window.getByText('— 편집됨')).toBeVisible();

  for (let round = 0; round < 5; round += 1) {
    await window.keyboard.press('Escape');
    await expect(confirm()).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(confirm()).toBeHidden();
    await expect(editor()).toBeVisible();
  }
  // The text takes typing again where the cursor was.
  await window.keyboard.type('!');
  await expect(content()).toHaveValue('첫 줄고침!\n');

  await window.keyboard.press('Escape');
  await confirm().getByRole('button', { name: '저장', exact: true }).click();
  await expect(editor()).toBeHidden();
  expect(readFileSync(join(home, '메모.md'), 'utf8')).toBe('첫 줄고침!\n');
  await expect(row('메모.md')).toBeFocused();
});

/**
 * Presses Esc `count` times with nothing else sent to the page in between. A
 * Playwright check between presses runs as a user gesture and hid a failure
 * where the sixth Esc closed the editor without asking (AIF-23).
 */
async function pressEscapes(count: number, delay: number) {
  for (let press = 0; press < count; press += 1) {
    await window.keyboard.press('Escape');
    if (delay > 0) await window.waitForTimeout(delay);
  }
}

/** Opens 메모.md and changes one character. */
async function openWithEdit() {
  await row('메모.md').dblclick();
  await expect(content()).toBeVisible();
  await content().press('End');
  await window.keyboard.type('x');
  await expect(window.getByText('— 편집됨')).toBeVisible();
}

/** Throws the edits away and checks the editor can open again. */
async function discardAndReopen() {
  if (await confirm().isHidden()) await window.keyboard.press('Escape');
  await confirm().getByRole('button', { name: '저장 안 함' }).click();
  await expect(window.locator('#editor')).toHaveCount(0);
  await row('메모.md').dblclick();
  await expect(content()).toBeVisible();
  await window.keyboard.press('Escape');
  await expect(window.locator('#editor')).toHaveCount(0);
}

for (const delay of [0, 120]) {
  test(`Esc pressed 12 times in a row (${String(delay)} ms apart) never closes an editor with changes`, async () => {
    const before = readFileSync(join(home, '메모.md'), 'utf8');
    await openWithEdit();
    await pressEscapes(12, delay);
    await expect(editor()).toBeVisible();
    await expect(window.getByText('— 편집됨')).toBeVisible();
    if (delay > 0) {
      // With time for each press to be drawn, the presses alternate: open, close.
      await expect(confirm()).toBeHidden();
      await expect(content()).toBeFocused();
    }
    expect(readFileSync(join(home, '메모.md'), 'utf8')).toBe(before);
    await discardAndReopen();
  });

  test(`Esc pressed again and again in the confirmation (${String(delay)} ms apart) only closes the confirmation`, async () => {
    const before = readFileSync(join(home, '메모.md'), 'utf8');
    await openWithEdit();
    await window.keyboard.press('Escape');
    await expect(confirm()).toBeVisible();
    await pressEscapes(13, delay);
    await expect(editor()).toBeVisible();
    if (delay > 0) {
      // 13 presses from an open confirmation end with it closed.
      await expect(confirm()).toBeHidden();
      await window.keyboard.type('!');
      await expect(content()).toHaveValue(`${before.replace(/\n$/, '')}x!\n`);
    }
    expect(readFileSync(join(home, '메모.md'), 'utf8')).toBe(before);
    await discardAndReopen();
  });
}

test('saving again after a save uses the new modification time', async () => {
  await row('메모.md').dblclick();
  await content().fill('두 번째');
  await window.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
  await expect(editor()).toBeHidden();
  expect(readFileSync(join(home, '메모.md'), 'utf8')).toBe('두 번째');
});

test('a file changed on disk is not overwritten and the editor stays open', async () => {
  await row('메모.md').dblclick();
  await content().fill('편집 창 내용');
  writeFileSync(join(home, '메모.md'), '밖에서 바꾼 내용');
  await window.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
  await expect(editor().getByRole('alert')).toBeVisible();
  await expect(editor()).toBeVisible();
  expect(readFileSync(join(home, '메모.md'), 'utf8')).toBe('밖에서 바꾼 내용');
  await window.keyboard.press('Escape');
  await confirm().getByRole('button', { name: '저장 안 함' }).click();
  await expect(editor()).toBeHidden();
});

test('a text file that is not text opens in quick look with its details', async () => {
  await row('깨진.txt').dblclick();
  const quickLook = window.getByRole('dialog', { name: '깨진.txt' });
  await expect(quickLook.locator('.doc-empty')).toBeVisible();
  await expect(window.locator('#editor')).toHaveCount(0);
  await window.keyboard.press('Escape');
  await expect(quickLook).toBeHidden();
});
