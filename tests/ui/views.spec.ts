import { expect, test, type Page } from '@playwright/test';

// The four view modes, sorting, selection, and opening items (AIF-18), with the mock
// preload, which starts in ai-finder as the prototype does and reports macOS (⌘ = Meta).

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-06T10:00:00+09:00') });
  await page.goto('./');
  await expect(page.locator('#title')).toHaveText('ai-finder');
});

const view = (page: Page) => page.locator('#view');
const row = (page: Page, name: string) =>
  page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) });
const rowNames = (page: Page) => view(page).locator('tbody .label');
const chosen = (page: Page) => view(page).locator('.chosen');
const viewMode = (page: Page, name: string) => page.getByRole('radio', { name });

test.describe('list view', () => {
  test('sorts by a column header, reverses on a second click, and mixes folders and files', async ({
    page,
  }) => {
    const header = (name: string) => page.getByRole('columnheader').filter({ hasText: name });
    await expect(header('이름')).toHaveAttribute('aria-sort', 'ascending');

    await header('이름').getByRole('button').click();
    await expect(header('이름')).toHaveAttribute('aria-sort', 'descending');
    await expect(header('이름')).toHaveText('이름⌄');
    await expect(rowNames(page)).toHaveText([
      'README.md',
      'docs',
      'desktop',
      'CLAUDE.md',
      'AGENTS.md',
    ]);

    await header('크기').getByRole('button').click();
    await expect(header('크기')).toHaveAttribute('aria-sort', 'ascending');
    await expect(header('이름')).toHaveAttribute('aria-sort', 'none');
    await expect(header('크기')).toHaveText('크기⌃');
    await expect(rowNames(page)).toHaveText([
      'desktop',
      'docs',
      'AGENTS.md',
      'CLAUDE.md',
      'README.md',
    ]);
    await header('크기').getByRole('button').click();
    await expect(rowNames(page).first()).toHaveText('README.md');
  });

  test('selects a row on click, more with ⌘-click and Shift-click, and none on empty space', async ({
    page,
  }) => {
    await row(page, 'AGENTS.md').click();
    await expect(chosen(page)).toHaveText([/^AGENTS\.md/]);

    await row(page, 'README.md').click({ modifiers: ['Meta'] });
    await expect(chosen(page)).toHaveText([/^AGENTS\.md/, /^README\.md/]);
    await row(page, 'AGENTS.md').click({ modifiers: ['Meta'] });
    await expect(chosen(page)).toHaveText([/^README\.md/]);

    await row(page, 'docs').click();
    await row(page, 'CLAUDE.md').click({ modifiers: ['Shift'] });
    await expect(chosen(page)).toHaveText([/^docs/, /^AGENTS\.md/, /^CLAUDE\.md/]);

    await view(page).click({ position: { x: 300, y: 300 } });
    await expect(chosen(page)).toHaveCount(0);
  });

  test('moves the selection with ↑ and ↓, extends it with Shift, and opens with Enter', async ({
    page,
  }) => {
    await row(page, 'AGENTS.md').click();
    await page.keyboard.press('ArrowDown');
    await expect(chosen(page)).toHaveText([/^CLAUDE\.md/]);
    await expect(row(page, 'CLAUDE.md')).toBeFocused();
    await page.keyboard.press('Shift+ArrowDown');
    await expect(chosen(page)).toHaveText([/^CLAUDE\.md/, /^README\.md/]);
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await expect(chosen(page)).toHaveText([/^docs/]);

    await page.keyboard.press('Enter');
    await expect(page.locator('#title')).toHaveText('docs');
    await expect(page.getByRole('button', { name: '뒤로' })).toBeEnabled();
  });

  test('expands folders in place with the triangle and with → and ←', async ({ page }) => {
    await page.getByRole('button', { name: 'docs 펼치기' }).click();
    await expect(row(page, 'docs')).toHaveAttribute('aria-expanded', 'true');
    await expect(row(page, 'superpowers')).toHaveAttribute('aria-level', '2');
    await expect(page.getByRole('button', { name: 'docs 접기' })).toBeVisible();
    // The triangle does not select the row.
    await expect(chosen(page)).toHaveCount(0);

    await page.getByRole('button', { name: 'superpowers 펼치기' }).click();
    await expect(row(page, 'specs')).toHaveAttribute('aria-level', '3');

    await row(page, 'docs').click();
    await page.keyboard.press('ArrowLeft');
    await expect(row(page, 'docs')).toHaveAttribute('aria-expanded', 'false');
    await expect(row(page, 'superpowers')).toHaveCount(0);
    await page.keyboard.press('ArrowRight');
    await expect(row(page, 'superpowers')).toHaveAttribute('aria-level', '2');
    await page.keyboard.press('ArrowDown');
    await expect(chosen(page)).toHaveText([/^prototypes/]);
  });

  test('opens a folder on double-click', async ({ page }) => {
    await row(page, 'desktop').dblclick();
    await expect(page.locator('#title')).toHaveText('desktop');
    await row(page, 'tests').dblclick();
    await expect(page.locator('#empty')).toHaveText('빈 폴더입니다.');
    await expect(page.getByRole('navigation', { name: '경로' }).getByRole('button')).toHaveCount(4);
  });
});

