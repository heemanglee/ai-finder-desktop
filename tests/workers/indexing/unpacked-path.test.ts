import { describe, expect, it } from 'vitest';
import { unpackedPath } from '../../../src/workers/indexing/unpacked-path';

describe('the unpacked path of a native library in the installed app', () => {
  it('points a path inside app.asar to app.asar.unpacked on macOS', () => {
    expect(
      unpackedPath(
        '/Applications/AI Finder.app/Contents/Resources/app.asar/node_modules/sqlite-vec-darwin-arm64/vec0.dylib',
      ),
    ).toBe(
      '/Applications/AI Finder.app/Contents/Resources/app.asar.unpacked/node_modules/sqlite-vec-darwin-arm64/vec0.dylib',
    );
  });

  it('points a path inside app.asar to app.asar.unpacked on Windows', () => {
    expect(
      unpackedPath(
        'C:\\Users\\a\\AppData\\Local\\Programs\\ai-finder-desktop\\resources\\app.asar\\node_modules\\sqlite-vec-windows-x64\\vec0.dll',
      ),
    ).toBe(
      'C:\\Users\\a\\AppData\\Local\\Programs\\ai-finder-desktop\\resources\\app.asar.unpacked\\node_modules\\sqlite-vec-windows-x64\\vec0.dll',
    );
  });

  it('leaves paths outside an archive and already unpacked paths unchanged', () => {
    const development = '/work/desktop/node_modules/sqlite-vec-darwin-arm64/vec0.dylib';
    const unpacked = '/app/resources/app.asar.unpacked/node_modules/sqlite-vec-linux-x64/vec0.so';
    expect(unpackedPath(development)).toBe(development);
    expect(unpackedPath(unpacked)).toBe(unpacked);
  });
});
