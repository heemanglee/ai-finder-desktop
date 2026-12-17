import { describe, expect, it, vi } from 'vitest';
import { keepAppInBackground, windowHiddenForTests } from '../../src/main/test-window';

describe('windowHiddenForTests', () => {
  it('hides the window only when AIF_TEST_HIDE_WINDOW is 1', () => {
    expect(windowHiddenForTests({ AIF_TEST_HIDE_WINDOW: '1' })).toBe(true);
    expect(windowHiddenForTests({})).toBe(false);
    expect(windowHiddenForTests({ AIF_TEST_HIDE_WINDOW: '0' })).toBe(false);
    expect(windowHiddenForTests({ AIF_TEST_HIDE_WINDOW: '' })).toBe(false);
  });
});

describe('keepAppInBackground', () => {
  it('makes the macOS app an accessory app without a Dock icon', () => {
    const app = { setActivationPolicy: vi.fn(), dock: { hide: vi.fn() } };

    keepAppInBackground(app, 'darwin');

    expect(app.setActivationPolicy).toHaveBeenCalledWith('accessory');
    expect(app.dock.hide).toHaveBeenCalled();
  });

  it('changes nothing on Windows', () => {
    const app = { setActivationPolicy: vi.fn(), dock: { hide: vi.fn() } };

    keepAppInBackground(app, 'win32');

    expect(app.setActivationPolicy).not.toHaveBeenCalled();
    expect(app.dock.hide).not.toHaveBeenCalled();
  });
});
