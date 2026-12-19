import { expect, test, type Page } from '@playwright/test';

// The editor, its save confirmation, and quick look (AIF-23), with the mock
// preload, which starts in ai-finder as the prototype does and reports macOS.

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-06T10:00:00+09:00') });
  await page.goto('./');
  await expect(page.locator('#title')).toHaveText('ai-finder');
});

const row = (page: Page, name: string) =>
  page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) });
const editor = (page: Page, name = 'CLAUDE.md') => page.getByRole('dialog', { name });
const content = (page: Page) => page.getByRole('textbox', { name: '파일 내용' });
const quickLook = (page: Page, name: string) =>
  page.locator('#quicklook').and(page.getByRole('dialog', { name }));
const confirm = (page: Page, name = 'CLAUDE.md') =>
  page.getByRole('alertdialog', { name: `‘${name}’의 변경 내용을 저장할까요?` });
const edited = (page: Page) => page.getByText('— 편집됨');

/** Replaces a preload file call in the page's mock API with one that resolves to `result`. */
async function replaceCall(page: Page, call: string, result: unknown) {
  await page.evaluate(
    ({ name, value }) => {
      const files = window.aiFinder.files as unknown as Record<string, unknown>;
      files[name] = () => Promise.resolve(value);
    },
    { name: call, value: result },
  );
}

const failure = (code: string) => ({ ok: false, error: { code, message: code } });

/** Counts the page's files.listFolder calls from now on, readable with `listReads`. */
async function countListReads(page: Page) {
  await page.evaluate(() => {
    const files = window.aiFinder.files as unknown as Record<string, unknown>;
    const list = files.listFolder as (...args: unknown[]) => unknown;
    const counter = window as unknown as { listReads: number };
    counter.listReads = 0;
    files.listFolder = (...args: unknown[]) => {
      counter.listReads += 1;
      return list(...args);
    };
  });
}

const listReads = (page: Page) =>
  page.evaluate(() => (window as unknown as { listReads: number }).listReads);

/** Where the editor's cursor and scroll are. */
const placeOf = (page: Page) =>
  content(page).evaluate((field: HTMLTextAreaElement) => ({
    start: field.selectionStart,
    end: field.selectionEnd,
    scrollTop: field.scrollTop,
  }));

/** Opens CLAUDE.md in the editor and changes its text. */
async function editClaude(page: Page) {
  await row(page, 'CLAUDE.md').dblclick();
  await expect(content(page)).toHaveValue('@AGENTS.md');
  await content(page).press('End');
  await content(page).pressSequentially(' 편집');
  await expect(edited(page)).toBeVisible();
}

async function readClaude(page: Page) {
  return page.evaluate(async () => {
    const result = await window.aiFinder.files.readText('/홈/ai-finder/CLAUDE.md');
    return result.ok ? result.value.text : null;
  });
}

