// Process boundaries of the Electron app. A violation may still build,
// but fails at runtime or breaks the renderer's security boundary.
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'renderer-only-shared',
      comment:
        'The renderer reaches main only through the preload API. It may import src/shared but not main, preload, or workers.',
      severity: 'error',
      from: { path: '^src/renderer' },
      to: { path: '^src/(main|preload|workers)' },
    },
    {
      name: 'renderer-no-node',
      comment: 'The renderer runs in a sandboxed browser context without Node modules such as fs.',
      severity: 'error',
      from: { path: '^src/renderer' },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'preload-not-main-or-renderer',
      comment:
        'The preload script exposes the API and forwards IPC. It does not contain main or renderer code.',
      severity: 'error',
      from: { path: '^src/preload' },
      to: { path: '^src/(main|renderer|workers)' },
    },
    {
      name: 'preload-only-electron',
      comment:
        'A sandboxed preload script can require only electron, and electron-vite leaves other packages out of the preload bundle. Nothing the preload reaches, including the mock preload, may use another package such as zod.',
      severity: 'error',
      from: { path: '^src/preload' },
      to: { path: 'node_modules', pathNot: 'node_modules/electron/', reachable: true },
    },
    {
      name: 'main-not-renderer',
      severity: 'error',
      from: { path: '^src/main' },
      to: { path: '^src/(renderer|preload)' },
    },
    {
      name: 'worker-isolated',
      comment: 'The indexing worker runs in its own process and talks to main through messages.',
      severity: 'error',
      from: { path: '^src/workers' },
      to: { path: '^src/(main|preload|renderer)' },
    },
    {
      name: 'shared-standalone',
      comment:
        'Shared types and validation are imported by every process, so they import none of them.',
      severity: 'error',
      from: { path: '^src/shared' },
      to: { path: '^src/(main|preload|renderer|workers)' },
    },
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
  },
};
