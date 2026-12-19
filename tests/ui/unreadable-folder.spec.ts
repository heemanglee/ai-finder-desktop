import { expect, test, type Page } from '@playwright/test';

// The list area when the open folder cannot be read (MVP spec "열린 폴더를 읽지 못할 때"
// and "모델 설치, 접근 권한, 일시적 실패 안내", AIF-61). The mock preload reads the
// scenario queries `denied` and `unavailable` as the prototype does.

const NOT_FOUND = '폴더를 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.';
const UNAVAILABLE = '지금은 이 폴더를 열 수 없어요.';
const UNAVAILABLE_HELP = '외장 드라이브나 네트워크 위치라면 다시 연결한 뒤 다시 시도해 주세요.';
const DENIED = '이 폴더를 열 수 있는 권한이 없어요.';
const ACCESS_HELP =
  'macOS가 막은 항목이라면 시스템 설정의 ‘전체 디스크 접근 권한’에서 AI Finder를 켜 주세요.';

const list = (page: Page) => page.getByRole('article');
const notice = (page: Page) => page.locator('#empty');
const summaryBar = (page: Page) => page.locator('#summary');
const title = (page: Page) => page.locator('#title');
const sidebarPlace = (page: Page, name: string) =>
  page.getByRole('navigation', { name: '사이드바' }).getByRole('button', { name });
const pathSteps = (page: Page) =>
  page.getByRole('navigation', { name: '경로' }).getByRole('button');
const row = (page: Page, name: string) =>
  page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) });

async function open(page: Page, query = '') {
  await page.goto(`./${query}`);
  await expect(title(page)).toHaveText('ai-finder');
  await expect(summaryBar(page)).toBeVisible();
}

async function openTravel(page: Page) {
  await sidebarPlace(page, '홈').click();
  await expect(title(page)).toHaveText('홈');
  await row(page, '여행').dblclick();
}

test('shows the reconnect line and 다시 시도 for a folder that cannot be read now', async ({
  page,
}) => {
  await open(page, '?unavailable=여행');
  await openTravel(page);

  await expect(notice(page).locator('.empty-title')).toHaveText(UNAVAILABLE);
  await expect(notice(page).locator('.empty-help')).toHaveText(UNAVAILABLE_HELP);
  await expect(list(page).getByRole('button', { name: '다시 시도' })).toBeVisible();
  // The folder stays open, without its items and without the summary bar.
  await expect(title(page)).toHaveText('여행');
  await expect(pathSteps(page)).toHaveText(['홈', '여행']);
  await expect(page.getByRole('row')).toHaveCount(0);
  await expect(summaryBar(page)).toHaveCount(0);
});

test('다시 시도 reads the same folder again and shows it once it can be read', async ({ page }) => {
  await open(page, '?unavailable=여행');
  await openTravel(page);
  await expect(notice(page)).toContainText(UNAVAILABLE);

  // The drive is back: the folder reads, with one item, and has a sentence.
  await page.evaluate(() => {
    const { files, assistant } = window.aiFinder;
    const listFolder = files.listFolder.bind(files);
    const entry = (path: string, name: string, kind: 'file' | 'folder') => ({
      id: `mock-${name}` as never,
      path,
      name,
      kind,
      size: 0,
      modifiedAt: '2026-11-28T03:00:00.000Z',
      hidden: false,
    });
    files.listFolder = (path) =>
      path === '/홈/여행'
        ? Promise.resolve({
            ok: true,
            value: {
              folder: entry(path, '여행', 'folder'),
              entries: [entry(`${path}/돌아온 메모.txt`, '돌아온 메모.txt', 'file')],
            },
          })
        : listFolder(path);
    assistant.folderSummary = () => Promise.resolve({ ok: true, value: '다시 읽은 문장' });
  });
  await list(page).getByRole('button', { name: '다시 시도' }).click();

  await expect(row(page, '돌아온 메모.txt')).toBeVisible();
  await expect(notice(page)).toBeHidden();
  await expect(summaryBar(page)).toHaveText('다시 읽은 문장');
  // Reading the same folder again adds no history entry.
  await page.getByRole('button', { name: '뒤로' }).click();
  await expect(title(page)).toHaveText('홈');
});

test('shows the access line and no summary bar for a folder macOS blocks', async ({ page }) => {
  await open(page, '?denied=휴지통');
  await sidebarPlace(page, '휴지통').click();

  await expect(notice(page).locator('.empty-title')).toHaveText(DENIED);
  await expect(notice(page).locator('.empty-help')).toHaveText(ACCESS_HELP);
  await expect(list(page).getByRole('button', { name: '다시 시도' })).toHaveCount(0);
  await expect(summaryBar(page)).toHaveCount(0);
});

test('shows not-found when Forward opens a folder removed meanwhile, and stays on it', async ({
  page,
}) => {
  await open(page);
  await openTravel(page);
  await expect(title(page)).toHaveText('여행');
  await page.getByRole('button', { name: '뒤로' }).click();
  await expect(title(page)).toHaveText('홈');
  await page.evaluate(() => window.aiFinder.files.trash(['/홈/여행']));

  await page.getByRole('button', { name: '앞으로' }).click();

  await expect(notice(page)).toHaveText(NOT_FOUND);
  await expect(title(page)).toHaveText('여행');
  await expect(pathSteps(page)).toHaveText(['홈', '여행']);
  await expect(summaryBar(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: '뒤로' })).toBeEnabled();
  await expect(page.getByRole('button', { name: '앞으로' })).toBeDisabled();
});

test('shows why in every view mode, with no columns or items', async ({ page }) => {
  await open(page, '?unavailable=여행');
  await openTravel(page);

  for (const mode of ['아이콘 보기', '계층 보기', '갤러리 보기', '목록 보기']) {
    await page.getByRole('radio', { name: mode }).click();
    await expect(notice(page).locator('.empty-title')).toHaveText(UNAVAILABLE);
    await expect(page.locator('#view')).toBeEmpty();
  }
});
