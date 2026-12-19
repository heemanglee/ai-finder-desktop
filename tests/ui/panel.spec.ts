import { expect, test, type Page } from '@playwright/test';

// The file assistant panel with the mock preload, which answers with the prototype's
// sample answers after 240 ms per stage. The states with reference images (03–08) are
// compared by npm run visual. These tests cover the behavior around them.

test.beforeEach(async ({ page }) => {
  await page.goto('./');
  await expect(page.locator('#title')).toHaveText('ai-finder');
});

const ui = (page: Page) => ({
  toggle: page.getByRole('button', { name: '문서 검색 패널' }),
  panel: page.getByRole('complementary', { name: '파일 도우미' }),
  query: page.getByRole('textbox', { name: '폴더에 대한 질문' }),
  send: page.getByRole('button', { name: '전송' }),
  row: (name: string) => page.getByRole('row').filter({ hasText: name }),
  status: (text: string) => page.getByRole('status').filter({ hasText: text }),
});

async function openPanel(page: Page) {
  await ui(page).toggle.click();
  await expect(ui(page).query).toBeFocused();
}

test('opens with a greeting for the folder, its scope, and three suggested questions', async ({
  page,
}) => {
  const { toggle, panel } = ui(page);
  await openPanel(page);

  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('heading', { name: '반가워요!' })).toBeVisible();
  await expect(panel.locator('#greeting')).toHaveText('‘ai-finder’에서 무엇을 찾아볼까요?');
  await expect(panel.locator('#scope')).toHaveText('홈 › ai-finder 및 하위 폴더에서 찾아요');
  await expect(panel.locator('#suggestions button')).toHaveText([
    'README.md에 어떤 내용이 있어?',
    'AGENTS.md의 작업 지침은 뭐야?',
    'CLAUDE.md에 어떤 내용이 있어?',
  ]);
  await expect(page.getByRole('button', { name: '새 대화' })).toBeHidden();

  await toggle.click();
  await expect(panel).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
});

test('Enter sends, Shift+Enter starts a new line, and sending is off while empty or answering', async ({
  page,
}) => {
  const { query, send } = ui(page);
  await openPanel(page);
  await expect(send).toBeDisabled();

  await query.fill('제주 숙소');
  await expect(send).toBeEnabled();
  await query.press('Shift+Enter');
  await query.pressSequentially('체크인은 몇 시야?');
  await expect(query).toHaveValue('제주 숙소\n체크인은 몇 시야?');
  await expect(page.locator('.turn')).toHaveCount(0);

  await page.clock.install();
  await query.press('Enter');
  await expect(page.locator('.bubble .question')).toHaveText('제주 숙소\n체크인은 몇 시야?');
  await expect(query).toHaveValue('');
  // While the answer is prepared, typing does not turn the send button on.
  await query.fill('다음 질문');
  await expect(send).toBeDisabled();
  await expect(ui(page).status('검색 중 · ai-finder 폴더와 하위 경로 확인')).toBeVisible();
  await expect(page.locator('.steps li')).toHaveText([
    'ai-finder 및 하위 폴더 범위 확인',
    '파일 이름과 본문 대조',
    '답변 정리',
  ]);

  await page.clock.runFor(300);
  await expect(ui(page).status('검색 중 · 파일 9개의 이름 및 검색 대상 본문 대조')).toBeVisible();
  await expect(page.locator('.steps li').nth(1)).toHaveText('파일 9개의 이름과 본문 대조');

  await page.clock.runFor(300);
  await expect(ui(page).status('검색 완료 · 파일 9개 확인 · 관련 파일 0개')).toBeVisible();
  await expect(page.locator('.steps')).toHaveCount(0);
  await expect(page.locator('.sources')).toHaveCount(0);
  await expect(send).toBeEnabled();
});

test('a dropped item is attached once and can be removed', async ({ page }) => {
  const { panel, row } = ui(page);
  await openPanel(page);

  await row('README.md').dragTo(panel);
  await row('README.md').dragTo(panel);
  await row('docs').dragTo(panel);

  const chips = panel.locator('.attachment');
  await expect(chips).toHaveText(['README.md', 'docs']);
  await expect(chips.first()).toHaveAttribute('title', '홈 / ai-finder / README.md');
  await expect(panel).not.toHaveClass(/drop-ready/);
  await expect(ui(page).query).toBeFocused();

  await page.getByRole('button', { name: 'docs 첨부 해제' }).click();
  await expect(chips).toHaveText(['README.md']);
});

test('source cards: numbers scroll to a card, 폴더에서 보기 selects the file in its folder', async ({
  page,
}) => {
  await openPanel(page);
  await ui(page).query.fill('MVP 명세의 프로젝트 목표를 찾아줘');
  await ui(page).query.press('Enter');
  await expect(ui(page).status('검색 완료')).toBeVisible();

  const card = page.locator('.source').first();
  await expect(card.locator('.source-path')).toHaveText('./docs/superpowers/specs');
  await expect(page.getByRole('button', { name: '새 대화' })).toBeVisible();

  await page.getByRole('button', { name: '근거 1로 이동' }).click();
  await expect(card).toHaveClass(/flash/);
  await expect(card).not.toHaveClass(/flash/);

  await page.getByRole('button', { name: '근거 1 2026-12-06-ai-finder-mvp-design.md' }).click();
  await expect(card).toHaveClass(/chosen/);

  await card.getByRole('button', { name: '폴더에서 보기' }).click();
  await expect(page.locator('#title')).toHaveText('specs');
  const selected = ui(page).row('2026-12-06-ai-finder-mvp-design.md');
  await expect(selected).toHaveClass(/chosen/);
  await expect(selected).toBeFocused();
  // The conversation keeps its folder while the browser moves on.
  await expect(page.locator('#scope')).toHaveText('홈 › ai-finder 및 하위 폴더에서 찾아요');
});