test('switches the view mode with ⌘1~⌘4', async ({ page }) => {
  for (const [key, name] of [
    ['1', '아이콘 보기'],
    ['3', '계층 보기'],
    ['4', '갤러리 보기'],
    ['2', '목록 보기'],
  ] as const) {
    await page.keyboard.press(`Meta+${key}`);
    await expect(viewMode(page, name)).toBeChecked();
  }
  await expect(page.getByRole('table')).toBeVisible();
});

test('icon view: selects a tile, moves with the arrow keys, and opens a folder on double-click', async ({
  page,
}) => {
  await viewMode(page, '아이콘 보기').click();
  const tile = (name: string) => page.getByRole('listitem', { name, exact: true });
  await expect(page.getByRole('list', { name: '항목' }).getByRole('listitem')).toHaveCount(5);

  await tile('AGENTS.md').click();
  await expect(tile('AGENTS.md')).toHaveClass(/chosen/);
  await page.keyboard.press('ArrowRight');
  await expect(tile('CLAUDE.md')).toHaveClass(/chosen/);
  await expect(tile('AGENTS.md')).not.toHaveClass(/chosen/);

  await tile('docs').dblclick();
  await expect(page.locator('#title')).toHaveText('docs');
});

test('column view: starts at 홈, adds a column per folder, previews a file, and goes up with ←', async ({
  page,
}) => {
  await viewMode(page, '계층 보기').click();
  const columns = view(page).locator('ul.column');
  const item = (name: string) =>
    view(page)
      .locator('.column-item')
      .filter({ hasText: new RegExp(`^${name}`) });
  await expect(columns).toHaveCount(2);
  await expect(columns.first()).toHaveAttribute('aria-label', '홈');
  await expect(item('ai-finder')).toHaveClass(/trail/);

  await item('docs').click();
  await expect(columns).toHaveCount(3);
  await expect(page.locator('#title')).toHaveText('docs');
  await item('superpowers').click();
  await item('specs').click();
  await item('2026-12-06-ai-finder-mvp-design.md').click();
  await expect(columns).toHaveCount(5);
  const preview = view(page).locator('.preview-column');
  await expect(preview.locator('.preview-name')).toHaveText('2026-12-06-ai-finder-mvp-design.md');
  await expect(preview).toContainText('홈 › ai-finder › docs › superpowers › specs');
  await expect(preview.locator('.preview-body')).toContainText('파일명이나 저장 위치를 잊어도');

  // A file in a column above opens that folder and selects the file.
  await item('README.md').click();
  await expect(page.locator('#title')).toHaveText('ai-finder');
  await expect(item('README.md')).toHaveClass(/chosen/);
  await expect(preview.locator('.preview-name')).toHaveText('README.md');

  await item('docs').click();
  await item('superpowers').click();
  await item('specs').focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#title')).toHaveText('docs');
  await expect(item('superpowers')).toHaveClass(/chosen/);
});

