import { expect, test, type Page } from '@playwright/test';

// The model install notice and the include notice without the model (MVP spec "모델
// 설치, 접근 권한, 일시적 실패 안내", AIF-45). The mock preload reads `models=missing`
// and `download=fail` as the prototype does. Reference images 33~36 are compared by
// npm run visual. These tests cover what the images do not show.

const INSTALL_FAILED = '내려받기를 시작하지 못했어요. 다시 시도해 주세요.';

const ui = (page: Page) => ({
  toggle: page.getByRole('button', { name: '문서 검색 패널' }),
  panel: page.getByRole('complementary', { name: '파일 도우미' }),
  query: page.getByRole('textbox', { name: '폴더에 대한 질문' }),
  send: page.getByRole('button', { name: '전송' }),
  notice: page.locator('#index-notice'),
  row: (name: string) => page.getByRole('row').filter({ hasText: name }),
  menuItem: (name: string) => page.getByRole('menuitem', { name, exact: true }),
});

async function open(page: Page, query: string) {
  await page.clock.install({ time: new Date('2026-12-06T10:00:00+09:00') });
  await page.goto(`./${query}`);
  await expect(ui(page).row('AGENTS.md')).toBeVisible();
}

/** Makes `models.install()` fail with `internal` until `restoreInstall`, counting the calls. */
async function failInstall(page: Page) {
  await page.evaluate(() => {
    const models = window.aiFinder.models;
    const state = window as unknown as { __install: () => Promise<unknown>; __calls: number };
    // The mock's install is an arrow function, so keeping it apart from its object is safe.
    const install = models.install.bind(models);
    state.__install = install;
    state.__calls = 0;
    models.install = () => {
      state.__calls += 1;
      return Promise.resolve({ ok: false, error: { code: 'internal', message: 'no folder' } });
    };
  });
}

async function restoreInstall(page: Page) {
  await page.evaluate(() => {
    const state = window as unknown as {
      __install: typeof window.aiFinder.models.install;
    };
    window.aiFinder.models.install = state.__install;
  });
}

const installCalls = (page: Page) =>
  page.evaluate(() => (window as unknown as { __calls: number }).__calls);

test('blocks the question box, the suggestions, the drop hint, and dropping before the models', async ({
  page,
}) => {
  await open(page, '?models=missing');
  await ui(page).toggle.click();
  const { panel, query, send } = ui(page);

  await expect(query).toBeDisabled();
  await expect(query).toHaveAttribute('placeholder', '모델을 내려받은 뒤에 물어볼 수 있어요');
  await expect(send).toBeDisabled();
  await expect(panel.locator('#suggestions button')).toHaveCount(0);
  await expect(panel.locator('.drop-hint')).toBeHidden();
  // The greeting stays.
  await expect(panel.getByRole('heading', { name: '반가워요!' })).toBeVisible();

  // While a row is held over the panel, the panel does not offer to take it.
  await ui(page).row('README.md').hover();
  await page.mouse.down();
  const box = await panel.boundingBox();
  if (!box) throw new Error('no panel box');
  // The first move starts the drag, the second one goes over the panel.
  await page.mouse.move(box.x + 20, box.y + 20, { steps: 5 });
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 });
  await expect(panel).not.toHaveClass(/drop-ready/);
  await page.mouse.up();

  // A row dragged onto the panel is not attached.
  await ui(page).row('README.md').dragTo(panel);
  await expect(panel).not.toHaveClass(/drop-ready/);
  await expect(page.locator('#attachments .attachment')).toHaveCount(0);
});

test('shows the install notice before the include notice of a folder outside the scope', async ({
  page,
}) => {
  await open(page, '?models=missing');
  await ui(page).toggle.click();
  // ai-finder is not included on a first run, but the install notice takes the place.
  await expect(ui(page).notice).toContainText('검색 모델을 내려받으면 질문할 수 있어요');
  await expect(ui(page).notice).not.toContainText('아직 검색 대상이 아니에요');
});

test('brings the question box back once both models are ready', async ({ page }) => {
  await open(page, '?models=missing');
  await ui(page).toggle.click();
  await ui(page).panel.getByRole('button', { name: '모델 내려받기' }).click();
  await page.clock.runFor(10_000);

  const { query, panel } = ui(page);
  await expect(query).toBeEnabled();
  await expect(query).toHaveAttribute('placeholder', '무엇이든 물어보세요…');
  await expect(panel.locator('.drop-hint')).toBeVisible();
  // No message tells that it finished: the notice of the folder outside the scope shows instead.
  await expect(ui(page).notice).toContainText('이 폴더는 아직 검색 대상이 아니에요');
  await expect(panel.getByRole('alert')).toHaveCount(0);
});

