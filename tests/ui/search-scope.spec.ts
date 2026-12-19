import { expect, test, type Page } from '@playwright/test';
import { afterClose, openRenameOnClose } from './open-on-close';

// The search scope screen (AIF-35) with the mock preload: failed calls show a
// notice or a line under the remove dialog, and the popover opens only for a
// job that was made (MVP spec "검색 대상 반영 화면: 호출 실패와 실패한 작업").

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-06T10:00:00+09:00') });
  await page.goto('./');
  await expect(page.locator('#title')).toHaveText('ai-finder');
});

const row = (page: Page, name: string) =>
  page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) });
const menuItem = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true });
const status = (page: Page) => page.getByRole('button', { name: '검색 대상 반영 상태' });
const popover = (page: Page) => page.getByRole('dialog', { name: '검색 대상 반영 진행 상황' });

/**
 * Makes a search scope call fail with `code` until `times` calls have failed,
 * then lets calls through, counting every call in `window.__calls`.
 */
async function failScope(page: Page, call: string, code: string, times = Infinity) {
  await page.evaluate(
    ({ name, error, limit }) => {
      const scope = window.aiFinder.searchScope as unknown as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      const original = scope[name];
      if (!original) throw new Error(`no searchScope.${name}`);
      const state = window as unknown as { __calls: number };
      state.__calls = 0;
      scope[name] = (...args: unknown[]) => {
        state.__calls += 1;
        if (state.__calls <= limit) {
          return Promise.resolve({ ok: false, error: { code: error, message: error } });
        }
        return original.call(scope, ...args);
      };
    },
    { name: call, error: code, limit: times },
  );
}

const callCount = (page: Page) =>
  page.evaluate(() => (window as unknown as { __calls: number }).__calls);

test('shows a notice titled with the menu item when including fails, without the popover', async ({
  page,
}) => {
  await failScope(page, 'include', 'access-denied');
  await page
    .getByRole('navigation', { name: '사이드바' })
    .getByRole('button', { name: '홈' })
    .click();
  await row(page, '여행').click({ button: 'right', position: { x: 90, y: 12 } });
  await menuItem(page, '검색 대상에 포함').click();

  const notice = page
    .getByRole('dialog')
    .filter({ hasText: '이 항목을 열 수 있는 권한이 없어요.' });
  await expect(notice).toBeVisible();
  await expect(notice.getByRole('heading', { name: '검색 대상에 포함' })).toBeVisible();
  await expect(popover(page)).toBeHidden();
  await expect(status(page)).toHaveAttribute('aria-expanded', 'false');
  await notice.getByRole('button', { name: '닫기' }).click();
  await expect(notice).toBeHidden();
});

test('keeps the remove dialog open with the failure under its text, and retries on 확인', async ({
  page,
}) => {
  await failScope(page, 'exclude', 'internal', 1);
  await status(page).click();
  await popover(page).getByRole('button', { name: '‘ai-finder’ 검색 대상에서 제거' }).click();
  const confirm = page.getByRole('dialog').filter({ hasText: '파일 자체는 지우지 않아요.' });
  await confirm.getByRole('button', { name: '확인' }).click();

  await expect(confirm.getByRole('alert')).toHaveText('검색 대상에서 제거하지 못했어요.');
  // The popover stays open under the dialog.
  await expect(popover(page)).toBeVisible();

  await confirm.getByRole('button', { name: '확인' }).click();
  await expect(confirm).toBeHidden();
  expect(await callCount(page)).toBe(2);
  // That was the last included item: the popover closes and the button goes away.
  await expect(popover(page)).toBeHidden();
  await expect(status(page)).toBeHidden();
});

test('closes only the remove dialog opened from the popover on Esc', async ({ page }) => {
  await failScope(page, 'exclude', 'internal', 0);
  await status(page).click();
  await popover(page).getByRole('button', { name: '‘ai-finder’ 검색 대상에서 제거' }).click();
  const confirm = page.getByRole('dialog').filter({ hasText: '파일 자체는 지우지 않아요.' });
  await expect(confirm).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(confirm).toBeHidden();
  await expect(popover(page)).toBeVisible();
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
  await expect(popover(page)).toBeVisible();
  expect(await callCount(page)).toBe(0);
  // The next Esc, with no dialog, closes the popover.
  await page.keyboard.press('Escape');
  await expect(popover(page)).toBeHidden();
});

