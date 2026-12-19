import { expect, test, type Page } from '@playwright/test';

// Right-click menus and their dialogs (AIF-20), with the mock preload, which starts in
// ai-finder (in the search scope) and reports macOS.

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-06T10:00:00+09:00') });
  await page.goto('./');
  await expect(page.locator('#title')).toHaveText('ai-finder');
});

const row = (page: Page, name: string) =>
  page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) });
const menu = (page: Page) => page.getByRole('menu');
const menuItem = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true });
const menuLabels = (page: Page) => menu(page).getByRole('menuitem');
const nameField = (page: Page) => page.getByRole('dialog').getByRole('textbox', { name: '이름' });

async function rightClick(page: Page, name: string) {
  await row(page, name).click({ button: 'right', position: { x: 90, y: 12 } });
  await expect(menu(page)).toBeVisible();
}

test.describe('item menu', () => {
  test('selects the row and shows the groups of a file', async ({ page }) => {
    await rightClick(page, 'AGENTS.md');
    await expect(row(page, 'AGENTS.md')).toHaveClass(/chosen/);
    await expect(menuLabels(page)).toHaveText([
      '열기',
      '훑어보기',
      '기본 앱으로 열기',
      '검색 대상에 포함',
      '검색 대상에서 제거',
      '이름 변경',
      '복사',
      '이동',
      '휴지통으로 이동',
    ]);
    await expect(menu(page).locator('hr')).toHaveCount(3);
    // Every item has the icon slot. Only the search scope item has an icon in it.
    await expect(menu(page).locator('.menu-icon')).toHaveCount(9);
    await expect(menu(page).locator('.menu-icon svg')).toHaveCount(1);
    await expect(menuItem(page, '검색 대상에 포함').locator('svg')).toHaveCount(1);
  });

  test('leaves 기본 앱으로 열기 out for a folder', async ({ page }) => {
    await rightClick(page, 'docs');
    await expect(menuItem(page, '기본 앱으로 열기')).toHaveCount(0);
    await expect(menuItem(page, '열기')).toBeVisible();
  });

  test('closes on a click outside, on Esc, and on another right-click', async ({ page }) => {
    await rightClick(page, 'AGENTS.md');
    await page.locator('#title').click();
    await expect(menu(page)).toBeHidden();

    await rightClick(page, 'AGENTS.md');
    await page.keyboard.press('Escape');
    await expect(menu(page)).toBeHidden();

    await rightClick(page, 'AGENTS.md');
    await rightClick(page, 'docs');
    await expect(menu(page)).toHaveCount(1);
    await expect(menuItem(page, '기본 앱으로 열기')).toHaveCount(0);
    await expect(row(page, 'docs')).toHaveClass(/chosen/);

    // A right-click on the empty area opens its menu; elsewhere it only closes the menu.
    await page.locator('#browser').click({ button: 'right', position: { x: 300, y: 420 } });
    await expect(menuLabels(page).first()).toHaveText('새 폴더');
    await page.locator('#title').click({ button: 'right' });
    await expect(menu(page)).toBeHidden();
  });

  test('stays inside the window near the bottom right', async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 600 });
    await page.locator('#browser').click({ button: 'right', position: { x: 700, y: 480 } });
    const box = await menu(page).boundingBox();
    expect(box).not.toBeNull();
    if (!box) return;
    expect(box.x + box.width).toBeLessThanOrEqual(1000);
    expect(box.y + box.height).toBeLessThanOrEqual(600);
  });

  test('opens a folder with 열기', async ({ page }) => {
    await rightClick(page, 'docs');
    await menuItem(page, '열기').click();
    await expect(page.locator('#title')).toHaveText('docs');
  });

  test('moves an item to the trash, and the trash menu has no trash or search scope items', async ({
    page,
  }) => {
    await rightClick(page, 'README.md');
    await menuItem(page, '휴지통으로 이동').click();
    await expect(row(page, 'README.md')).toHaveCount(0);

    await page.getByRole('button', { name: '휴지통' }).click();
    await rightClick(page, 'README.md');
    await expect(menuLabels(page)).toHaveText([
      '열기',
      '훑어보기',
      '기본 앱으로 열기',
      '이름 변경',
      '복사',
      '이동',
    ]);
  });
});

