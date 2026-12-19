import { expect, test, type Page } from '@playwright/test';

// "설정 열기" where a permission message shows (MVP spec "접근 권한이 없을 때", AIF-45).
// The mock preload is macOS, so the button shows. The call is replaced to count it:
// the browser has no System Settings, and the agent does not open the real one.
// Reference images 37 and 38 show the list area and the include notice.

const SETTINGS_FAILED =
  '설정을 열지 못했어요. 시스템 설정 › 개인정보 보호 및 보안 › 전체 디스크 접근 권한에서 AI Finder를 켜 주세요.';

const row = (page: Page, name: string) => page.getByRole('row').filter({ hasText: name });
const menuItem = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true });
const sidebarPlace = (page: Page, name: string) =>
  page.getByRole('navigation', { name: '사이드바' }).getByRole('button', { name });

async function open(page: Page, query = '') {
  await page.goto(`./${query}`);
  await expect(page.locator('#title')).toHaveText('ai-finder');
}

/**
 * Replaces `system.openAccessSettings` with one that answers `ok` or fails with
 * `internal`, counting the calls in `window.__settings`.
 */
async function settingsAnswer(page: Page, opens: boolean) {
  await page.evaluate((ok) => {
    const state = window as unknown as { __settings: number };
    state.__settings = 0;
    window.aiFinder.system.openAccessSettings = () => {
      state.__settings += 1;
      return Promise.resolve(
        ok
          ? { ok: true, value: null }
          : { ok: false, error: { code: 'internal', message: 'open failed' } },
      );
    };
  }, opens);
}

const settingsCalls = (page: Page) =>
  page.evaluate(() => (window as unknown as { __settings: number }).__settings);

/** Makes a preload call fail with `code`. `group` is the API group: files, assistant. */
async function failCall(page: Page, group: string, call: string, code: string) {
  await page.evaluate(
    ({ group, call, code }) => {
      const api = window.aiFinder as unknown as Record<string, Record<string, unknown>>;
      const calls = api[group];
      if (!calls) throw new Error(`no ${group}`);
      calls[call] = () => Promise.resolve({ ok: false, error: { code, message: code } });
    },
    { group, call, code },
  );
}

/** The notice that the settings did not open: titled 설정 열기, with only 닫기. */
const settingsFailure = (page: Page) =>
  page.getByRole('dialog').filter({ hasText: SETTINGS_FAILED });