test('gallery view: shows the first item, then the selected one, with the strip moving by ← and →', async ({
  page,
}) => {
  await viewMode(page, '갤러리 보기').click();
  const stage = view(page).locator('.stage');
  const stripItem = (name: string) => page.getByRole('listitem', { name, exact: true });
  await expect(stage.locator('.preview-name')).toHaveText('desktop');
  await expect(stripItem('desktop')).toHaveClass(/chosen/);

  await stripItem('README.md').click();
  await expect(stage.locator('.preview-name')).toHaveText('README.md');
  await expect(stage.locator('.preview-kind')).toHaveText('Markdown 문서 · 2KB');
  await expect(stage.locator('.preview-body')).toContainText('AI Finder is a local file browser');
  await expect(stripItem('desktop')).not.toHaveClass(/chosen/);

  await page.keyboard.press('ArrowLeft');
  await expect(stage.locator('.preview-name')).toHaveText('CLAUDE.md');
  await stripItem('desktop').dblclick();
  await expect(page.locator('#title')).toHaveText('desktop');
});

test('gallery view: keeps a selected item on the stage when ⌘-click deselects another', async ({
  page,
}) => {
  await viewMode(page, '갤러리 보기').click();
  const stage = view(page).locator('.stage');
  const stripItem = (name: string) => page.getByRole('listitem', { name, exact: true });

  await stripItem('README.md').click();
  await stripItem('AGENTS.md').click({ modifiers: ['Meta'] });
  await expect(stage.locator('.preview-name')).toHaveText('AGENTS.md');
  await expect(chosen(page)).toHaveText([/AGENTS\.md$/, /README\.md$/]);

  await stripItem('AGENTS.md').click({ modifiers: ['Meta'] });
  await expect(stage.locator('.preview-name')).toHaveText('README.md');
  await expect(chosen(page)).toHaveText([/README\.md$/]);

  // Deselecting the last item shows the first one again, as when nothing was selected.
  await stripItem('README.md').click({ modifiers: ['Meta'] });
  await expect(stage.locator('.preview-name')).toHaveText('desktop');
  await expect(chosen(page)).toHaveText([/desktop$/]);
});

test('column view: → into a folder focuses its first item, so ↓ and ↑ go on working', async ({
  page,
}) => {
  await viewMode(page, '계층 보기').click();
  const item = (name: string) =>
    view(page)
      .locator('.column-item')
      .filter({ hasText: new RegExp(`^${name}`) });

  await item('AGENTS.md').click();
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#title')).toHaveText('홈');
  await expect(item('ai-finder')).toBeFocused();

  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#title')).toHaveText('ai-finder');
  await expect(item('desktop')).toBeFocused();
  // Opening a folder clears the selection, so the first ↓ selects the first item.
  await expect(chosen(page)).toHaveCount(0);
  await page.keyboard.press('ArrowDown');
  await expect(item('desktop')).toHaveClass(/chosen/);
  await page.keyboard.press('ArrowDown');
  await expect(item('docs')).toHaveClass(/chosen/);
  await expect(item('docs')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(item('desktop')).toHaveClass(/chosen/);

  // An empty folder's column takes the focus, and ← goes back from it.
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#title')).toHaveText('desktop');
  await item('tests').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#title')).toHaveText('tests');
  await expect(view(page).locator('ul.column').last()).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#title')).toHaveText('desktop');
  await expect(item('tests')).toBeFocused();
});

// The M3 search scope marks go into this slot next to each name (AIF-35).
test('keeps the mark slot next to every name in all four views', async ({ page }) => {
  await expect(view(page).locator('tbody tr .mark-slot')).toHaveCount(5);

  await viewMode(page, '아이콘 보기').click();
  await expect(view(page).locator('.tile .caption .mark-slot')).toHaveCount(5);

  await viewMode(page, '계층 보기').click();
  // 홈 holds ai-finder, 여행, and 자료 보관함, and ai-finder holds five items.
  await expect(view(page).locator('.column-item .label .mark-slot')).toHaveCount(8);

  await viewMode(page, '갤러리 보기').click();
  await expect(view(page).locator('.stage .preview-name .mark-slot')).toHaveCount(1);
});