test('a source whose file is gone says so on its card', async ({ page }) => {
  await openPanel(page);
  await page.getByRole('button', { name: 'AGENTS.md의 작업 지침은 뭐야?' }).click();
  await expect(ui(page).status('검색 완료')).toBeVisible();
  // The file is moved to the trash outside the panel after it was given as a source.
  await page.evaluate(() => window.aiFinder.files.trash(['/홈/ai-finder/AGENTS.md']));

  const card = page.locator('.source').first();
  await card.getByRole('button', { name: '열기' }).click();
  await expect(card.getByRole('alert')).toHaveText(
    '파일을 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.',
  );
  await card.getByRole('button', { name: '폴더에서 보기' }).click();
  await expect(card.getByRole('alert')).toBeVisible();
  await expect(page.locator('#title')).toHaveText('ai-finder');
});

test('after the first question fails, the scope and the next question follow the open folder', async ({
  page,
}) => {
  await openPanel(page);
  await ui(page).row('docs').dblclick();
  await expect(page.locator('#title')).toHaveText('docs');
  await expect(page.locator('#scope')).toHaveText('홈 › ai-finder › docs 및 하위 폴더에서 찾아요');
  // The open folder is moved to the trash before the question is sent.
  await page.evaluate(() => window.aiFinder.files.trash(['/홈/ai-finder/docs']));
  await ui(page).query.fill('명세 찾아줘');
  await ui(page).query.press('Enter');
  await expect(ui(page).status('폴더를 찾을 수 없어요.')).toBeVisible();

  await page.getByRole('button', { name: '뒤로' }).click();
  await expect(page.locator('#title')).toHaveText('ai-finder');
  // No conversation was started, so the scope is the folder open now.
  await expect(page.locator('#scope')).toHaveText('홈 › ai-finder 및 하위 폴더에서 찾아요');

  await ui(page).query.fill('AGENTS.md의 작업 지침은 뭐야?');
  await ui(page).query.press('Enter');
  await expect(ui(page).status('검색 완료')).toBeVisible();
  // The failed question and its text stay above the answer.
  await expect(page.locator('.turn')).toHaveCount(2);
  await expect(ui(page).status('폴더를 찾을 수 없어요.')).toBeVisible();

  // The conversation was started in ai-finder, so its folder is fixed now.
  await ui(page).row('desktop').dblclick();
  await expect(page.locator('#title')).toHaveText('desktop');
  await expect(page.locator('#scope')).toHaveText('홈 › ai-finder 및 하위 폴더에서 찾아요');
});

test('새 대화 clears the thread and shows the welcome screen again', async ({ page }) => {
  await openPanel(page);
  await page.getByRole('button', { name: 'AGENTS.md의 작업 지침은 뭐야?' }).click();
  await expect(ui(page).status('검색 완료')).toBeVisible();

  await page.getByRole('button', { name: '새 대화' }).click();

  await expect(page.locator('.turn')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '반가워요!' })).toBeVisible();
  await expect(ui(page).query).toBeFocused();
});

test('대화 기록 lists conversations last asked first, opens one, and goes back', async ({
  page,
}) => {
  const { panel } = ui(page);
  const history = page.getByRole('button', { name: '대화 기록' });
  await openPanel(page);

  await history.click();
  await expect(history).toHaveAttribute('aria-expanded', 'true');
  await expect(panel.locator('#history-content')).toHaveText('아직 질문한 대화가 없어요.');
  await expect(panel.locator('#thread')).toBeHidden();
  await history.click();
  await expect(panel.locator('#history-view')).toBeHidden();

  await page.getByRole('button', { name: 'AGENTS.md의 작업 지침은 뭐야?' }).click();
  await expect(ui(page).status('검색 완료')).toBeVisible();
  await page.getByRole('button', { name: '새 대화' }).click();
  await page.getByRole('button', { name: 'README.md에 어떤 내용이 있어?' }).click();
  await expect(ui(page).status('검색 완료')).toBeVisible();

  await history.click();
  await expect(panel.locator('.history-item strong')).toHaveText([
    'README.md에 어떤 내용이 있어',
    'AGENTS.md의 작업 지침은 뭐야',
  ]);
  await expect(page.getByRole('button', { name: '새 대화' })).toBeHidden();

  await panel.getByRole('button', { name: /AGENTS\.md의 작업 지침은 뭐야/ }).click();
  await expect(panel.locator('.archive h3')).toHaveText('AGENTS.md의 작업 지침은 뭐야');
  await expect(panel.locator('.archive > small')).toHaveText('홈 / ai-finder');
  await expect(panel.locator('.archive .question')).toHaveText('AGENTS.md의 작업 지침은 뭐야?');
  await expect(panel.locator('.archive .archive-source')).toHaveText([/^\[1\] AGENTS\.md · /]);

  // Opening a conversation does not change the order.
  await page.getByRole('button', { name: '‹ 대화 목록' }).click();
  await expect(panel.locator('.history-item strong')).toHaveText([
    'README.md에 어떤 내용이 있어',
    'AGENTS.md의 작업 지침은 뭐야',
  ]);

  await history.click();
  await expect(panel.locator('#thread')).toBeVisible();
  await expect(page.locator('.turn')).toHaveCount(1);
});
