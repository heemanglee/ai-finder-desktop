import { expect, test, type Page } from '@playwright/test';

// The toolbar, sidebar, and path bar with the mock preload, which starts in ai-finder
// as the prototype does. The mock reports macOS, so the shortcuts use ⌘ (Meta).

test.beforeEach(async ({ page }) => {
  await page.goto('./');
  await expect(page.locator('#title')).toHaveText('ai-finder');
});

const toolbar = (page: Page) => ({
  back: page.getByRole('button', { name: '뒤로' }),
  forward: page.getByRole('button', { name: '앞으로' }),
  title: page.locator('#title'),
});
const sidebarPlace = (page: Page, name: string) =>
  page.getByRole('navigation', { name: '사이드바' }).getByRole('button', { name });
const pathSteps = (page: Page) =>
  page.getByRole('navigation', { name: '경로' }).getByRole('button');

test('starts with back and forward disabled and the list view chosen', async ({ page }) => {
  const { back, forward } = toolbar(page);
  await expect(back).toBeDisabled();
  await expect(forward).toBeDisabled();
  await expect(back).toHaveAttribute('title', '뒤로 (⌘[)');
  await expect(forward).toHaveAttribute('title', '앞으로 (⌘])');

  const views = page.getByRole('radiogroup', { name: '보기 방식' }).getByRole('radio');
  const names = await views.evaluateAll((radios) =>
    radios.map((radio) => radio.getAttribute('aria-label')),
  );
  expect(names).toEqual(['아이콘 보기', '목록 보기', '계층 보기', '갤러리 보기']);
  await expect(page.getByRole('radio', { name: '목록 보기' })).toBeChecked();
  await expect(page.getByRole('radio', { name: '아이콘 보기' })).not.toBeChecked();
});

test('back and forward walk through the folders opened from the sidebar and the path bar', async ({
  page,
}) => {
  const { back, forward, title } = toolbar(page);

  await sidebarPlace(page, '홈').click();
  await expect(title).toHaveText('홈');
  await expect(sidebarPlace(page, '홈')).toHaveAttribute('aria-current', 'location');
  await expect(back).toBeEnabled();
  await expect(forward).toBeDisabled();

  await sidebarPlace(page, 'docs').click();
  await expect(pathSteps(page)).toHaveText(['홈', 'ai-finder', 'docs']);
  await pathSteps(page).filter({ hasText: 'ai-finder' }).click();
  await expect(title).toHaveText('ai-finder');

  await back.click();
  await expect(title).toHaveText('docs');
  await back.click();
  await expect(title).toHaveText('홈');
  await expect(forward).toBeEnabled();
  await back.click();
  await expect(title).toHaveText('ai-finder');
  await expect(back).toBeDisabled();

  await forward.click();
  await expect(title).toHaveText('홈');
  await expect(sidebarPlace(page, '홈')).toHaveAttribute('aria-current', 'location');

  // Opening another folder drops the folders ahead.
  await sidebarPlace(page, 'desktop').click();
  await expect(forward).toBeDisabled();
});

test('⌘[ ⌘] go back and forward and ⌘↑ opens the folder above', async ({ page }) => {
  const { title } = toolbar(page);

  await page.keyboard.press('Meta+ArrowUp');
  await expect(title).toHaveText('홈');
  await page.keyboard.press('Meta+BracketLeft');
  await expect(title).toHaveText('ai-finder');
  await page.keyboard.press('Meta+BracketRight');
  await expect(title).toHaveText('홈');
  // 홈 is the top of the mock tree.
  await page.keyboard.press('Meta+ArrowUp');
  await expect(title).toHaveText('홈');
  await expect(toolbar(page).forward).toBeDisabled();
});

test('the view mode buttons choose one view at a time', async ({ page }) => {
  await page.getByRole('radio', { name: '계층 보기' }).click();

  await expect(page.getByRole('radio', { name: '계층 보기' })).toBeChecked();
  await expect(page.getByRole('radio', { name: '목록 보기' })).not.toBeChecked();
});

test('drags the window by the empty toolbar and the space above the sidebar places', async ({
  page,
}) => {
  const region = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((element) => getComputedStyle(element).getPropertyValue('app-region'));

  expect(await region('header.toolbar')).toBe('drag');
  expect(await region('.traffic')).toBe('drag');
  expect(await region('#back')).toBe('no-drag');
  expect(await region('#toggle')).toBe('no-drag');
  expect(await region('.place')).toBe('no-drag');
});

test('a narrow window cuts the folder name but not the toolbar buttons', async ({ page }) => {
  await page.getByRole('button', { name: 'docs', exact: true }).first().click();
  await expect(toolbar(page).title).toHaveText('docs');
  await page.setViewportSize({ width: 520, height: 600 });

  // The buttons keep their size.
  for (const button of [toolbar(page).back, page.getByRole('button', { name: '문서 검색 패널' })]) {
    expect((await button.boundingBox())?.width).toBe(32);
  }
  await expect(toolbar(page).title).toHaveCSS('text-overflow', 'ellipsis');
  expect(await toolbar(page).title.evaluate((title) => title.scrollWidth > title.clientWidth)).toBe(
    true,
  );
});

test('a step cut short shows its full name on hover, and the current folder is not cut', async ({
  page,
}) => {
  await page.setViewportSize({ width: 300, height: 600 });
  const steps = pathSteps(page);
  const cut = (index: number) =>
    steps
      .nth(index)
      .locator(':scope > span:last-child')
      .evaluate((label) => label.scrollWidth > label.clientWidth);

  expect(await cut(0)).toBe(true);
  expect(await cut(1)).toBe(false);
  await steps.first().hover();
  await expect(steps.first()).toHaveAttribute('title', '홈');
  await steps.nth(1).hover();
  await expect(steps.nth(1)).not.toHaveAttribute('title');
});

test('leaves room for the Windows window buttons at the right end of the toolbar', async ({
  page,
}) => {
  // The mock reports macOS. The attribute is what the Windows preload sets.
  await page.getByRole('main', { name: 'AI Finder' }).evaluate((element) => {
    element.setAttribute('data-platform', 'win32');
  });

  // Outside Electron there are no titlebar-area variables, so the 138px stand-in applies.
  await expect(page.locator('header.toolbar')).toHaveCSS('padding-right', '152px');
  const toggle = await page.getByRole('button', { name: '문서 검색 패널' }).boundingBox();
  expect((toggle?.x ?? 0) + (toggle?.width ?? 0)).toBeLessThanOrEqual(1280 - 138);
});
