import type { Configuration } from 'electron-builder';

// Installers for MVP 1: a macOS ARM64 dmg and a Windows x64 nsis installer, each built on
// a runner of its own OS by .github/workflows/package.yml (`npm run package`), so the
// native modules below are never built on one OS for another. The MVP specification,
// "설치본 서명과 만드는 곳", records why the installers are not signed or notarized.

/**
 * Native modules and their platform binaries. They stay outside app.asar because
 * the operating system loads them from a real file path: Node addons (`*.node`),
 * the sqlite-vec SQLite extension, and node-llama-cpp's llama.cpp libraries.
 */
export const NATIVE_MODULES = [
  'node_modules/better-sqlite3/prebuilds/**',
  'node_modules/sqlite-vec-*/**',
  'node_modules/node-llama-cpp/bins/**',
  'node_modules/node-llama-cpp/llama/localBuilds/**',
  'node_modules/@node-llama-cpp/**',
  // Optional canvas backend that pdfjs-dist loads in Node.
  'node_modules/@napi-rs/**',
  '**/*.node',
];

/**
 * Shown by macOS when the app first opens one of these folders, for example from
 * the sidebar places (AIF-16). Screen text says "검색 대상", never "인덱싱".
 */
export const FOLDER_USAGE_DESCRIPTIONS = {
  NSDesktopFolderUsageDescription:
    'AI Finder가 데스크탑 폴더의 파일을 보여 주고, 검색 대상에 포함한 문서를 찾을 수 있게 하려면 접근 권한이 필요합니다.',
  NSDocumentsFolderUsageDescription:
    'AI Finder가 문서 폴더의 파일을 보여 주고, 검색 대상에 포함한 문서를 찾을 수 있게 하려면 접근 권한이 필요합니다.',
  NSDownloadsFolderUsageDescription:
    'AI Finder가 다운로드 폴더의 파일을 보여 주고, 검색 대상에 포함한 문서를 찾을 수 있게 하려면 접근 권한이 필요합니다.',
};

const config: Configuration = {
  appId: 'app.aifinder.desktop',
  productName: 'AI Finder',
  directories: { output: 'dist' },
  // `npm run package` builds out/ first with `npm run build:check`, which also checks
  // that the shipped preload and renderer contain no mock preload code.
  files: [
    'out/**',
    'package.json',
    // Sources and binaries of other platforms. better-sqlite3 loads its N-API prebuild
    // for the running platform; the SQLite sources are for building it.
    '!node_modules/better-sqlite3/{deps,src,build}/**',
    '!node_modules/better-sqlite3/prebuilds/**',
    'node_modules/better-sqlite3/prebuilds/${platform}-${arch}.node',
    // llama.cpp sources for building node-llama-cpp from scratch. The app uses the
    // prebuilt binaries in @node-llama-cpp/* instead.
    '!node_modules/node-llama-cpp/llama/gitRelease.bundle',
    // Windows runs llama.cpp with Vulkan or the CPU (MVP specification, "모델과 실행
    // 방식"). The CUDA builds add several hundred MB.
    '!node_modules/@node-llama-cpp/*-cuda*/**',
    // Models are downloaded on first use, never shipped.
    '!**/*.gguf',
  ],
  asar: true,
  asarUnpack: NATIVE_MODULES,
  // better-sqlite3 and node-llama-cpp ship prebuilt N-API binaries and sqlite-vec is a
  // SQLite extension, so nothing needs to be rebuilt for Electron.
  npmRebuild: false,
  publish: null,
  mac: {
    target: [{ target: 'dmg', arch: ['arm64'] }],
    category: 'public.app-category.productivity',
    // Ad-hoc signature only: Apple Silicon does not run an app without any signature,
    // and a Developer ID certificate and notarization come with external distribution.
    identity: '-',
    // The hardened runtime is needed only for notarization. With an ad-hoc signature it
    // would reject the unpacked native libraries, which carry no Team ID.
    hardenedRuntime: false,
    notarize: false,
    extendInfo: FOLDER_USAGE_DESCRIPTIONS,
  },
  dmg: { artifactName: '${productName}-${version}-mac-${arch}.${ext}' },
  win: {
    // No code signing certificate is configured, so the installer and the app are not
    // signed and SmartScreen warns on first launch.
    target: [{ target: 'nsis', arch: ['x64'] }],
  },
  nsis: { artifactName: '${productName}-Setup-${version}-win-${arch}.${ext}' },
};

export default config;
