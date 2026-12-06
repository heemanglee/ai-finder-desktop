import { describe, expect, it } from 'vitest';
import { createWindowOptions } from '../../src/main/window-options';

describe('createWindowOptions', () => {
  it('opens a 1280 × 800 window with the toolbar-integrated title bar on macOS', () => {
    const options = createWindowOptions('darwin', '/app/preload/index.cjs');

    expect(options.width).toBe(1280);
    expect(options.height).toBe(800);
    expect(options.titleBarStyle).toBe('hiddenInset');
  });

  it('keeps the default title bar on Windows', () => {
    const options = createWindowOptions('win32', 'C:\\app\\preload\\index.cjs');

    expect(options.titleBarStyle).toBeUndefined();
  });

  it('isolates and sandboxes the renderer', () => {
    const { webPreferences } = createWindowOptions('darwin', '/app/preload/index.cjs');

    expect(webPreferences).toMatchObject({
      preload: '/app/preload/index.cjs',
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    });
  });
});
