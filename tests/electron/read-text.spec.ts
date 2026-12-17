import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, test } from '@playwright/test';
import type { TextFile } from '../../src/shared/files';
import type { Result } from '../../src/shared/result';

// `files.readText` in the built app, through the preload API: a file with a
// text extension that is not text comes back as `not-text`, which the renderer
// opens in quick look instead of the editor (AIF-58). EUC-KR is decoded by
// Electron's main process, whose table differs from Node's. No model is needed.

let app: ElectronApplication;
let dir: string;

test.beforeAll(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'aif-read-text-e2e-')));
  app = await electron.launch({
    args: [join(import.meta.dirname, '../../out/main/index.js')],
    env: { ...process.env, AIF_USER_DATA_DIR: join(dir, 'data') },
  });
});

test.afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

async function readText(name: string, bytes: number[]): Promise<Result<TextFile>> {
  const path = join(dir, name);
  writeFileSync(path, Uint8Array.from(bytes));
  const page = await app.firstWindow();
  return page.evaluate((target) => window.aiFinder.files.readText(target), path);
}

test('a binary file and a Shift_JIS file with a text extension come back as not-text', async () => {
  const binary = await readText('binary.txt', [0x41, 0xc3, 0x28, 0xff]);
  expect(binary).toMatchObject({ ok: false, error: { code: 'not-text' } });
  // 日本語 in Shift_JIS.
  const shiftJis = await readText('shift-jis.md', [0x93, 0xfa, 0x96, 0x7b, 0x8c, 0xea]);
  expect(shiftJis).toMatchObject({ ok: false, error: { code: 'not-text' } });
});

test('EUC-KR reads, and EUC-KR with 0x80 or a user-defined row comes back as not-text', async () => {
  const korean = await readText('korean.txt', [0xc7, 0xd1, 0xb1, 0xdb]);
  expect(korean).toMatchObject({ ok: true, value: { text: '한글' } });
  for (const [name, bytes] of [
    ['euro.txt', [0xc7, 0xd1, 0x80]],
    ['user-row.txt', [0xc7, 0xd1, 0xc9, 0xa1]],
  ] as const) {
    expect(await readText(name, [...bytes])).toMatchObject({
      ok: false,
      error: { code: 'not-text' },
    });
  }
});
