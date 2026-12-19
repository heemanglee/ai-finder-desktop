import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ModelInstaller,
  type ModelInstallerOptions,
  type ModelStatuses,
} from '../../../src/main/models/model-installer';
import type { ModelSource } from '../../../src/main/models/sources';

const EMBEDDING = randomBytes(96 * 1024);
const ANSWER = randomBytes(160 * 1024);

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

/**
 * What the fake server does with one request for a file: serve it as a real
 * server would (honouring `Range`), or misbehave in one of the ways a network
 * can.
 */
type Behaviour =
  | 'serve'
  /** Sends the first `bytes` of the requested range, then drops the connection. */
  | { cut: number }
  /** Sends the first `bytes`, then sends nothing more and keeps the connection open. */
  | { stall: number }
  /** Ignores `Range` and sends the whole file with 200. */
  | 'ignore-range'
  /** Sends other bytes of the right length. */
  | 'corrupt'
  | { status: number };

interface Request {
  file: string;
  range: string | undefined;
}

/** A local HTTP server for the two model files, so no test downloads from the internet. */
class FakeServer {
  readonly requests: Request[] = [];
  /** Behaviours used in order, one per request; `serve` after they run out. */
  readonly plan: Behaviour[] = [];
  private server!: Server;
  private readonly open = new Set<ServerResponse>();