test.describe('empty area menu', () => {
  test('shows 새 폴더 and 검색 대상 새로 고침 in a folder in the search scope', async ({
    page,
  }) => {
    await page.locator('#browser').click({ button: 'right', position: { x: 300, y: 420 } });
    await expect(menuLabels(page)).toHaveText(['새 폴더', '검색 대상 새로 고침']);
    await expect(menuItem(page, '검색 대상 새로 고침').locator('svg')).toHaveCount(1);
  });

  test('clears the selection', async ({ page }) => {
    await row(page, 'AGENTS.md').click();
    await page.locator('#browser').click({ button: 'right', position: { x: 300, y: 420 } });
    await expect(page.locator('#view .chosen')).toHaveCount(0);
  });

  test('offers 이 폴더를 검색 대상에 포함 in a folder outside the search scope', async ({
    page,
  }) => {
    await page.getByRole('button', { name: '홈' }).first().click();
    await expect(page.locator('#title')).toHaveText('홈');
    await page.locator('#browser').click({ button: 'right', position: { x: 300, y: 420 } });
    await expect(menuLabels(page)).toHaveText([
      '새 폴더',
      '이 폴더를 검색 대상에 포함',
      '검색 대상 새로 고침',
    ]);
  });
});

test.describe('name dialog', () => {
  test('renames with the name selected, and selects the renamed item', async ({ page }) => {
    await rightClick(page, 'AGENTS.md');
    await menuItem(page, '이름 변경').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: '이름 변경' })).toBeVisible();
    await expect(nameField(page)).toBeFocused();
    await expect(nameField(page)).toHaveValue('AGENTS.md');
    const selection = await nameField(page).evaluate((input: HTMLInputElement) => [
      input.selectionStart,
      input.selectionEnd,
    ]);
    expect(selection).toEqual([0, 'AGENTS.md'.length]);

    await nameField(page).fill('GUIDE.md');
    // Enter confirms, as the 확인 button does.
    await nameField(page).press('Enter');
    await expect(dialog).toBeHidden();
    await expect(row(page, 'GUIDE.md')).toHaveClass(/chosen/);
    await expect(row(page, 'AGENTS.md')).toHaveCount(0);
  });

  test('keeps the dialog open with a message for a name already taken', async ({ page }) => {
    await rightClick(page, 'AGENTS.md');
    await menuItem(page, '이름 변경').click();
    await nameField(page).fill('README.md');
    await page.getByRole('button', { name: '확인' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(nameField(page)).toHaveJSProperty(
      'validationMessage',
      '중복되지 않는 유효한 이름을 입력하세요.',
    );
    // Typing clears the message.
    await nameField(page).fill('README2.md');
    await expect(nameField(page)).toHaveJSProperty('validationMessage', '');
  });

  test('keeps the dialog open for a name the OS does not allow', async ({ page }) => {
    await rightClick(page, 'AGENTS.md');
    await menuItem(page, '이름 변경').click();
    await nameField(page).fill('a/b');
    await page.getByRole('button', { name: '확인' }).click();
    await expect(nameField(page)).toHaveJSProperty(
      'validationMessage',
      '중복되지 않는 유효한 이름을 입력하세요.',
    );
  });

  test('closes without change on 취소 and on Esc', async ({ page }) => {
    await rightClick(page, 'AGENTS.md');
    await menuItem(page, '이름 변경').click();
    await nameField(page).fill('X.md');
    await page.getByRole('button', { name: '취소' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();

    await rightClick(page, 'AGENTS.md');
    await menuItem(page, '이름 변경').click();
    await nameField(page).fill('Y.md');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(row(page, 'AGENTS.md')).toHaveCount(1);
  });

  test('creates a folder from the empty area menu and selects it', async ({ page }) => {
    await page.locator('#browser').click({ button: 'right', position: { x: 300, y: 420 } });
    await menuItem(page, '새 폴더').click();
    await expect(page.getByRole('dialog').getByRole('heading', { name: '새 폴더' })).toBeVisible();
    await expect(nameField(page)).toHaveValue('이름 없는 폴더');
    await nameField(page).fill('notes');
    await page.getByRole('button', { name: '확인' }).click();
    await expect(row(page, 'notes')).toHaveClass(/chosen/);
  });

  test('renames an item inside an expanded folder', async ({ page }) => {
    await page.getByRole('button', { name: 'docs 펼치기' }).click();
    await rightClick(page, 'superpowers');
    await menuItem(page, '이름 변경').click();
    await nameField(page).fill('plans');
    await nameField(page).press('Enter');
    await expect(row(page, 'plans')).toHaveAttribute('aria-level', '2');
    await expect(row(page, 'plans')).toHaveClass(/chosen/);
  });
});

const folderField = (page: Page) =>
  page.getByRole('dialog').getByRole('combobox', { name: '대상 폴더' });

/** Makes a preload file call fail with `code` in the page's mock API. */
async function failCall(page: Page, call: string, code: string) {
  await page.evaluate(
    ({ name, error }) => {
      const files = window.aiFinder.files as unknown as Record<string, unknown>;
      files[name] = () => Promise.resolve({ ok: false, error: { code: error, message: error } });
    },
    { name: call, error: code },
  );
}

/**
 * Makes the first call of a preload file call fail with `code` and lets later calls
 * through, counting every call in `window.__calls`.
 */
async function failOnce(page: Page, call: string, code: string) {
  await page.evaluate(
    ({ name, error }) => {
      const files = window.aiFinder.files as unknown as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      const original = files[name];
      if (!original) throw new Error(`no files.${name}`);
      const state = window as unknown as { __calls: number };
      state.__calls = 0;
      files[name] = (...args: unknown[]) => {
        state.__calls += 1;
        if (state.__calls === 1) {
          return Promise.resolve({ ok: false, error: { code: error, message: error } });
        }
        return original.call(files, ...args);
      };
    },
    { name: call, error: code },
  );
}

const callCount = (page: Page) =>
  page.evaluate(() => (window as unknown as { __calls: number }).__calls);

const UNAVAILABLE = '지금은 이 작업을 할 수 없어요. 잠시 뒤 다시 시도해 주세요.';

test.describe('retrying a failed operation', () => {
  test('renames on 확인 again, then on Enter, with the same name', async ({ page }) => {
    await failOnce(page, 'rename', 'temporarily-unavailable');
    await rightClick(page, 'AGENTS.md');
    await menuItem(page, '이름 변경').click();
    await nameField(page).fill('GUIDE.md');
    await page.getByRole('button', { name: '확인' }).click();
    await expect(nameField(page)).toHaveJSProperty('validationMessage', UNAVAILABLE);
    expect(await callCount(page)).toBe(1);

    // The same value again goes to the preload call instead of stopping at the form check.
    await nameField(page).press('Enter');
    await expect(page.getByRole('dialog')).toBeHidden();
    expect(await callCount(page)).toBe(2);
    await expect(row(page, 'GUIDE.md')).toHaveClass(/chosen/);
  });

  test('renames on a second 확인 click with the same name', async ({ page }) => {
    await failOnce(page, 'rename', 'temporarily-unavailable');
    await rightClick(page, 'AGENTS.md');
    await menuItem(page, '이름 변경').click();
    await nameField(page).fill('GUIDE.md');
    const ok = page.getByRole('button', { name: '확인' });
    await ok.click();
    await expect(nameField(page)).toHaveJSProperty('validationMessage', UNAVAILABLE);
    await ok.click();
    await expect(page.getByRole('dialog')).toBeHidden();
    expect(await callCount(page)).toBe(2);
    await expect(row(page, 'GUIDE.md')).toHaveCount(1);
  });

  test('moves on 확인 again with the same folder', async ({ page }) => {
    await failOnce(page, 'move', 'temporarily-unavailable');
    await rightClick(page, 'CLAUDE.md');
    await menuItem(page, '이동').click();
    await folderField(page).selectOption({ label: '홈 / 여행' });
    const ok = page.getByRole('button', { name: '확인' });
    await ok.click();
    await expect(folderField(page)).toHaveJSProperty('validationMessage', UNAVAILABLE);
    expect(await callCount(page)).toBe(1);

    await ok.click();
    await expect(page.getByRole('dialog')).toBeHidden();
    expect(await callCount(page)).toBe(2);
    await expect(row(page, 'CLAUDE.md')).toHaveCount(0);
  });

  test('shows the same message again when the retry fails the same way', async ({ page }) => {
    await failCall(page, 'copy', 'access-denied');
    await page.evaluate(() => {
      const files = window.aiFinder.files as unknown as Record<string, () => Promise<unknown>>;
      const failing = files.copy;
      if (!failing) throw new Error('no files.copy');
      const state = window as unknown as { __calls: number };
      state.__calls = 0;
      files.copy = () => {
        state.__calls += 1;
        return failing();
      };
    });
    await rightClick(page, 'CLAUDE.md');
    await menuItem(page, '복사').click();
    const ok = page.getByRole('button', { name: '확인' });
    const denied = '이 위치에서 작업할 수 있는 권한이 없어요.';
    await ok.click();
    await expect(folderField(page)).toHaveJSProperty('validationMessage', denied);
    await ok.click();
    await expect.poll(() => callCount(page)).toBe(2);
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(folderField(page)).toHaveJSProperty('validationMessage', denied);
  });
});

test.describe('Enter while composing Hangul', () => {
  /** Sends a keydown of Enter to the name field, as the input method sends it. */
  const enter = (page: Page, isComposing: boolean) =>
    nameField(page).evaluate((input, composing) => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          isComposing: composing,
          bubbles: true,
          cancelable: true,
        }),
      );
    }, isComposing);

  test('does not confirm while composing, and confirms after', async ({ page }) => {
    await rightClick(page, 'AGENTS.md');
    await menuItem(page, '이름 변경').click();
    await nameField(page).fill('안내.md');

    await enter(page, true);
    // Give a submit the chance to close the dialog before checking that it did not.
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(row(page, 'AGENTS.md')).toHaveCount(1);

    // The same event once composition ends confirms, so the event above reached the handler.
    await enter(page, false);
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(row(page, '안내.md')).toHaveClass(/chosen/);
  });
});