test('lists ended jobs newest first and scrolls inside the popover when they do not fit', async ({
  page,
}) => {
  for (let index = 0; index < 4; index += 1) {
    await page.getByRole('article').click({ button: 'right', position: { x: 300, y: 420 } });
    await menuItem(page, '검색 대상 새로 고침').click();
    await page.clock.runFor(1000);
  }
  await expect(popover(page).getByText('완료', { exact: true })).toHaveCount(4);
  const overflow = await popover(page).evaluate((node) => ({
    scrolls: node.scrollHeight > node.clientHeight,
    overflowY: getComputedStyle(node).overflowY,
  }));
  expect(overflow).toEqual({ scrolls: true, overflowY: 'auto' });
});

test('drops an included item moved to the trash from the popover, and hides the button with the last one', async ({
  page,
}) => {
  const included = () => popover(page).getByRole('list', { name: '포함한 항목' });
  const reveal = (name: string) =>
    included().getByRole('button', { name: `‘${name}’ 위치로 이동` });
  await page
    .getByRole('navigation', { name: '사이드바' })
    .getByRole('button', { name: '홈' })
    .click();
  await row(page, '여행').click({ button: 'right', position: { x: 90, y: 12 } });
  await menuItem(page, '검색 대상에 포함').click();
  await expect(reveal('여행')).toBeVisible();
  await expect(reveal('ai-finder')).toBeVisible();

  // The right-click menu keeps the popover open, as the prototype does.
  await row(page, '여행').click({ button: 'right', position: { x: 90, y: 12 } });
  await menuItem(page, '휴지통으로 이동').click();
  await expect(reveal('여행')).toBeHidden();
  await expect(reveal('ai-finder')).toBeVisible();

  await row(page, 'ai-finder').click({ button: 'right', position: { x: 90, y: 12 } });
  await menuItem(page, '휴지통으로 이동').click();
  await expect(popover(page)).toBeHidden();
  await expect(status(page)).toBeHidden();
});

test('shows the new path of an included item after 이름 변경', async ({ page }) => {
  await page
    .getByRole('navigation', { name: '사이드바' })
    .getByRole('button', { name: '홈' })
    .click();
  await status(page).click();
  const included = popover(page).getByRole('list', { name: '포함한 항목' });
  await expect(included.getByRole('button', { name: '‘ai-finder’ 위치로 이동' })).toBeVisible();

  await row(page, 'ai-finder').click({ button: 'right', position: { x: 90, y: 12 } });
  await menuItem(page, '이름 변경').click();
  const rename = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: '이름 변경' }) });
  await rename.getByRole('textbox').fill('project');
  await rename.getByRole('button', { name: '확인' }).click();

  await expect(included.getByRole('button', { name: '‘project’ 위치로 이동' })).toBeVisible();
  await expect(included.getByRole('button', { name: '‘ai-finder’ 위치로 이동' })).toBeHidden();
});

test.describe('the large folder confirmation', () => {
  /**
   * Includes 자료 보관함, which the mock asks to confirm after 400ms, counts
   * searchScope.cancelJob calls, and returns the confirmation.
   */
  async function confirmation(page: Page) {
    await page
      .getByRole('navigation', { name: '사이드바' })
      .getByRole('button', { name: '홈' })
      .click();
    await failScope(page, 'cancelJob', 'internal', 0);
    await row(page, '자료 보관함').click({ button: 'right', position: { x: 90, y: 12 } });
    await menuItem(page, '검색 대상에 포함').click();
    await page.clock.runFor(400);
    const confirm = page.getByRole('dialog').filter({
      has: page.getByRole('heading', { name: '문서 2,400개를 검색 대상에 포함할까요?' }),
    });
    await expect(confirm).toBeVisible();
    return confirm;
  }

  for (const how of ['escape', 'cancel'] as const) {
    test(`cancels the job once on ${how === 'escape' ? 'Esc' : '취소'}, keeping the popover open`, async ({
      page,
    }) => {
      const confirm = await confirmation(page);
      await expect(popover(page)).toBeVisible();
      if (how === 'escape') await page.keyboard.press('Escape');
      else await confirm.getByRole('button', { name: '취소' }).click();

      await expect(confirm).toBeHidden();
      // Esc closes only the dialog over the popover (MVP spec "Esc").
      await expect(popover(page)).toBeVisible();
      await expect(popover(page).getByText('취소됨', { exact: true })).toBeVisible();
      // Once the close event has come too.
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
      expect(await callCount(page)).toBe(1);
      await expect(popover(page)).toBeVisible();
    });

    test(`cancels the job once on ${how === 'escape' ? 'Esc' : '취소'} even when another dialog opens right after`, async ({
      page,
    }) => {
      const confirm = await confirmation(page);
      await openRenameOnClose(page, '여행', '__calls');
      if (how === 'escape') await page.keyboard.press('Escape');
      else await confirm.getByRole('button', { name: '취소' }).click();

      expect(await afterClose(page)).toEqual({ opened: true, shown: '이름 변경', count: 1 });
    });
  }
});