  async start(): Promise<string> {
    this.server = createServer((request, response) => {
      this.handle(request, response);
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${String((this.server.address() as AddressInfo).port)}`;
  }

  async stop(): Promise<void> {
    for (const response of this.open) response.destroy();
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }

  private handle(request: IncomingMessage, response: ServerResponse) {
    const file = request.url?.slice(1) ?? '';
    const range = request.headers.range;
    this.requests.push({ file, range });
    const body = file === 'embedding' ? EMBEDDING : file === 'answer' ? ANSWER : null;
    if (!body) {
      response.writeHead(404).end();
      return;
    }
    const behaviour = this.plan.shift() ?? 'serve';
    if (typeof behaviour === 'object' && 'status' in behaviour) {
      response.writeHead(behaviour.status).end();
      return;
    }
    if (behaviour === 'corrupt') {
      response.writeHead(200, { 'Content-Length': body.length }).end(randomBytes(body.length));
      return;
    }

    const start =
      behaviour !== 'ignore-range' && range ? Number(/bytes=(\d+)-/.exec(range)?.[1]) : 0;
    if (start >= body.length) {
      response.writeHead(416, { 'Content-Range': `bytes */${String(body.length)}` }).end();
      return;
    }
    const rest = body.subarray(start);
    response.writeHead(start > 0 ? 206 : 200, {
      'Content-Length': rest.length,
      ...(start > 0
        ? {
            'Content-Range': `bytes ${String(start)}-${String(body.length - 1)}/${String(body.length)}`,
          }
        : {}),
    });
    if (typeof behaviour === 'object' && 'cut' in behaviour) {
      response.write(rest.subarray(0, behaviour.cut), () => {
        // Drop the connection the way a lost network does, mid-body.
        setTimeout(() => request.socket.destroy(), 20);
      });
      return;
    }
    if (typeof behaviour === 'object' && 'stall' in behaviour) {
      this.open.add(response);
      response.write(rest.subarray(0, behaviour.stall));
      return;
    }
    response.end(rest);
  }
}

describe('ModelInstaller', () => {
  let folder: string;
  let server: FakeServer;
  let base: string;
  const installers: ModelInstaller[] = [];

  const sources = (): ModelSource[] => [
    {
      name: 'embedding',
      fileName: 'embedding.gguf',
      url: `${base}/embedding`,
      sha256: sha256(EMBEDDING),
      size: EMBEDDING.length,
    },
    {
      name: 'answer',
      fileName: 'answer.gguf',
      url: `${base}/answer`,
      sha256: sha256(ANSWER),
      size: ANSWER.length,
    },
  ];

  function installer(options: Partial<ModelInstallerOptions> = {}) {
    const logs: string[] = [];
    const statuses: ModelStatuses[] = [];
    const made = new ModelInstaller({
      folder: join(folder, 'models'),
      sources: sources(),
      fetch: (url, init) => fetch(url, init),
      progressIntervalMs: 0,
      log: (message) => logs.push(message),
      ...options,
    });
    made.onStatus((status) => statuses.push(status));
    installers.push(made);
    return { installer: made, logs, statuses };
  }

  const states = (status: ModelStatuses) => [status.embedding.state, status.answer.state];

  async function statusOf(made: ModelInstaller): Promise<ModelStatuses> {
    const result = await made.status();
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  }

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'aif-models-'));
    server = new FakeServer();
    base = await server.start();
  });

  afterEach(async () => {
    await server.stop();
    await Promise.all(installers.splice(0).map((each) => each.settled()));
    await rm(folder, { recursive: true, force: true });
  });

  it('reports both models missing with their sizes before anything is downloaded', async () => {
    const { installer: made } = installer();
    await expect(made.status()).resolves.toEqual({
      ok: true,
      value: {
        embedding: { state: 'missing', totalBytes: EMBEDDING.length },
        answer: { state: 'missing', totalBytes: ANSWER.length },
      },
    });
    await expect(made.allReady()).resolves.toBe(false);
  });

  it('downloads and verifies both models, embedding first, and saves them under their names', async () => {
    const { installer: made, statuses } = installer();
    await expect(made.install()).resolves.toEqual({ ok: true, value: null });
    await made.settled();

    expect(server.requests.map((request) => request.file)).toEqual(['embedding', 'answer']);
    expect(await readFile(join(folder, 'models', 'embedding.gguf'))).toEqual(EMBEDDING);
    expect(await readFile(join(folder, 'models', 'answer.gguf'))).toEqual(ANSWER);
    expect(existsSync(join(folder, 'models', 'embedding.gguf.part'))).toBe(false);
    expect(await statusOf(made)).toEqual({
      embedding: { state: 'ready', totalBytes: EMBEDDING.length },
      answer: { state: 'ready', totalBytes: ANSWER.length },
    });
    await expect(made.allReady()).resolves.toBe(true);

    // Progress went up while downloading, and the last event has both ready.
    const embeddingProgress = statuses
      .map((status) => status.embedding)
      .flatMap((status) => (status.state === 'downloading' ? [status.receivedBytes] : []));
    expect(embeddingProgress.length).toBeGreaterThan(1);
    expect(embeddingProgress).toEqual([...embeddingProgress].sort((a, b) => a - b));
    expect(states(statuses.at(-1) ?? ({} as ModelStatuses))).toEqual(['ready', 'ready']);
  });

  it('turns interrupted when the network drops, and a retry resumes from the bytes it has and completes', async () => {
    const { installer: made, statuses, logs } = installer();
    server.plan.push({ cut: 40 * 1024 });

    await made.install();
    await made.settled();
    const stopped = await statusOf(made);
    expect(stopped.embedding).toMatchObject({ state: 'interrupted', totalBytes: EMBEDDING.length });
    const received =
      stopped.embedding.state === 'interrupted' ? stopped.embedding.receivedBytes : 0;
    expect(received).toBeGreaterThan(0);
    expect(received).toBeLessThan(EMBEDDING.length);
    // The answer model did not start: the same network problem would stop it too.
    expect(stopped.answer).toEqual({ state: 'missing', totalBytes: ANSWER.length });
    expect(statuses.some((status) => status.embedding.state === 'interrupted')).toBe(true);
    expect(logs.join('\n')).toMatch(/embedding: downloading stopped/);

    await expect(made.install()).resolves.toEqual({ ok: true, value: null });
    await made.settled();
    expect(server.requests[1]).toEqual({ file: 'embedding', range: `bytes=${String(received)}-` });
    expect(await readFile(join(folder, 'models', 'embedding.gguf'))).toEqual(EMBEDDING);
    expect(states(await statusOf(made))).toEqual(['ready', 'ready']);
  });

  it('turns interrupted when nothing arrives for the idle time', async () => {
    const { installer: made } = installer({ idleTimeoutMs: 150 });
    server.plan.push({ stall: 10 * 1024 });
    await made.install();
    await made.settled();
    expect(await statusOf(made)).toMatchObject({
      embedding: { state: 'interrupted', receivedBytes: 10 * 1024 },
    });
  });

  it('turns interrupted when the server answers with an error', async () => {
    const { installer: made } = installer();
    server.plan.push({ status: 503 });
    await made.install();
    await made.settled();
    expect(await statusOf(made)).toMatchObject({
      embedding: { state: 'interrupted', receivedBytes: 0 },
    });
  });

  it('turns interrupted when the address cannot be reached at all', async () => {
    const { installer: made } = installer({
      fetch: () => Promise.reject(new TypeError('fetch failed')),
    });
    await expect(made.install()).resolves.toEqual({ ok: true, value: null });
    await made.settled();
    expect(await statusOf(made)).toMatchObject({
      embedding: { state: 'interrupted', receivedBytes: 0 },
      answer: { state: 'missing' },
    });
  });

  it('deletes a file whose SHA-256 differs, reports verify-failed, and starts it over on the next install', async () => {
    const { installer: made, logs } = installer();
    server.plan.push('corrupt');
    await made.install();
    await made.settled();

    const failed = await statusOf(made);
    expect(failed.embedding).toEqual({ state: 'verify-failed', totalBytes: EMBEDDING.length });
    expect(existsSync(join(folder, 'models', 'embedding.gguf'))).toBe(false);
    expect(existsSync(join(folder, 'models', 'embedding.gguf.part'))).toBe(false);
    expect(logs.join('\n')).toMatch(/SHA-256/);
    // Verification failing is not a network problem, so the next model still downloads.
    expect(failed.answer.state).toBe('ready');

    await made.install();
    await made.settled();
    expect(server.requests.at(-1)).toEqual({ file: 'embedding', range: undefined });
    expect(states(await statusOf(made))).toEqual(['ready', 'ready']);
  });

  it('starts over when the server ignores the range', async () => {
    const { installer: made } = installer();
    server.plan.push({ cut: 30 * 1024 }, 'ignore-range');
    await made.install();
    await made.settled();
    await made.install();
    await made.settled();
    expect(await readFile(join(folder, 'models', 'embedding.gguf'))).toEqual(EMBEDDING);
    expect(states(await statusOf(made))).toEqual(['ready', 'ready']);
  });

  it('reports a download left by an earlier run as interrupted, and resumes it', async () => {
    const first = installer().installer;
    server.plan.push({ cut: 50 * 1024 });
    await first.install();
    await first.settled();

    // The app quits and opens again: a new installer reads only the files.
    const { installer: next } = installer();
    const status = await statusOf(next);
    expect(status.embedding.state).toBe('interrupted');
    const received = status.embedding.state === 'interrupted' ? status.embedding.receivedBytes : 0;
    expect(received).toBeGreaterThan(0);

    await next.install();
    await next.settled();
    expect(server.requests.at(-2)).toEqual({
      file: 'embedding',
      range: `bytes=${String(received)}-`,
    });
    expect(states(await statusOf(next))).toEqual(['ready', 'ready']);
  });

  it('verifies a file that arrived whole before the app quit without downloading it again', async () => {
    const { installer: made } = installer();
    await made.install(); // makes the folder
    await made.settled();
    await rm(join(folder, 'models', 'embedding.gguf'));
    await writeFile(join(folder, 'models', 'embedding.gguf.part'), EMBEDDING);
    const before = server.requests.length;

    await made.install();
    await made.settled();
    // The server has nothing after the last byte, so no body was downloaded.
    expect(server.requests.slice(before)).toEqual([]);
    expect(states(await statusOf(made))).toEqual(['ready', 'ready']);
  });

  it('answers ok without downloading when every model is ready, and while a download runs', async () => {
    const { installer: made } = installer({ idleTimeoutMs: 200 });
    server.plan.push({ stall: 1024 });
    await made.install();
    // Already downloading: ok, and no second download starts.
    await expect(made.install()).resolves.toEqual({ ok: true, value: null });
    await made.settled();
    expect(server.requests).toHaveLength(1);

    await made.install();
    await made.settled();
    const requests = server.requests.length;
    await expect(made.install()).resolves.toEqual({ ok: true, value: null });
    await made.settled();
    expect(server.requests).toHaveLength(requests);
  });

  it('fails install with internal when the model folder cannot be made', async () => {
    await writeFile(join(folder, 'models'), 'a file where the folder should be');
    const { installer: made } = installer();
    const result = await made.install();
    expect(result).toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(server.requests).toEqual([]);
  });

  it('counts a model ready only once its verified file is in place', async () => {
    const { installer: made } = installer();
    server.plan.push({ cut: 10 * 1024 });
    await made.install();
    await made.settled();
    await expect(made.isReady('embedding')).resolves.toBe(false);
    await made.install();
    await made.settled();
    await expect(made.isReady('embedding')).resolves.toBe(true);
    await expect(made.isReady('answer')).resolves.toBe(true);
  });
});
