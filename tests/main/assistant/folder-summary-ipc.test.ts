import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FolderScanOptions } from '../../../src/main/assistant/folder-summary';
import {
  type FolderSummaryIpcMainLike,
  registerFolderSummaryIpc,
  type SummarySenderLike,
} from '../../../src/main/assistant/folder-summary-ipc';
import { IPC } from '../../../src/shared/ipc-channels';
import type { Result } from '../../../src/shared/result';
import { removeFolder, tempFolder } from '../files/helpers';

type Handler = (event: { sender: SummarySenderLike }, ...args: unknown[]) => Promise<unknown>;

function fakeSender(id: number) {
  let destroyed: (() => void) | undefined;
  const sender: SummarySenderLike = {
    id,
    once(_event, listener) {
      destroyed = listener;
    },
  };
  return { sender, close: () => destroyed?.() };
}

function register(
  summarize?: (path: string, options: FolderScanOptions) => Promise<Result<string>>,
) {
  let handler: Handler | undefined;
  const ipcMain: FolderSummaryIpcMainLike = {
    handle(channel, listener) {
      if (channel === IPC.assistant.folderSummary) handler = listener as Handler;
    },
  };
  registerFolderSummaryIpc(ipcMain, summarize);
  if (!handler) throw new Error('No handler for assistant:folderSummary');
  return handler;
}

/** A summary that ends only when its signal aborts or the test finishes it. */
function controlledSummaries() {
  const calls: {
    path: string;
    signal: AbortSignal | undefined;
    finish: (value: string) => void;
  }[] = [];
  const summarize = (path: string, options: FolderScanOptions) =>
    new Promise<Result<string>>((resolve) => {
      calls.push({
        path,
        signal: options.signal,
        finish: (value) => {
          resolve({ ok: true, value });
        },
      });
    });
  return { calls, summarize };
}

describe('registerFolderSummaryIpc', () => {
  let root: string;

  beforeEach(async () => {
    root = await tempFolder();
  });

  afterEach(async () => {
    await removeFolder(root);
  });

  it('returns the sentence for the folder, made again on every request', async () => {
    const handler = register();
    const { sender } = fakeSender(1);

    expect(await handler({ sender }, root)).toEqual({ ok: true, value: '빈 폴더예요.' });
    await writeFile(join(root, 'a.pdf'), 'x');
    expect(await handler({ sender }, root)).toMatchObject({
      ok: true,
      value: expect.stringMatching(/^PDF 파일이 있어요\. /) as unknown,
    });
  });

  it('rejects a relative path or a non-string with invalid-input', async () => {
    const handler = register();
    const { sender } = fakeSender(1);

    expect(await handler({ sender }, 'relative')).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    expect(await handler({ sender }, 42)).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
  });

  it('stops the earlier scan of the same window and resolves it with cancelled', async () => {
    const { calls, summarize } = controlledSummaries();
    const handler = register(summarize);
    const { sender } = fakeSender(1);

    const first = handler({ sender }, join(root, 'a'));
    const second = handler({ sender }, join(root, 'b'));

    expect(await first).toMatchObject({
      ok: false,
      error: { code: 'cancelled', path: join(root, 'a') },
    });
    expect(calls[0]?.signal?.aborted).toBe(true);
    expect(calls[1]?.signal?.aborted).toBe(false);
    calls[1]?.finish('두 번째');
    expect(await second).toEqual({ ok: true, value: '두 번째' });
  });

  it('keeps the scans of different windows apart', async () => {
    const { calls, summarize } = controlledSummaries();
    const handler = register(summarize);

    const one = handler({ sender: fakeSender(1).sender }, join(root, 'a'));
    const two = handler({ sender: fakeSender(2).sender }, join(root, 'b'));
    calls[0]?.finish('하나');
    calls[1]?.finish('둘');

    expect(await one).toEqual({ ok: true, value: '하나' });
    expect(await two).toEqual({ ok: true, value: '둘' });
  });

  it('stops the scan when its window closes', async () => {
    const { calls, summarize } = controlledSummaries();
    const handler = register(summarize);
    const { sender, close } = fakeSender(1);

    const pending = handler({ sender }, root);
    close();

    expect(calls[0]?.signal?.aborted).toBe(true);
    expect(await pending).toMatchObject({ ok: false, error: { code: 'cancelled' } });
  });

  it('turns an unexpected error into internal', async () => {
    const handler = register(() => Promise.reject(new Error('boom')));
    expect(await handler({ sender: fakeSender(1).sender }, root)).toMatchObject({
      ok: false,
      error: { code: 'internal', message: 'boom' },
    });
  });
});
