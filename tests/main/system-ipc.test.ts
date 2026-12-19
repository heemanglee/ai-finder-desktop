import { describe, expect, it } from 'vitest';
import { FULL_DISK_ACCESS_URL, registerSystemIpc } from '../../src/main/system-ipc';
import { IPC } from '../../src/shared/ipc-channels';

type Handler = (event: unknown, ...args: unknown[]) => unknown;

function setup(platform: NodeJS.Platform, openExternal: (url: string) => Promise<void>) {
  const handlers = new Map<string, Handler>();
  registerSystemIpc(
    { handle: (channel, listener) => void handlers.set(channel, listener) },
    platform,
    openExternal,
  );
  return () => Promise.resolve(handlers.get(IPC.system.openAccessSettings)?.({}));
}

describe('system.openAccessSettings in main', () => {
  it('opens the Full Disk Access page of System Settings on macOS', async () => {
    const opened: string[] = [];
    const open = setup('darwin', (url) => {
      opened.push(url);
      return Promise.resolve();
    });
    await expect(open()).resolves.toEqual({ ok: true, value: null });
    expect(opened).toEqual([
      'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
    ]);
    expect(FULL_DISK_ACCESS_URL).toBe(opened[0]);
  });

  it('fails with internal when the page cannot be opened', async () => {
    const open = setup('darwin', () => Promise.reject(new Error('No application knows the URL.')));
    await expect(open()).resolves.toEqual({
      ok: false,
      error: { code: 'internal', message: 'No application knows the URL.' },
    });
  });

  it('fails with invalid-input on Windows without opening anything', async () => {
    const opened: string[] = [];
    const open = setup('win32', (url) => {
      opened.push(url);
      return Promise.resolve();
    });
    await expect(open()).resolves.toMatchObject({ ok: false, error: { code: 'invalid-input' } });
    expect(opened).toEqual([]);
  });
});