test.describe('copy and move dialog', () => {
  test('offers the gathered folders with 홈 first and moves the item', async ({ page }) => {
    await rightClick(page, 'CLAUDE.md');
    await menuItem(page, '이동').click();
    await expect(
      page.getByRole('dialog').getByRole('heading', { name: '이동할 위치' }),
    ).toBeVisible();
    await expect(folderField(page)).toHaveValue('/홈');
    await expect(folderField(page).locator('option').first()).toHaveText('홈');
    // A move does not offer the folder the item is in.
    await expect(folderField(page).locator('option[value="/홈/ai-finder"]')).toHaveCount(0);

    await folderField(page).selectOption({ label: '홈 / 여행' });
    await page.getByRole('button', { name: '확인' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(row(page, 'CLAUDE.md')).toHaveCount(0);
  });

  test('copies into the same folder with 복사본 1', async ({ page }) => {
    await rightClick(page, 'CLAUDE.md');
    await menuItem(page, '복사').click();
    await expect(
      page.getByRole('dialog').getByRole('heading', { name: '복사할 위치' }),
    ).toBeVisible();
    await folderField(page).selectOption({ label: '홈 / ai-finder' });
    await page.getByRole('button', { name: '확인' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(row(page, 'CLAUDE 복사본 1.md')).toHaveCount(1);
  });

  test('keeps the dialog open with the failure under the list', async ({ page }) => {
    await failCall(page, 'move', 'access-denied');
    await rightClick(page, 'CLAUDE.md');
    await menuItem(page, '이동').click();
    await page.getByRole('button', { name: '확인' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(folderField(page)).toHaveJSProperty(
      'validationMessage',
      '이 위치에서 작업할 수 있는 권한이 없어요.',
    );
  });
});

test.describe('failure notice', () => {
  test('shows a failed 휴지통으로 이동 in a notice with only 닫기', async ({ page }) => {
    await failCall(page, 'trash', 'access-denied');
    await rightClick(page, 'CLAUDE.md');
    await menuItem(page, '휴지통으로 이동').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: '휴지통으로 이동' })).toBeVisible();
    await expect(dialog).toContainText('휴지통으로 이동할 수 있는 권한이 없어요.');
    await expect(dialog.getByRole('button')).toHaveText(['닫기']);
    await dialog.getByRole('button', { name: '닫기' }).click();
    await expect(dialog).toBeHidden();
    await expect(row(page, 'CLAUDE.md')).toHaveCount(1);
  });

  test('keeps the notice a failed 이동 opens from its dialog', async ({ page }) => {
    await failCall(page, 'move', 'not-found');
    await rightClick(page, 'CLAUDE.md');
    await menuItem(page, '이동').click();
    await page.getByRole('button', { name: '확인' }).click();
    const notice = page.getByRole('dialog');
    await expect(notice.getByRole('heading', { name: '이동' })).toBeVisible();
    await expect(notice).toContainText(
      '항목이나 대상 폴더를 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.',
    );
    await expect(notice.getByRole('button')).toHaveText(['닫기']);
    // Still there once the move dialog's close event has come.
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
    await expect(notice.getByRole('button')).toHaveText(['닫기']);
    await notice.getByRole('button', { name: '닫기' }).click();
    await expect(notice).toBeHidden();
  });

  for (const how of ['escape', 'close'] as const) {
    test(`reads the list again on ${how === 'escape' ? 'Esc' : '닫기'} even when another dialog opens right after`, async ({
      page,
    }) => {
      // 기본 앱으로 열기 with not-found reads the list again once its notice closes.
      await failCall(page, 'openWithDefaultApp', 'not-found');
      await rightClick(page, 'CLAUDE.md');
      await menuItem(page, '기본 앱으로 열기').click();
      await expect(page.getByRole('dialog')).toContainText('파일을 찾을 수 없어요.');
      await page.evaluate(() => {
        const files = window.aiFinder.files as unknown as Record<
          string,
          (...args: unknown[]) => Promise<unknown>
        >;
        const listFolder = files.listFolder;
        if (!listFolder) throw new Error('no files.listFolder');
        const state = window as unknown as { __reads: number };
        state.__reads = 0;
        files.listFolder = (...args: unknown[]) => {
          state.__reads += 1;
          return listFolder.call(files, ...args);
        };
      });

      // Closes the notice the given way and opens 이름 변경 before the notice's
      // close event, then reports what is on screen after that event.
      const after = await page.evaluate(async (way) => {
        const settle = async () => {
          for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
        };
        const notice = document.querySelector<HTMLDialogElement>('dialog#dialog');
        if (!notice) throw new Error('no notice');
        if (way === 'escape') {
          notice.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
          );
        } else {
          notice.querySelector<HTMLButtonElement>('button[value="cancel"]')?.click();
        }
        const closedAtOnce = !notice.open;
        const target = [...document.querySelectorAll('tr')].find(
          (tr) => tr.querySelector('.label')?.textContent === 'AGENTS.md',
        );
        if (!target) throw new Error('no AGENTS.md row');
        const box = target.getBoundingClientRect();
        target.dispatchEvent(
          new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            clientX: box.x + 90,
            clientY: box.y + 12,
          }),
        );
        await settle();
        [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
          .find((item) => item.textContent === '이름 변경')
          ?.click();
        await settle();
        const opened = document.querySelector('dialog#dialog') !== notice;
        await new Promise((resolve) => setTimeout(resolve, 100));
        const shown = document.querySelector<HTMLDialogElement>('dialog#dialog');
        return {
          closedAtOnce,
          opened,
          shown: shown?.open ? shown.querySelector('h2')?.textContent : null,
          reads: (window as unknown as { __reads: number }).__reads,
        };
      }, how);

      expect(after).toEqual({ closedAtOnce: true, opened: true, shown: '이름 변경', reads: 1 });
      await expect(nameField(page)).toHaveValue('AGENTS.md');
    });
  }
});

test.describe('search scope items', () => {
  test('asks before 검색 대상에서 제거 and keeps the item', async ({ page }) => {
    await rightClick(page, 'AGENTS.md');
    await menuItem(page, '검색 대상에서 제거').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: '검색 대상에서 제거' })).toBeVisible();
    await expect(dialog).toContainText(
      '‘AGENTS.md’의 본문을 더 이상 답변 근거로 쓰지 않아요. 파일 자체는 지우지 않아요.',
    );
    await dialog.getByRole('button', { name: '확인' }).click();
    await expect(dialog).toBeHidden();
    await expect(row(page, 'AGENTS.md')).toHaveCount(1);

    await rightClick(page, 'AGENTS.md');
    await expect(menuItem(page, '검색 대상에서 제거')).toHaveCount(0);
  });
});

test('no menu or dialog text says 인덱싱', async ({ page }) => {
  await rightClick(page, 'AGENTS.md');
  await expect(menu(page)).not.toContainText('인덱싱');
  await page.keyboard.press('Escape');
  await page.locator('#browser').click({ button: 'right', position: { x: 300, y: 420 } });
  await expect(menu(page)).not.toContainText('인덱싱');
});
