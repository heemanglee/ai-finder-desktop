import { expect, test } from '@playwright/test';

// The browser-only dev server loads the mock preload, so the renderer shows the prototype's
// first screen data (docs/prototypes/finder/visual/reference/01-browse.png) without main.

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-06T10:00:00+09:00') });
  await page.goto('./');
});

test('shows the sample folders, files, and ✦ marks of the prototype first screen', async ({
  page,
}) => {
  const sidebar = page.getByRole('navigation', { name: '사이드바' });
  await expect(sidebar.getByRole('heading')).toHaveText(['즐겨찾기', '위치']);
  await expect(sidebar.getByRole('button')).toHaveText([
    'ai-finder',
    'docs',
    'desktop',
    '홈',
    '휴지통',
  ]);
  await expect(sidebar.getByRole('button', { name: 'ai-finder' })).toHaveAttribute(
    'aria-current',
    'location',
  );

  await expect(page.locator('#title')).toHaveText('ai-finder');
  const rows = page.getByRole('article').getByRole('row');
  await expect(rows).toHaveText([
    ['이름⌃', '수정일', '크기', '종류'].join(''),
    'desktop2026년 12월 1일--폴더',
    'docs2026년 12월 1일--폴더',
    'AGENTS.md2026년 12월 6일1KBMarkdown 문서',
    'CLAUDE.md2026년 12월 6일1KBMarkdown 문서',
    'README.md2026년 12월 6일2KBMarkdown 문서',
  ]);
  // The visual reference tests wait for this mark before taking the first screenshot.
  await expect(page.getByRole('img', { name: /근거로 사용됩니다/ })).toHaveCount(5);
  await expect(page.locator('#summary')).toContainText(
    'desktop · tests · src · main · preload · renderer · shared · workers · indexing · docs',
  );
  await expect(page.getByRole('navigation', { name: '경로' }).getByRole('button')).toHaveText([
    '홈',
    'ai-finder',
  ]);
});

test('opens a sidebar place with the mock data', async ({ page }) => {
  await page
    .getByRole('navigation', { name: '사이드바' })
    .getByRole('button', { name: '홈' })
    .click();

  await expect(page.locator('#title')).toHaveText('홈');
  await expect(page.getByRole('row').filter({ hasText: '여행' })).toBeVisible();
  // 여행 is not in the search scope yet, so it has no ✦.
  await expect(page.getByRole('row').filter({ hasText: '여행' }).getByRole('img')).toHaveCount(0);
  await expect(
    page
      .getByRole('row')
      .filter({ hasText: 'ai-finder' })
      .getByRole('img', { name: /근거로 사용됩니다/ }),
  ).toHaveCount(1);
});