test('keeps the download going while the panel is closed', async ({ page }) => {
  await open(page, '?models=missing');
  await ui(page).toggle.click();
  await ui(page).panel.getByRole('button', { name: '모델 내려받기' }).click();
  await ui(page).toggle.click();
  await page.clock.runFor(2000);
  await ui(page).toggle.click();
  await expect(
    page.getByRole('progressbar', { name: '검색 모델 내려받기 진행률' }),
  ).toHaveAttribute('aria-valuenow', '20');
});

test('adds one failure line when install fails, and drops it once install succeeds', async ({
  page,
}) => {
  await open(page, '?models=missing');
  await ui(page).toggle.click();
  await failInstall(page);
  const button = ui(page).notice.getByRole('button', { name: '모델 내려받기' });

  await button.click();
  const line = ui(page).notice.getByRole('alert');
  await expect(line).toHaveText(INSTALL_FAILED);
  // The button stays, and failing again keeps one line.
  await button.click();
  await expect.poll(() => installCalls(page)).toBe(2);
  await expect(line).toHaveCount(1);

  await restoreInstall(page);
  await button.click();
  await expect(line).toHaveCount(0);
  await expect(ui(page).notice).toContainText('검색 모델을 내려받는 중');
});

test('adds the failure line under a stopped download, and drops it when 다시 시도 works', async ({
  page,
}) => {
  await open(page, '?models=missing&download=fail');
  await ui(page).toggle.click();
  await ui(page).notice.getByRole('button', { name: '모델 내려받기' }).click();
  await page.clock.runFor(5000);
  await expect(ui(page).notice.getByRole('alert')).toHaveText('내려받기가 멈췄어요 · 40%');

  await failInstall(page);
  await ui(page).notice.getByRole('button', { name: '다시 시도' }).click();
  await expect(ui(page).notice.getByRole('alert')).toHaveText([
    '내려받기가 멈췄어요 · 40%',
    INSTALL_FAILED,
  ]);

  // Another try that works moves the notice on to downloading, without the line.
  await restoreInstall(page);
  await ui(page).notice.getByRole('button', { name: '다시 시도' }).click();
  await page.clock.runFor(100);
  await expect(ui(page).notice).toContainText('검색 모델을 내려받는 중 · 41%');
  await expect(ui(page).notice.getByRole('alert')).toHaveCount(0);
});

test('puts the failure of 모델 내려받기 in the include notice into the panel notice', async ({
  page,
}) => {
  await open(page, '?models=missing');
  await failInstall(page);
  await ui(page).row('README.md').click({ button: 'right' });
  await ui(page).menuItem('검색 대상에 포함').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '모델 내려받기' }).click();

  await expect(dialog).toBeHidden();
  await expect(ui(page).panel).toBeVisible();
  await expect(ui(page).notice.getByRole('alert')).toHaveText(INSTALL_FAILED);
  await expect(ui(page).notice.getByRole('button', { name: '모델 내려받기' })).toBeVisible();
});

test('says 새로 고칠 수 있어요 for 검색 대상 새로 고침 without the model, and 닫기 does nothing more', async ({
  page,
}) => {
  await open(page, '?models=missing');
  await page.locator('#browser').click({ button: 'right', position: { x: 400, y: 500 } });
  await ui(page).menuItem('검색 대상 새로 고침').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: '검색 대상 새로 고침' })).toBeVisible();
  await expect(dialog.locator('p')).toHaveText([
    '검색 모델을 내려받은 뒤에 검색 대상을 새로 고칠 수 있어요.',
    '모델 2개(약 3.7GB)를 이 컴퓨터에 한 번 내려받아요.',
  ]);
  await expect(dialog.getByRole('button')).toHaveText(['닫기', '모델 내려받기']);

  await dialog.getByRole('button', { name: '닫기' }).click();
  await expect(dialog).toBeHidden();
  await expect(ui(page).panel).toBeHidden();
  await expect(page.getByRole('dialog', { name: '검색 대상 반영 진행 상황' })).toBeHidden();
});
