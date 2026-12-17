import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createWindowOptions, WINDOWS_TITLE_BAR_OVERLAY } from '../../src/main/window-options';

const largeScreen = { width: 1920, height: 1055 };

describe('createWindowOptions', () => {
  it('opens a 1280 × 800 window that cannot shrink below 960 × 600', () => {
    const options = createWindowOptions('darwin', '/app/preload/index.cjs', largeScreen);

    expect(options).toMatchObject({ width: 1280, height: 800, minWidth: 960, minHeight: 600 });
  });

  it('fits the first window into a smaller work area', () => {
    // A 1080p Windows laptop at 150% leaves about 1280 × 672 above the taskbar.
    const options = createWindowOptions('win32', 'C:\\app\\preload\\index.cjs', {
      width: 1280,
      height: 672,
    });

    expect(options).toMatchObject({ width: 1280, height: 672 });
    expect(
      createWindowOptions('darwin', '/app/preload/index.cjs', { width: 1152.5, height: 700.5 }),
    ).toMatchObject({ width: 1152, height: 700 });
  });

  it('keeps the minimum size when the work area is smaller still', () => {
    const options = createWindowOptions('darwin', '/app/preload/index.cjs', {
      width: 800,
      height: 560,
    });

    expect(options).toMatchObject({ width: 960, height: 600 });
  });

  it('keeps the traffic-light buttons inside the toolbar row on macOS', () => {
    const options = createWindowOptions('darwin', '/app/preload/index.cjs', largeScreen);

    expect(options.titleBarStyle).toBe('hiddenInset');
    expect(options.titleBarOverlay).toBeUndefined();
  });

  it('hides the title bar on Windows and draws the window buttons over the toolbar', () => {
    const options = createWindowOptions('win32', 'C:\\app\\preload\\index.cjs', largeScreen);

    expect(options.titleBarStyle).toBe('hidden');
    // As tall as the toolbar, on the toolbar background, with the primary text color.
    expect(options.titleBarOverlay).toEqual({
      color: '#ffffff',
      symbolColor: '#1d1d1f',
      height: 52,
    });
  });

  it('takes the window button colors and height from the renderer tokens', () => {
    const tokens = readFileSync(
      new URL('../../src/renderer/styles/tokens.css', import.meta.url),
      'utf8',
    );
    const token = (name: string) => new RegExp(`${name}:\\s*([^;]+);`).exec(tokens)?.[1];

    expect(WINDOWS_TITLE_BAR_OVERLAY).toEqual({
      color: token('--color-window-bg'),
      symbolColor: token('--color-text'),
      height: Number.parseInt(token('--toolbar-height') ?? '', 10),
    });
  });

  it('isolates and sandboxes the renderer', () => {
    const { webPreferences } = createWindowOptions('darwin', '/app/preload/index.cjs', largeScreen);

    expect(webPreferences).toMatchObject({
      preload: '/app/preload/index.cjs',
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    });
  });

  it('keeps timers and rendering at full speed in a window hidden for tests', () => {
    const shown = createWindowOptions('darwin', '/app/preload/index.cjs', largeScreen);
    const hidden = createWindowOptions('darwin', '/app/preload/index.cjs', largeScreen, true);

    expect(shown.show).toBe(false);
    expect(shown.webPreferences?.backgroundThrottling).toBeUndefined();
    expect(hidden.show).toBe(false);
    expect(hidden.webPreferences?.backgroundThrottling).toBe(false);
  });
});
