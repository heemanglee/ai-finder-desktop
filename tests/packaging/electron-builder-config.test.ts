import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import config, { FOLDER_USAGE_DESCRIPTIONS, NATIVE_MODULES } from '../../electron-builder.config';

const { scripts } = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../../package.json'), 'utf8'),
) as { scripts: Record<string, string> };
// A Windows checkout ends lines with CRLF, so the line ends are made the same first.
const packageWorkflow = readFileSync(
  resolve(import.meta.dirname, '../../.github/workflows/package.yml'),
  'utf8',
).replaceAll('\r\n', '\n');

describe('installer configuration (AIF-41)', () => {
  it('builds a macOS ARM64 dmg and a Windows x64 nsis installer', () => {
    expect(config.mac?.target).toEqual([{ target: 'dmg', arch: ['arm64'] }]);
    expect(config.win?.target).toEqual([{ target: 'nsis', arch: ['x64'] }]);
  });

  it('signs the macOS app ad hoc only, and nothing is notarized, signed on Windows, or published', () => {
    expect(config.mac?.identity).toBe('-');
    expect(config.mac?.notarize).toBe(false);
    expect(config.win?.signtoolOptions).toBeUndefined();
    expect(config.win?.azureSignOptions).toBeUndefined();
    expect(config.publish).toBeNull();
    expect(scripts.package).toContain('--publish never');
  });

  it('builds the installers only when run by hand, and signs the macOS app even then', () => {
    const triggers = /^on:\n((?: {2}.*\n)+)/m.exec(packageWorkflow)?.[1];
    expect(triggers).toBe('  workflow_dispatch:\n');
    // electron-builder skips macOS signing for builds it takes as part of a pull request.
    expect(packageWorkflow).toContain(
      "CSC_FOR_PULL_REQUEST: ${{ runner.os == 'macOS' && 'true' || 'false' }}",
    );
  });

  it('builds the installer from the checked build, which leaves out the mock preload', () => {
    expect(scripts.package).toMatch(/^npm run build:check && electron-builder /);
  });

  it('keeps the three native modules and their binaries outside app.asar', () => {
    expect(config.asar).toBe(true);
    expect(config.asarUnpack).toEqual(NATIVE_MODULES);
    for (const module of ['better-sqlite3', 'sqlite-vec-', 'node-llama-cpp', '@node-llama-cpp']) {
      expect(NATIVE_MODULES.some((glob) => glob.startsWith(`node_modules/${module}`))).toBe(true);
    }
  });

  it('ships no model file and no CUDA build of llama.cpp', () => {
    expect(config.files).toContain('!**/*.gguf');
    expect(config.files).toContain('!node_modules/@node-llama-cpp/*-cuda*/**');
  });

  it('explains access to the Desktop, Documents, and Downloads folders in Info.plist', () => {
    expect(config.mac?.extendInfo).toEqual(FOLDER_USAGE_DESCRIPTIONS);
    expect(Object.keys(FOLDER_USAGE_DESCRIPTIONS).sort()).toEqual([
      'NSDesktopFolderUsageDescription',
      'NSDocumentsFolderUsageDescription',
      'NSDownloadsFolderUsageDescription',
    ]);
    for (const text of Object.values(FOLDER_USAGE_DESCRIPTIONS)) {
      expect(text).toContain('검색 대상');
      expect(text).not.toContain('인덱싱');
    }
  });
});
