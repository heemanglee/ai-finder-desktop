// Runs the prototype's visual reference tests (docs/prototypes/finder/visual) against the
// renderer dev server, as described in SCREEN-CONTRACT.md "검증 절차".
//
//   npm run visual                    starts the renderer dev server and runs every state
//   npm run visual -- -g "01"         passes the remaining arguments to Playwright
//   TARGET_URL=http://... npm run visual   uses a server that is already running
//
// AIF_VISUAL_DIR points to the visual folder when this repository is not checked out
// as desktop/ inside the ai-finder project. MAX_DIFF_RATIO and PIXEL_THRESHOLD default to
// the starting tolerances in SCREEN-CONTRACT.md. Failed states leave expected, actual, and
// diff images in the visual folder's test-results/.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const visualDir = resolve(
  process.env.AIF_VISUAL_DIR ?? resolve(root, '../docs/prototypes/finder/visual'),
);
const port = process.env.RENDERER_PORT ?? '5173';
const startServer = !process.env.TARGET_URL;
const targetUrl = process.env.TARGET_URL ?? `http://127.0.0.1:${port}/`;
const isWindows = process.platform === 'win32';

if (!existsSync(resolve(visualDir, 'prototype.spec.mjs'))) {
  console.error(
    `Visual tests not found in ${visualDir}. Set AIF_VISUAL_DIR to docs/prototypes/finder/visual.`,
  );
  process.exit(1);
}
if (!existsSync(resolve(visualDir, 'node_modules/@playwright/test'))) {
  console.error(`Run "npm install" in ${visualDir} first.`);
  process.exit(1);
}

let server;
if (startServer) {
  server = spawn('npm', ['run', 'dev:renderer'], {
    cwd: root,
    env: { ...process.env, RENDERER_PORT: port },
    stdio: ['ignore', 'inherit', 'inherit'],
    shell: isWindows,
    // A separate process group lets us stop Vite together with the npm process.
    detached: !isWindows,
  });
  await waitForServer(targetUrl, 30_000);
}

const code = await new Promise((resolveCode) => {
  const check = spawn('npm', ['run', 'check', '--', ...process.argv.slice(2)], {
    cwd: visualDir,
    env: {
      ...process.env,
      TARGET_URL: targetUrl,
      MAX_DIFF_RATIO: process.env.MAX_DIFF_RATIO ?? '0.01',
      PIXEL_THRESHOLD: process.env.PIXEL_THRESHOLD ?? '0.1',
    },
    stdio: 'inherit',
    shell: isWindows,
  });
  check.on('exit', (exitCode) => resolveCode(exitCode ?? 1));
});

stopServer();
process.exit(code);

async function waitForServer(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (server.exitCode !== null)
      throw new Error('The renderer dev server exited before it was ready.');
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((wait) => setTimeout(wait, 250));
  }
  stopServer();
  throw new Error(`The renderer dev server did not respond at ${url} within ${timeoutMs} ms.`);
}

function stopServer() {
  if (!server || server.exitCode !== null) return;
  if (isWindows) spawn('taskkill', ['/pid', String(server.pid), '/t', '/f']);
  else process.kill(-server.pid, 'SIGTERM');
}
