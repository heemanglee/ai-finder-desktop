import { type Page, expect, test } from '@playwright/test';

// The summary bar on screen (MVP spec "요약 바", "AIF-64 시안에서 정한 화면 세부").
// The two-line ellipsis has no reference image, so it is checked here.

const summaryBar = (page: Page) => page.locator('#summary');
const sidebarButton = (page: Page, name: string) =>
  page.getByRole('navigation', { name: '사이드바' }).getByRole('button', { name });

async function open(page: Page, query = '') {
  await page.clock.install({ time: new Date('2026-12-06T10:00:00+09:00') });
  await page.goto(`./${query}`);
  await page.clock.pauseAt(new Date('2026-12-06T10:00:01+09:00'));
  await expect(page.getByRole('img', { name: /근거로 사용됩니다/ }).first()).toBeVisible();
}

test('shows the whole sentence on hover', async ({ page }) => {
  await open(page);

  await expect(summaryBar(page)).toHaveAttribute(
    'title',
    'desktop · docs 폴더에 Markdown, 이미지 파일이 있어요. 가장 최근에 바뀐 파일: AGENTS.md (2026년 12월 6일)',
  );
});

test('cuts a long sentence at two lines with an ellipsis, keeping the whole of it on hover', async ({
  page,
}) => {
  await open(page);
  const long = `${Array.from({ length: 40 }, (_, i) => `아주 긴 폴더 이름 ${String(i + 1)}`).join(' · ')} 폴더에 PDF 파일이 있어요.`;
  await page.evaluate((text) => {
    window.aiFinder.assistant.folderSummary = () => Promise.resolve({ ok: true, value: text });
  }, long);

  await sidebarButton(page, '홈').click();

  await expect(summaryBar(page)).toHaveText(long);
  await expect(summaryBar(page)).toHaveAttribute('title', long);
  const lines = await summaryBar(page)
    .locator('span')
    .evaluate((span) => {
      const style = getComputedStyle(span);
      return {
        clamp: style.webkitLineClamp,
        clipped: span.scrollHeight > span.clientHeight,
        lines: Math.round(span.clientHeight / parseFloat(style.lineHeight)),
      };
    });
  expect(lines).toEqual({ clamp: '2', clipped: true, lines: 2 });
  // Two lines: the bar grows from 33.5px to 51px.
  expect((await summaryBar(page).boundingBox())?.height).toBeCloseTo(51, 0);
});

test('keeps the bar in place while waiting, then says it is still looking in the tertiary color', async ({
  page,
}) => {
  await open(page, '?summary=slow');
  await page.clock.runFor(3000);
  await expect(summaryBar(page)).toHaveText(/^desktop · docs 폴더에/);

  await sidebarButton(page, '홈').click();
  await expect(page.getByRole('row').filter({ hasText: '여행' })).toBeVisible();

  // The list is on screen before the sentence. The bar keeps one line of height with the ✦.
  await expect(summaryBar(page)).toHaveText('');
  expect((await summaryBar(page).boundingBox())?.height).toBeCloseTo(33.5, 0);
  await expect(summaryBar(page).locator('svg')).toBeVisible();
  await expect(summaryBar(page)).not.toHaveAttribute('title');

  await page.clock.runFor(300);
  await expect(summaryBar(page)).toHaveText('폴더 내용을 살펴보는 중이에요…');
  await expect(summaryBar(page)).toHaveClass(/\bpending\b/);
  await expect(summaryBar(page).locator('span')).toHaveCSS('color', 'rgb(142, 142, 147)');
  await expect(summaryBar(page)).not.toHaveAttribute('title');

  await page.clock.runFor(2700);
  await expect(summaryBar(page)).toHaveText(/^ai-finder · 여행 · 자료 보관함 폴더에/);
  await expect(summaryBar(page)).not.toHaveClass(/\bpending\b/);
  await expect(summaryBar(page)).toHaveAttribute('title', /^ai-finder · 여행 · 자료 보관함 폴더에/);
});

test('hides the bar when only the summary fails, and keeps the list', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    window.aiFinder.assistant.folderSummary = () =>
      Promise.resolve({ ok: false, error: { code: 'internal', message: 'broken' } });
  });

  await sidebarButton(page, '홈').click();

  await expect(page.getByRole('row').filter({ hasText: '여행' })).toBeVisible();
  await expect(summaryBar(page)).toHaveCount(0);
});
