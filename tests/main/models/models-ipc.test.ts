import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ModelInstaller, type ModelStatuses } from '../../../src/main/models/model-installer';
import { registerModelsIpc } from '../../../src/main/models/models-ipc';
import { IPC } from '../../../src/shared/ipc-channels';

type Handler = (event: unknown, ...args: unknown[]) => unknown;

describe('models calls in main', () => {
  let folder: string | undefined;

  afterEach(async () => {
    if (folder) await rm(folder, { recursive: true, force: true });
  });

  it('answers status and install, and sends every status change to the windows', async () => {
    folder = await mkdtemp(join(tmpdir(), 'aif-models-ipc-'));
    const installer = new ModelInstaller({
      folder: join(folder, 'models'),
      sources: [
        { name: 'embedding', fileName: 'e.gguf', url: 'http://unused/e', sha256: 'x', size: 10 },
        { name: 'answer', fileName: 'a.gguf', url: 'http://unused/a', sha256: 'x', size: 20 },
      ],
      fetch: () => Promise.reject(new TypeError('fetch failed')),
      log: () => undefined,
    });
    const handlers = new Map<string, Handler>();
    const sent: [string, ModelStatuses][] = [];
    registerModelsIpc(
      { handle: (channel, listener) => void handlers.set(channel, listener) },
      installer,
      (channel, payload) => sent.push([channel, payload]),
    );
    expect([...handlers.keys()].sort()).toEqual([IPC.models.install, IPC.models.status].sort());

    await expect(handlers.get(IPC.models.status)?.({})).resolves.toEqual({
      ok: true,
      value: {
        embedding: { state: 'missing', totalBytes: 10 },
        answer: { state: 'missing', totalBytes: 20 },
      },
    });
    await expect(handlers.get(IPC.models.install)?.({})).resolves.toEqual({
      ok: true,
      value: null,
    });
    await installer.settled();
    expect(sent.map(([channel]) => channel)).toEqual(sent.map(() => IPC.models.statusChanged));
    expect(sent.map(([, status]) => status.embedding.state)).toEqual([
      'downloading',
      'interrupted',
    ]);
  });
});
