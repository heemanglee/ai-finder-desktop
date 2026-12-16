// Checks of an installed app built by `npm run package` (AIF-41). Set AIF_APP_EXECUTABLE
// to the installed app's executable. With AIF_MODEL_PATH set to the KURE-v1 GGUF file,
// the search scope job runs to the end; without it, a stand-in model file makes the
// worker load node-llama-cpp's native library and fail only when reading the model.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import type { AiFinderApi } from '../../src/shared/api';
import type { IndexEvent } from '../../src/shared/search-scope';

const executable = process.env.AIF_APP_EXECUTABLE ?? '';
const modelPath = process.env.AIF_MODEL_PATH;
const isMac = process.platform === 'darwin';
const DOCUMENTS = ['회의록.md', '여행 계획.txt', '예산.md'];

test.skip(!executable, 'Set AIF_APP_EXECUTABLE to the installed app executable.');

/** The app's resources folder, which holds app.asar and app.asar.unpacked. */
function resourcesDir(): string {
  return isMac ? join(dirname(executable), '../Resources') : join(dirname(executable), 'resources');
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' });
}

let workDir = '';
let userData = '';
let docs = '';

test.beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'aif-package-'));
  userData = join(workDir, 'user-data');
  docs = join(workDir, 'docs');
  mkdirSync(join(userData, 'models'), { recursive: true });
  mkdirSync(docs);
  DOCUMENTS.forEach((name, i) => {
    writeFileSync(
      join(docs, name),
      `# 문서 ${String(i)}\n\n분기 예산 회의에서 일정을 다시 정했다.`,
    );
  });
});

test.afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
});

async function launch() {
  const app = await electron.launch({
    executablePath: executable,
    env: { ...process.env, AIF_USER_DATA_DIR: userData },
  });
  const window = await app.firstWindow();
  await window.waitForLoadState('domcontentloaded');
  return { app, window };
}

test('the installed app lists a real folder through the IPC preload, not the mock', async () => {
  const { app, window } = await launch();
  try {
    const listing = await window.evaluate(
      (path) => (window as unknown as { aiFinder: AiFinderApi }).aiFinder.files.listFolder(path),
      docs,
    );
    expect(listing.ok, JSON.stringify(listing)).toBe(true);
    if (!listing.ok) return;
    expect(listing.value.entries.map((entry) => entry.name).sort()).toEqual([...DOCUMENTS].sort());
  } finally {
    await app.close();
  }
});

test('the installed app loads better-sqlite3, sqlite-vec, and node-llama-cpp in a search scope job', async () => {
  const installed = join(userData, 'models', 'KURE-v1-Q8_0.gguf');
  if (modelPath) {
    try {
      symlinkSync(modelPath, installed);
    } catch {
      // Windows allows symbolic links only in developer mode.
      copyFileSync(modelPath, installed);
    }
  } else {
    writeFileSync(installed, 'not a GGUF model');
  }

  const { app, window } = await launch();
  try {
    const events = await window.evaluate(async (path) => {
      const api = (window as unknown as { aiFinder: AiFinderApi }).aiFinder;
      const seen: IndexEvent[] = [];
      const done = new Promise<void>((resolve) => {
        api.searchScope.onEvent((event) => {
          seen.push(event);
          if (['published', 'cancelled', 'failed'].includes(event.type)) resolve();
        });
      });
      const started = await api.searchScope.include(path);
      if (!started.ok) throw new Error(started.error.message);
      await done;
      return seen;
    }, docs);
    const types = events.map((event) => event.type);
    const last = events.at(-1);
    console.log(JSON.stringify({ model: Boolean(modelPath), types, last }));

    // The worker opened the index with better-sqlite3 and sqlite-vec, and scanned the folder.
    expect(events.find((event) => event.type === 'scan-finished')).toMatchObject({
      total: DOCUMENTS.length,
    });
    expect(types).toContain('document-started');
    if (modelPath) {
      expect(last?.type, JSON.stringify(last)).toBe('published');
      expect(types.filter((type) => type === 'document-finished')).toHaveLength(DOCUMENTS.length);
    } else {
      // node-llama-cpp loaded its native library, then rejected the stand-in model file.
      // A missing native library fails earlier with a binary or dlopen error instead.
      expect(last?.type, JSON.stringify(last)).toBe('failed');
      const message = last?.type === 'failed' ? last.message : '';
      expect(message).toMatch(/gguf|magic/i);
      expect(message).not.toMatch(/binar|dlopen|cannot find module|not found/i);
    }
  } finally {
    await app.close();
  }
});

test('native modules are outside app.asar and no model file is bundled', () => {
  const unpacked = join(resourcesDir(), 'app.asar.unpacked/node_modules');
  const os = isMac ? 'darwin' : 'windows';
  const extension = isMac ? 'dylib' : 'dll';
  expect(existsSync(join(resourcesDir(), 'app.asar'))).toBe(true);
  expect(
    existsSync(join(unpacked, `better-sqlite3/prebuilds/${process.platform}-${process.arch}.node`)),
  ).toBe(true);
  expect(existsSync(join(unpacked, `sqlite-vec-${os}-${process.arch}/vec0.${extension}`))).toBe(
    true,
  );
  const llamaPackages = readdirSync(join(unpacked, '@node-llama-cpp'));
  expect(llamaPackages.length).toBeGreaterThan(0);
  expect(llamaPackages.filter((name) => name.includes('cuda'))).toEqual([]);

  const appDir = isMac ? join(dirname(executable), '../..') : dirname(executable);
  expect(filesUnder(appDir).filter((path) => path.endsWith('.gguf'))).toEqual([]);
});

test('Info.plist explains access to the Desktop, Documents, and Downloads folders', () => {
  test.skip(!isMac, 'Info.plist exists only in the macOS app.');
  const plist = JSON.parse(
    execFileSync(
      'plutil',
      ['-convert', 'json', '-o', '-', join(dirname(executable), '../Info.plist')],
      {
        encoding: 'utf8',
      },
    ),
  ) as Record<string, unknown>;
  for (const key of [
    'NSDesktopFolderUsageDescription',
    'NSDocumentsFolderUsageDescription',
    'NSDownloadsFolderUsageDescription',
  ]) {
    expect(plist[key], key).toEqual(expect.stringContaining('검색 대상'));
    expect(plist[key], key).not.toEqual(expect.stringContaining('인덱싱'));
  }
});

test('the macOS app carries a complete ad-hoc signature', () => {
  test.skip(!isMac, 'Only the macOS app is signed (ad hoc).');
  // electron-builder skips signing when it thinks the build is part of a pull request.
  // The app then keeps only the linker's signature on the main executable: Identifier
  // "Electron", Info.plist not bound, and the strict check fails. macOS reports such an
  // app as damaged, and "Open Anyway" cannot open it.
  const app = join(dirname(executable), '../..');
  const verify = spawnSync('codesign', ['--verify', '--deep', '--strict', app], {
    encoding: 'utf8',
  });
  expect(verify.status, verify.stderr).toBe(0);

  // `codesign -dv` writes the signature details to standard error.
  const details = spawnSync('codesign', ['-dv', app], { encoding: 'utf8' });
  expect(details.status, details.stderr).toBe(0);
  expect(details.stderr).toMatch(/^Signature=adhoc$/m);
  expect(details.stderr).toMatch(/^Identifier=app\.aifinder\.desktop$/m);
  expect(details.stderr).toMatch(/^Info\.plist entries=\d+$/m);
  expect(details.stderr).not.toContain('Info.plist=not bound');
});