test.describe('editor', () => {
  test('opens with the cursor at the start, counts characters, and shows the save key', async ({
    page,
  }) => {
    await row(page, 'CLAUDE.md').dblclick();
    await expect(editor(page)).toBeVisible();
    await expect(content(page)).toBeFocused();
    expect(await content(page).evaluate((field: HTMLTextAreaElement) => field.selectionStart)).toBe(
      0,
    );
    await expect(page.locator('#editor-info')).toHaveText('글자 10개 · ⌘S로 저장');
    await expect(edited(page)).toBeHidden();
  });

  test('shows Ctrl+S on Windows and saves with it', async ({ page }) => {
    await page.evaluate(() => {
      (window.aiFinder as { platform: string }).platform = 'win32';
    });
    await row(page, 'CLAUDE.md').dblclick();
    await expect(page.locator('#editor-info')).toHaveText('글자 10개 · Ctrl+S로 저장');
    await content(page).fill('윈도');
    await content(page).press('Control+s');
    await expect(editor(page)).toBeHidden();
    expect(await readClaude(page)).toBe('윈도');
  });

  test('saves with ⌘S and with 저장 without asking, closes, and gives the focus back', async ({
    page,
  }) => {
    await editClaude(page);
    await page.keyboard.press('Meta+s');
    await expect(editor(page)).toBeHidden();
    await expect(confirm(page)).toBeHidden();
    expect(await readClaude(page)).toBe('@AGENTS.md 편집');
    await expect(row(page, 'CLAUDE.md')).toBeFocused();

    // 저장 saves again with the modification time of the last save.
    await row(page, 'CLAUDE.md').dblclick();
    await content(page).fill('다시');
    await editor(page).getByRole('button', { name: '저장' }).click();
    await expect(editor(page)).toBeHidden();
    expect(await readClaude(page)).toBe('다시');
  });

  test('closes at once on 취소 or Esc when nothing changed, or the change was undone', async ({
    page,
  }) => {
    await row(page, 'CLAUDE.md').dblclick();
    await editor(page).getByRole('button', { name: '취소' }).click();
    await expect(editor(page)).toBeHidden();

    await row(page, 'CLAUDE.md').dblclick();
    await content(page).press('Escape');
    await expect(editor(page)).toBeHidden();

    await row(page, 'CLAUDE.md').dblclick();
    await content(page).press('End');
    await content(page).pressSequentially('x');
    await expect(edited(page)).toBeVisible();
    await content(page).press('Backspace');
    await expect(edited(page)).toBeHidden();
    await content(page).press('Escape');
    await expect(editor(page)).toBeHidden();
    await expect(confirm(page)).toBeHidden();
  });

  test('asks before closing with changes, with 저장 focused and the text as its description', async ({
    page,
  }) => {
    await editClaude(page);
    await editor(page).getByRole('button', { name: '취소' }).click();
    await expect(confirm(page)).toBeVisible();
    await expect(confirm(page)).toHaveAccessibleDescription(
      '저장하지 않으면 고친 내용이 사라져요.',
    );
    await expect(confirm(page).getByRole('button')).toHaveText(['저장 안 함', '취소', '저장']);
    await expect(confirm(page).getByRole('button', { name: '저장', exact: true })).toBeFocused();
  });

  test('저장 in the confirmation saves and closes the editor, and Enter is 저장', async ({
    page,
  }) => {
    await editClaude(page);
    await content(page).press('Escape');
    await confirm(page).getByRole('button', { name: '저장', exact: true }).click();
    await expect(confirm(page)).toBeHidden();
    await expect(editor(page)).toBeHidden();
    expect(await readClaude(page)).toBe('@AGENTS.md 편집');

    await row(page, 'CLAUDE.md').dblclick();
    await content(page).fill('엔터');
    await content(page).press('Escape');
    await expect(confirm(page)).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(editor(page)).toBeHidden();
    expect(await readClaude(page)).toBe('엔터');
  });

  test('저장 안 함 drops the changes and closes', async ({ page }) => {
    await editClaude(page);
    await content(page).press('Escape');
    await confirm(page).getByRole('button', { name: '저장 안 함' }).click();
    await expect(confirm(page)).toBeHidden();
    await expect(editor(page)).toBeHidden();
    expect(await readClaude(page)).toBe('@AGENTS.md');
    await expect(row(page, 'CLAUDE.md')).toBeFocused();
  });

  test('취소 and Esc in the confirmation go back to the text with the edits and the cursor', async ({
    page,
  }) => {
    await editClaude(page);
    await content(page).evaluate((field: HTMLTextAreaElement) => {
      field.setSelectionRange(3, 3);
    });
    await editor(page).getByRole('button', { name: '취소' }).click();
    await confirm(page).getByRole('button', { name: '취소' }).click();
    await expect(confirm(page)).toBeHidden();
    await expect(editor(page)).toBeVisible();
    await expect(content(page)).toBeFocused();
    await expect(content(page)).toHaveValue('@AGENTS.md 편집');
    expect(await content(page).evaluate((field: HTMLTextAreaElement) => field.selectionStart)).toBe(
      3,
    );

    // Esc after Esc keeps asking and never closes the editor with the edits.
    for (let round = 0; round < 4; round += 1) {
      await page.keyboard.press('Escape');
      await expect(confirm(page)).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(confirm(page)).toBeHidden();
      await expect(editor(page)).toBeVisible();
      await expect(content(page)).toBeFocused();
    }
    await expect(content(page)).toHaveValue('@AGENTS.md 편집');
    expect(await readClaude(page)).toBe('@AGENTS.md');
  });

  test('Esc while a Korean character is being composed neither asks nor closes', async ({
    page,
  }) => {
    await editClaude(page);
    const composingEscape = (selector: string) =>
      page.locator(selector).evaluate((node) => {
        node.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            isComposing: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
    await composingEscape('#editor-text');
    await expect(confirm(page)).toBeHidden();
    await expect(editor(page)).toBeVisible();

    // Without changes either, a composing Esc does not close the editor.
    await content(page).fill('@AGENTS.md');
    await expect(edited(page)).toBeHidden();
    await composingEscape('#editor-text');
    await expect(editor(page)).toBeVisible();
  });

  test('closing the confirmation hands the text back at once, so a selection made next stays', async ({
    page,
  }) => {
    await editClaude(page);
    // Closes the confirmation the given way and selects all of the text in the
    // same task, then reports the selection after the dialog's close event.
    const closeAndSelect = (how: 'escape' | 'cancel') =>
      page.evaluate(async (way) => {
        const confirmation = document.querySelector<HTMLDialogElement>('#close-confirm');
        const field = document.querySelector<HTMLTextAreaElement>('#editor-text');
        if (!confirmation || !field) throw new Error('no confirmation or text');
        if (way === 'escape') {
          confirmation.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
          );
        } else {
          confirmation.querySelector<HTMLButtonElement>('button[value="cancel"]')?.click();
        }
        const closedAtOnce = !confirmation.open;
        field.select();
        await new Promise((resolve) => setTimeout(resolve, 50));
        return {
          closedAtOnce,
          start: field.selectionStart,
          end: field.selectionEnd,
          length: field.value.length,
        };
      }, how);

    for (const how of ['escape', 'cancel'] as const) {
      // A cursor that is not a selection of all, so putting it back would show.
      await content(page).evaluate((field: HTMLTextAreaElement) => {
        field.setSelectionRange(4, 4);
      });
      await content(page).press('Escape');
      await expect(confirm(page)).toBeVisible();
      const after = await closeAndSelect(how);
      expect(after).toEqual({ closedAtOnce: true, start: 0, end: after.length, length: 13 });
      await expect(confirm(page)).toHaveCount(0);
      await expect(editor(page)).toBeVisible();
      await expect(content(page)).toBeFocused();
    }
  });

  test('an editor the browser closes on its own opens again with the edits, or finishes closing', async ({
    page,
  }) => {
    // A close request the page cannot cancel closes the dialog without the editor's close.
    const browserClose = () =>
      page.locator('#editor').evaluate((node: HTMLDialogElement) => {
        node.close();
      });
    await editClaude(page);
    await content(page).evaluate((field: HTMLTextAreaElement) => {
      field.setSelectionRange(4, 4);
    });
    await browserClose();
    await expect(editor(page)).toBeVisible();
    await expect(content(page)).toBeFocused();
    await expect(content(page)).toHaveValue('@AGENTS.md 편집');
    expect(await placeOf(page)).toMatchObject({ start: 4, end: 4 });
    // It is still a modal dialog, so Esc asks as before.
    await page.keyboard.press('Escape');
    await expect(confirm(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(confirm(page)).toBeHidden();

    await content(page).fill('@AGENTS.md');
    await browserClose();
    await expect(page.locator('#editor')).toHaveCount(0);
    // The same file opens again.
    await row(page, 'CLAUDE.md').dblclick();
    await expect(content(page)).toHaveValue('@AGENTS.md');
  });

  test('a failed save from the confirmation closes only the confirmation and tells why', async ({
    page,
  }) => {
    await editClaude(page);
    await replaceCall(page, 'writeText', failure('modified-on-disk'));
    await content(page).press('Escape');
    await confirm(page).getByRole('button', { name: '저장', exact: true }).click();
    await expect(confirm(page)).toBeHidden();
    await expect(editor(page)).toBeVisible();
    await expect(editor(page).getByRole('alert')).toBeVisible();
    await expect(content(page)).toHaveValue('@AGENTS.md 편집');
    await expect(content(page)).toBeFocused();

    // Typing again brings back the character count.
    await content(page).pressSequentially('!');
    await expect(editor(page).getByRole('alert')).toBeHidden();
    await expect(page.locator('#editor-info')).toHaveText('글자 14개 · ⌘S로 저장');
  });

  test('a failed ⌘S keeps the editor open, and access-denied tells another reason', async ({
    page,
  }) => {
    await editClaude(page);
    await replaceCall(page, 'writeText', failure('modified-on-disk'));
    await page.keyboard.press('Meta+s');
    const changed = await editor(page).getByRole('alert').textContent();

    await replaceCall(page, 'writeText', failure('access-denied'));
    await editor(page).getByRole('button', { name: '저장' }).click();
    await expect(editor(page).getByRole('alert')).not.toHaveText(changed ?? '');
    await expect(editor(page)).toBeVisible();
    await expect(content(page)).toHaveValue('@AGENTS.md 편집');
  });

  test('a failed save from the confirmation keeps the cursor and the scroll', async ({ page }) => {
    await row(page, 'CLAUDE.md').dblclick();
    await content(page).fill(
      Array.from({ length: 200 }, (_, line) => `줄 ${String(line)}`).join('\n'),
    );
    await content(page).evaluate((field: HTMLTextAreaElement) => {
      field.setSelectionRange(500, 504);
      field.scrollTop = 600;
    });
    const before = await placeOf(page);
    expect(before.scrollTop).toBeGreaterThan(0);
    await replaceCall(page, 'writeText', failure('modified-on-disk'));
    await page.keyboard.press('Escape');
    await confirm(page).getByRole('button', { name: '저장', exact: true }).click();
    await expect(editor(page).getByRole('alert')).toHaveText(
      '다른 곳에서 파일이 바뀌어 저장하지 못했어요. 닫은 뒤 다시 열어 주세요.',
    );
    await expect(content(page)).toBeFocused();
    expect(await placeOf(page)).toEqual(before);
  });

  test('a failed ⌘S or 저장 keeps the cursor where it was', async ({ page }) => {
    await editClaude(page);
    await content(page).evaluate((field: HTMLTextAreaElement) => {
      field.setSelectionRange(4, 6);
    });
    await replaceCall(page, 'writeText', failure('access-denied'));
    await page.keyboard.press('Meta+s');
    // On macOS 설정 열기 follows the text.
    await expect(editor(page).getByRole('alert')).toHaveText(
      '이 파일을 저장할 수 있는 권한이 없어요.설정 열기',
    );
    expect(await placeOf(page)).toMatchObject({ start: 4, end: 6 });

    await content(page).evaluate((field: HTMLTextAreaElement) => {
      field.setSelectionRange(2, 2);
    });
    await editor(page).getByRole('button', { name: '저장' }).click();
    await expect(content(page)).toBeFocused();
    expect(await placeOf(page)).toMatchObject({ start: 2, end: 2 });
  });

  test('a save that gives not-found keeps the editor open and does not read the list', async ({
    page,
  }) => {
    await editClaude(page);
    await countListReads(page);
    await replaceCall(page, 'writeText', failure('not-found'));
    await page.keyboard.press('Meta+s');
    await expect(editor(page).getByRole('alert')).toHaveText(
      '파일을 찾을 수 없어 저장하지 못했어요. 옮겨졌거나 삭제됐을 수 있어요.',
    );
    await expect(content(page)).toHaveValue('@AGENTS.md 편집');
    expect(await listReads(page)).toBe(0);
  });

  test('a cancelled save shows nothing and keeps the editor open', async ({ page }) => {
    await editClaude(page);
    await replaceCall(page, 'writeText', failure('cancelled'));
    await page.keyboard.press('Meta+s');
    await expect(page.locator('#editor-info')).toHaveText('글자 13개 · ⌘S로 저장');
    await expect(editor(page).getByRole('alert')).toHaveCount(0);
    await expect(editor(page)).toBeVisible();
    await expect(content(page)).toHaveValue('@AGENTS.md 편집');
  });

  // access-denied adds 설정 열기 on macOS, the mock's OS.
  for (const [code, text, reads, buttons] of [
    ['not-found', '파일을 찾을 수 없어요. 옮겨졌거나 삭제됐을 수 있어요.', 1, ['닫기']],
    ['access-denied', '이 파일을 열 수 있는 권한이 없어요.', 0, ['닫기', '설정 열기']],
    ['temporarily-unavailable', '지금은 이 파일을 열 수 없어요.', 0, ['닫기']],
    ['internal', '파일을 열지 못했어요.', 0, ['닫기']],
  ] as const) {
    test(`does not open the editor and shows a notice titled 열기 when readText gives ${code}`, async ({
      page,
    }) => {
      await replaceCall(page, 'readText', failure(code));
      await countListReads(page);
      await row(page, 'CLAUDE.md').dblclick();
      const notice = page.getByRole('dialog');
      await expect(notice.getByRole('heading', { name: '열기' })).toBeVisible();
      await expect(notice).toContainText(text);
      await expect(notice.getByRole('button')).toHaveText([...buttons]);
      await expect(page.locator('#editor')).toHaveCount(0);
      expect(await listReads(page)).toBe(0);
      await notice.getByRole('button', { name: '닫기' }).click();
      await expect(notice).toBeHidden();
      // Only not-found reads the list again after 닫기.
      await expect.poll(() => listReads(page)).toBe(reads);
    });
  }

  test('does not open the editor and shows nothing when readText is cancelled', async ({
    page,
  }) => {
    await replaceCall(page, 'readText', failure('cancelled'));
    await row(page, 'CLAUDE.md').dblclick();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('#editor')).toHaveCount(0);
  });

  for (const code of ['too-large', 'not-text']) {
    test(`opens quick look without a message when readText gives ${code}`, async ({ page }) => {
      await replaceCall(page, 'readText', failure(code));
      await row(page, 'CLAUDE.md').dblclick();
      await expect(quickLook(page, 'CLAUDE.md')).toBeVisible();
      await expect(page.locator('#editor')).toHaveCount(0);
      await expect(page.getByRole('dialog').filter({ hasText: '닫기' })).toHaveCount(0);
      await expect(page.getByRole('alert')).toHaveCount(0);
      // Quick look still shows the start of the text through files.preview.
      await expect(quickLook(page, 'CLAUDE.md').locator('.doc-text')).toHaveText('@AGENTS.md');
    });
  }
});

test.describe('quick look', () => {
  test('opens and closes with Space, closes with Esc and its button, and follows the selection', async ({
    page,
  }) => {
    await row(page, 'CLAUDE.md').click();
    await page.keyboard.press('Space');
    await expect(quickLook(page, 'CLAUDE.md')).toBeVisible();
    await expect(row(page, 'CLAUDE.md')).toBeFocused();
    await page.keyboard.press('Space');
    await expect(quickLook(page, 'CLAUDE.md')).toBeHidden();

    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowDown');
    await expect(quickLook(page, 'README.md')).toBeVisible();
    await expect(quickLook(page, 'README.md').locator('.doc-text')).toContainText(
      'AI Finder is a local file browser',
    );
    await page.keyboard.press('Escape');
    await expect(page.locator('#quicklook')).toHaveCount(0);

    await page.keyboard.press('Space');
    await page.getByRole('button', { name: '미리보기 닫기' }).click();
    await expect(page.locator('#quicklook')).toHaveCount(0);
  });

  test('shows a folder and a file without a preview as an icon with the kind, size, and date', async ({
    page,
  }) => {
    await row(page, 'docs').click();
    await page.keyboard.press('Space');
    const details = quickLook(page, 'docs').locator('.doc-empty');
    await expect(details.locator('dd')).toHaveText(['폴더', '--', /^2026년 12월 \d+일$/]);
    await expect(details.locator('.preview-name')).toHaveText('docs');
  });

  for (const [name, result] of [
    ['none', { ok: true, value: { kind: 'none' } }],
    ['a failure', failure('access-denied')],
  ] as const) {
    test(`shows only the details when files.preview gives ${name}`, async ({ page }) => {
      await replaceCall(page, 'preview', result);
      await row(page, 'README.md').click();
      await page.keyboard.press('Space');
      const shown = quickLook(page, 'README.md');
      await expect(shown.locator('.doc-empty dd')).toHaveText([
        'Markdown 문서',
        '2KB',
        '2026년 12월 6일',
      ]);
      await expect(shown.locator('.doc-text, img')).toHaveCount(0);
      await expect(page.getByRole('alert')).toHaveCount(0);
    });
  }

  test('shows the thumbnail of an image from files.preview', async ({ page }) => {
    await page
      .getByRole('navigation', { name: '사이드바' })
      .getByRole('button', { name: '홈' })
      .click();
    await page.getByRole('button', { name: '여행 펼치기' }).click();
    await page.getByRole('button', { name: '사진 펼치기' }).click();
    await row(page, '성산일출봉.png').dblclick();
    const image = quickLook(page, '성산일출봉.png').locator('.doc-image img');
    await expect(image).toHaveAttribute('src', /^data:image\/png;base64,/);
    await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(64);
  });
});

test.describe('previews in the column view and the gallery', () => {
  test('show a thumbnail, or only the details when files.preview fails', async ({ page }) => {
    await page
      .getByRole('navigation', { name: '사이드바' })
      .getByRole('button', { name: '홈' })
      .click();
    await row(page, '여행').dblclick();
    await expect(page.locator('#title')).toHaveText('여행');
    await page.getByRole('radio', { name: '계층 보기' }).click();
    await page
      .getByRole('listitem')
      .filter({ hasText: /^항공권 영수증\.pdf/ })
      .click();
    await expect(page.locator('.preview-column .preview-image')).toBeVisible();

    await page.getByRole('radio', { name: '갤러리 보기' }).click();
    await page.getByRole('listitem', { name: '항공권 영수증.pdf', exact: true }).click();
    await expect(page.locator('.stage-art .preview-image')).toBeVisible();

    await replaceCall(page, 'preview', failure('internal'));
    await page.getByRole('listitem', { name: '숙소 주변 맛집.md', exact: true }).click();
    await expect(page.locator('.stage-info .preview-name')).toHaveText(/숙소 주변 맛집\.md/);
    await expect(page.locator('.stage .preview-body, .stage .preview-image')).toHaveCount(0);
    await expect(page.locator('.stage-art .file-icon')).toBeVisible();
  });
});