test('opens the settings from the list area of a folder it may not read', async ({ page }) => {
  await open(page, '?denied=휴지통');
  await settingsAnswer(page, true);
  await sidebarPlace(page, '휴지통').click();
  await page.getByRole('article').getByRole('button', { name: '설정 열기' }).click();
  await expect.poll(() => settingsCalls(page)).toBe(1);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('shows a notice when the settings cannot be opened from the list area', async ({ page }) => {
  await open(page, '?denied=휴지통');
  await settingsAnswer(page, false);
  await sidebarPlace(page, '휴지통').click();
  await page.getByRole('article').getByRole('button', { name: '설정 열기' }).click();

  const notice = settingsFailure(page);
  await expect(notice.getByRole('heading', { name: '설정 열기' })).toBeVisible();
  await expect(notice.getByRole('button')).toHaveText(['닫기']);
  await notice.getByRole('button', { name: '닫기' }).click();
  await expect(notice).toHaveCount(0);
});

test('closes the include notice, then opens the settings with its blue button', async ({
  page,
}) => {
  await open(page, '?denied=여행');
  await settingsAnswer(page, true);
  await sidebarPlace(page, '홈').click();
  await row(page, '여행').click({ button: 'right', position: { x: 90, y: 12 } });
  await menuItem(page, '검색 대상에 포함').click();
  const notice = page
    .getByRole('dialog')
    .filter({ hasText: '이 항목을 열 수 있는 권한이 없어요.' });
  await expect(notice.getByRole('button')).toHaveText(['닫기', '설정 열기']);

  await notice.getByRole('button', { name: '설정 열기' }).click();
  await expect(notice).toHaveCount(0);
  await expect.poll(() => settingsCalls(page)).toBe(1);
});

test('shows the settings failure after the include notice closed', async ({ page }) => {
  await open(page, '?denied=여행');
  await settingsAnswer(page, false);
  await sidebarPlace(page, '홈').click();
  await row(page, '여행').click({ button: 'right', position: { x: 90, y: 12 } });
  await menuItem(page, '검색 대상에 포함').click();
  await page.getByRole('dialog').getByRole('button', { name: '설정 열기' }).click();

  await expect(settingsFailure(page)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(page.getByRole('dialog').filter({ hasText: '이 항목을 열 수 있는' })).toHaveCount(0);
});

test('keeps the rename dialog and its name under the settings failure', async ({ page }) => {
  await open(page);
  await failCall(page, 'files', 'rename', 'access-denied');
  await settingsAnswer(page, false);
  await row(page, 'AGENTS.md').click({ button: 'right', position: { x: 90, y: 12 } });
  await menuItem(page, '이름 변경').click();
  const field = page.getByRole('textbox', { name: '이름' });
  await field.fill('안내.md');
  await page.getByRole('button', { name: '확인' }).click();
  const rename = page.locator('#dialog');
  await expect(rename.getByRole('alert')).toHaveText(
    '이 위치에서 작업할 수 있는 권한이 없어요.설정 열기',
  );

  await rename.getByRole('button', { name: '설정 열기' }).click();
  await expect(settingsFailure(page)).toBeVisible();
  await settingsFailure(page).getByRole('button', { name: '닫기' }).click();
  await expect(settingsFailure(page)).toHaveCount(0);
  await expect(rename).toBeVisible();
  await expect(field).toHaveValue('안내.md');
});

test('adds 설정 열기 after a refused save in the editor, which stays open', async ({ page }) => {
  await open(page);
  await settingsAnswer(page, true);
  await row(page, 'CLAUDE.md').dblclick();
  const editor = page.locator('#editor');
  await page.getByRole('textbox', { name: '파일 내용' }).fill('바꾼 내용');
  await failCall(page, 'files', 'writeText', 'access-denied');
  await editor.getByRole('button', { name: '저장', exact: true }).click();
  await expect(editor.getByRole('alert')).toHaveText(
    '이 파일을 저장할 수 있는 권한이 없어요.설정 열기',
  );

  await editor.getByRole('alert').getByRole('button', { name: '설정 열기' }).click();
  await expect.poll(() => settingsCalls(page)).toBe(1);
  await expect(editor).toBeVisible();
  await expect(page.getByRole('textbox', { name: '파일 내용' })).toHaveValue('바꾼 내용');
});

test('adds 설정 열기 after a refused question in the panel', async ({ page }) => {
  await open(page);
  await settingsAnswer(page, true);
  await failCall(page, 'assistant', 'ask', 'access-denied');
  await page.getByRole('button', { name: '문서 검색 패널' }).click();
  const query = page.getByRole('textbox', { name: '폴더에 대한 질문' });
  await query.fill('질문');
  await query.press('Enter');

  const progress = page
    .getByRole('status')
    .filter({ hasText: '이 폴더를 열 수 있는 권한이 없어요.' });
  await expect(progress).toHaveText('이 폴더를 열 수 있는 권한이 없어요.설정 열기');
  await progress.getByRole('button', { name: '설정 열기' }).click();
  await expect.poll(() => settingsCalls(page)).toBe(1);
});

test('shows no 설정 열기 for a question that fails for another reason', async ({ page }) => {
  await open(page);
  await failCall(page, 'assistant', 'ask', 'temporarily-unavailable');
  await page.getByRole('button', { name: '문서 검색 패널' }).click();
  const query = page.getByRole('textbox', { name: '폴더에 대한 질문' });
  await query.fill('질문');
  await query.press('Enter');
  await expect(page.getByRole('status')).toHaveText('지금은 이 폴더를 열 수 없어요.');
  await expect(page.getByRole('button', { name: '설정 열기' })).toHaveCount(0);
});

test('adds 설정 열기 after a source card that cannot open its file', async ({ page }) => {
  await open(page);
  await settingsAnswer(page, true);
  await page.getByRole('button', { name: '문서 검색 패널' }).click();
  await page.getByRole('button', { name: 'AGENTS.md의 작업 지침은 뭐야?' }).click();
  await expect(page.getByRole('status').filter({ hasText: '검색 완료' })).toBeVisible();
  await failCall(page, 'files', 'listFolder', 'access-denied');

  const card = page.locator('.source').first();
  await card.getByRole('button', { name: '열기', exact: true }).click();
  await expect(card.getByRole('alert')).toHaveText('이 파일을 열 수 있는 권한이 없어요.설정 열기');
  await card.getByRole('alert').getByRole('button', { name: '설정 열기' }).click();
  await expect.poll(() => settingsCalls(page)).toBe(1);
});
