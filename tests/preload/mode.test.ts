import { afterEach, describe, expect, it, vi } from 'vitest';
import { parsePreloadMode } from '../../src/preload/mode';
import { mockPreload } from '../../vite.renderer.config';

describe('AIF_PRELOAD', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('chooses the IPC API unless it is set to mock', () => {
    expect(parsePreloadMode(undefined)).toBe('ipc');
    expect(parsePreloadMode('')).toBe('ipc');
    expect(parsePreloadMode('ipc')).toBe('ipc');
    expect(parsePreloadMode('mock')).toBe('mock');
    expect(() => parsePreloadMode('real')).toThrow('AIF_PRELOAD must be "ipc" or "mock"');
  });

  it.each([
    [undefined, '"ipc"'],
    ['mock', '"mock"'],
  ])('builds the Electron preload with AIF_PRELOAD=%s as %s', async (setting, built) => {
    if (setting !== undefined) vi.stubEnv('AIF_PRELOAD', setting);
    else vi.stubEnv('AIF_PRELOAD', undefined);

    const { default: config } = await import('../../electron.vite.config');

    expect(config).toMatchObject({ preload: { define: { __AIF_PRELOAD__: built } } });
  });

  it('loads the mock preload before the renderer in the browser-only dev server', () => {
    const plugin = mockPreload();
    const transform = plugin.transformIndexHtml;
    if (typeof transform !== 'function') throw new Error('transformIndexHtml is not a function.');

    expect(plugin.apply).toBe('serve');
    expect(transform.call({} as never, '', {} as never)).toEqual([
      expect.objectContaining({
        tag: 'script',
        injectTo: 'head',
        attrs: {
          type: 'module',
          src: expect.stringMatching(/^\/@fs\/.*src\/preload\/mock\/browser\.ts$/) as unknown,
        },
      }),
    ]);
  });
});
