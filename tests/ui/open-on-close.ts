import type { Page } from '@playwright/test';

/**
 * Waits for the open `dialog#dialog` to lose its `open` attribute and then,
 * before its close event (a later task), opens 이름 변경 on the row `name` the
 * way a quick right-click would (AIF-77). The dialog is closed by the test with
 * a real key press or click after this returns. `window.__after` resolves, 100ms
 * later, to whether a new dialog opened, the title on screen, and the value of
 * the number `window[counter]` the test counts its calls in.
 */
export async function openRenameOnClose(page: Page, name: string, counter: string) {
  await page.evaluate(
    ({ row, count }) => {
      const first = document.querySelector<HTMLDialogElement>('dialog#dialog');
      if (!first) throw new Error('no dialog');
      const state = window as unknown as Record<string, unknown>;
      state.__after = new Promise((resolve, reject) => {
        const observer = new MutationObserver(() => {
          if (first.open) return;
          observer.disconnect();
          const settle = async () => {
            for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
          };
          const run = async () => {
            const target = [...document.querySelectorAll('tr')].find(
              (tr) => tr.querySelector('.label')?.textContent === row,
            );
            if (!target) throw new Error(`no ${row} row`);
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
            const opened = document.querySelector('dialog#dialog') !== first;
            await new Promise((done) => setTimeout(done, 100));
            const shown = document.querySelector<HTMLDialogElement>('dialog#dialog');
            return {
              opened,
              shown: shown?.open ? shown.querySelector('h2')?.textContent : null,
              count: state[count],
            };
          };
          run().then(resolve, reject);
        });
        observer.observe(first, { attributes: true, attributeFilter: ['open'] });
      });
    },
    { row: name, count: counter },
  );
}

/** What `openRenameOnClose` saw. */
export function afterClose(page: Page) {
  return page.evaluate(() => (window as unknown as { __after: Promise<unknown> }).__after);
}
