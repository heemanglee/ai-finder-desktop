import { expect, test, type Locator, type Page } from '@playwright/test';

// Region boxes of the prototype at 1280 × 800, measured with the app frame applied
// (docs/prototypes/finder/visual/app-frame.css). The sidebar, toolbar, path bar, and
// panel values are also in docs/prototypes/finder/visual/reference/layout-metrics.json.
const prototype = {
  window: { x: 0, y: 0, width: 1280, height: 800 },
  sidebar: { x: 8, y: 8, width: 200, height: 784 },
  toolbar: { x: 208, y: 0, width: 1072, height: 52 },
  panelToggle: { x: 1231, y: 14, width: 32, height: 24 },
  browserWithoutPanel: { x: 208, y: 53, width: 1072, height: 719 },
  browserWithPanel: { x: 208, y: 53, width: 732, height: 719 },
  panel: { x: 940, y: 53, width: 340, height: 719 },
  pathbar: { x: 208, y: 772, width: 1072, height: 28 },
};

function regions(page: Page) {
  return {
    window: page.getByRole('main', { name: 'AI Finder' }),
    sidebar: page.getByRole('navigation', { name: '사이드바' }),
    toolbar: page.locator('header.toolbar'),
    panelToggle: page.getByRole('button', { name: '문서 검색 패널' }),
    browser: page.getByRole('article'),
    panel: page.getByRole('complementary', { name: '파일 도우미' }),
    pathbar: page.getByRole('navigation', { name: '경로' }),
  };
}

async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error('The element is not visible.');
  return rect;
}

test.beforeEach(async ({ page }) => {
  await page.goto('./');
});

test('regions match the prototype layout with the panel closed', async ({ page }) => {
  const ui = regions(page);

  expect(await box(ui.window)).toEqual(prototype.window);
  expect(await box(ui.sidebar)).toEqual(prototype.sidebar);
  expect(await box(ui.toolbar)).toEqual(prototype.toolbar);
  expect(await box(ui.panelToggle)).toEqual(prototype.panelToggle);
  expect(await box(ui.browser)).toEqual(prototype.browserWithoutPanel);
  expect(await box(ui.pathbar)).toEqual(prototype.pathbar);
  await expect(ui.panel).toBeHidden();
  await expect(ui.panelToggle).toHaveAttribute('aria-expanded', 'false');
});

test('the panel button opens and closes the panel at the prototype position', async ({ page }) => {
  const ui = regions(page);

  await ui.panelToggle.click();
  await expect(ui.panelToggle).toHaveAttribute('aria-expanded', 'true');
  expect(await box(ui.panel)).toEqual(prototype.panel);
  expect(await box(ui.browser)).toEqual(prototype.browserWithPanel);

  await ui.panelToggle.click();
  await expect(ui.panel).toBeHidden();
  expect(await box(ui.browser)).toEqual(prototype.browserWithoutPanel);
});

test('region surfaces use the prototype tokens', async ({ page }) => {
  // Computed values from docs/prototypes/finder/visual/reference/layout-metrics.json.
  const ui = regions(page);

  await expect(ui.window).toHaveCSS('font-size', '13px');
  await expect(ui.window).toHaveCSS('line-height', '17.55px');
  await expect(ui.window).toHaveCSS('color', 'rgb(29, 29, 31)');
  await expect(ui.window).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(ui.sidebar).toHaveCSS('background-color', 'rgb(242, 242, 245)');
  await expect(ui.sidebar).toHaveCSS('padding', '14px 10px');
  await expect(ui.sidebar).toHaveCSS('border-radius', '12px');
  await expect(ui.sidebar).toHaveCSS(
    'box-shadow',
    'rgba(0, 0, 0, 0.08) 0px 0px 0px 0.5px, rgba(0, 0, 0, 0.06) 0px 1px 3px 0px',
  );
  await expect(ui.toolbar).toHaveCSS('padding', '0px 14px 0px 16px');
  await expect(ui.pathbar).toHaveCSS('font-size', '12px');
  await expect(ui.pathbar).toHaveCSS('border-top', '1px solid rgb(229, 229, 234)');
});
