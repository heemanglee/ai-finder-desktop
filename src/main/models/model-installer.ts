import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, rename, rm, stat, truncate } from 'node:fs/promises';
import { join } from 'node:path';
import type { ModelName, ModelStatus } from '../../shared/assistant';
import type { Result } from '../../shared/result';
import type { ModelSource } from './sources';

/** The part of `fetch` the installer uses, so tests can serve files from a local server. */
export type FetchLike = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<Response>;

export type ModelStatuses = Record<ModelName, ModelStatus>;

export interface ModelInstallerOptions {
  /** The app's model folder, `<userData>/models`. */
  folder: string;
  sources: readonly ModelSource[];
  fetch: FetchLike;
  /** A download that receives nothing for this long counts as interrupted. Defaults to 30 s. */
  idleTimeoutMs?: number;
  /** Progress while downloading is sent at most this often. Defaults to 250 ms. */
  progressIntervalMs?: number;
  /** Where the reason a download stopped goes. Defaults to `console.error`. */
  log?: (message: string) => void;
}

/** A download that ended before the whole file arrived. */
class Interrupted extends Error {}

/**
 * Downloads, resumes, and verifies the model files (preload API, "모델 설치
 * 상태와 설정 열기").
 *
 * A file is downloaded to `<name>.part` and renamed to its final name only
 * after its SHA-256 matches, so a file under the final name has been verified
 * and the worker never loads a partial one. A `.part` file left behind (the
 * network dropped, the disk filled up, or the app quit) is reported as
 * `interrupted`, and the next `install` asks the server for the rest with an
 * HTTP `Range` request. A file that does not match is deleted and reported as
 * `verify-failed` until the next `install`, which starts it over.
 *
 * Models download one after another. When one is interrupted the rest are not
 * started, since the same network or disk problem would stop them too.
 */
export class ModelInstaller {
  private readonly listeners = new Set<(status: ModelStatuses) => void>();
  /** States known only while the app runs: downloading, and the failures of this run. */
  private readonly session = new Map<ModelName, ModelStatus>();
  private running: Promise<void> | null = null;
  private readonly idleTimeoutMs: number;
  private readonly progressIntervalMs: number;
  private readonly log: (message: string) => void;

  constructor(private readonly options: ModelInstallerOptions) {
    this.idleTimeoutMs = options.idleTimeoutMs ?? 30_000;
    this.progressIntervalMs = options.progressIntervalMs ?? 250;
    this.log =
      options.log ??
      ((message) => {
        console.error(message);
      });
  }

  /** The state of every model. Fails only with `internal`. */
  async status(): Promise<Result<ModelStatuses>> {
    try {
      return { ok: true, value: await this.read() };
    } catch (error) {
      return { ok: false, error: { code: 'internal', message: messageOf(error) } };
    }
  }

  /** Whether the model's verified file is in the model folder. */
  async isReady(name: ModelName): Promise<boolean> {
    const source = this.options.sources.find((each) => each.name === name);
    return source !== undefined && (await exists(this.finalPath(source)));
  }

  /** Whether every model is ready, as `ask` requires. */
  async allReady(): Promise<boolean> {
    const ready = await Promise.all(
      this.options.sources.map((source) => this.isReady(source.name)),
    );
    return ready.every(Boolean);
  }

  /**
   * Starts downloading every model that is not ready, and returns once it has
   * started. Fails with `internal` only when it cannot start.
   */
  async install(): Promise<Result<null>> {
    if (this.running) return { ok: true, value: null };
    let pending: ModelSource[];
    try {
      await mkdir(this.options.folder, { recursive: true });
      pending = [];
      for (const source of this.options.sources)
        if (!(await exists(this.finalPath(source)))) pending.push(source);
    } catch (error) {
      return { ok: false, error: { code: 'internal', message: messageOf(error) } };
    }
    if (pending.length === 0) return { ok: true, value: null };

    this.running = this.downloadAll(pending).finally(() => {
      this.running = null;
    });
    return { ok: true, value: null };
  }

  /** Resolves when the downloads started by `install` have ended. For tests and shutdown. */
  async settled(): Promise<void> {
    await this.running;
  }

  onStatus(listener: (status: ModelStatuses) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private async downloadAll(pending: ModelSource[]): Promise<void> {
    for (const source of pending) {
      const outcome = await this.downloadOne(source);
      if (outcome === 'interrupted') return;
    }
  }

  private async downloadOne(source: ModelSource): Promise<ModelStatus['state']> {
    const part = this.partPath(source);
    // A verify-failed file was deleted, so it starts over like a missing one.
    let received = await sizeOf(part);
    if (received > source.size) {
      await truncate(part, 0);
      received = 0;
    }
    await this.change(source, {
      state: 'downloading',
      receivedBytes: received,
      totalBytes: source.size,
    });

    try {
      if (received < source.size) await this.receive(source, received);
      await this.change(source, {
        state: 'downloading',
        receivedBytes: source.size,
        totalBytes: source.size,
      });
      if ((await sha256Of(part)) !== source.sha256) {
        this.log(`Model ${source.name}: the SHA-256 of the downloaded file did not match.`);
        await rm(part, { force: true });
        await this.change(source, { state: 'verify-failed', totalBytes: source.size });
        return 'verify-failed';
      }
      await rename(part, this.finalPath(source));
      this.session.delete(source.name);
      await this.emit();
      return 'ready';
    } catch (error) {
      this.log(`Model ${source.name}: downloading stopped: ${messageOf(error)}`);
      await this.change(source, {
        state: 'interrupted',
        receivedBytes: await sizeOf(part).catch(() => 0),
        totalBytes: source.size,
      });
      return 'interrupted';
    }
  }

  /** Appends the rest of the file from `from` to the `.part` file. */
  private async receive(source: ModelSource, from: number): Promise<void> {
    const part = this.partPath(source);
    const controller = new AbortController();
    let idle: NodeJS.Timeout | undefined;
    const resetIdle = () => {
      clearTimeout(idle);
      idle = setTimeout(() => {
        controller.abort(new Interrupted(`Nothing arrived for ${String(this.idleTimeoutMs)} ms.`));
      }, this.idleTimeoutMs);
    };

    resetIdle();
    try {
      const response = await this.options.fetch(source.url, {
        headers: from > 0 ? { Range: `bytes=${String(from)}-` } : {},
        signal: controller.signal,
      });
      let received = from;
      if (response.status === 416 && from > 0) {
        // The server has nothing after `from`: the file is complete, and verification decides.
        await response.body?.cancel();
        return;
      }
      if (response.status === 200) {
        // The server ignored the range and sent the whole file, so start over.
        received = 0;
      } else if (response.status !== 206 || rangeStart(response) !== from) {
        await response.body?.cancel();
        throw new Interrupted(`The server answered ${String(response.status)}.`);
      }
      if (!response.body) throw new Interrupted('The response had no body.');

      const file = await open(part, received === 0 ? 'w' : 'a');
      try {
        const reader = response.body.getReader();
        let lastSent = Date.now();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          resetIdle();
          await file.write(value);
          received += value.byteLength;
          if (received > source.size)
            throw new Interrupted('The server sent more than the file size.');
          if (Date.now() - lastSent >= this.progressIntervalMs) {
            lastSent = Date.now();
            await this.change(source, {
              state: 'downloading',
              receivedBytes: received,
              totalBytes: source.size,
            });
          }
        }
      } finally {
        await file.close();
      }
      if (received < source.size)
        throw new Interrupted(`The connection ended after ${String(received)} bytes.`);
    } finally {
      clearTimeout(idle);
    }
  }

  private async change(source: ModelSource, status: ModelStatus): Promise<void> {
    this.session.set(source.name, status);
    await this.emit();
  }

  private async emit(): Promise<void> {
    if (this.listeners.size === 0) return;
    let status: ModelStatuses;
    try {
      status = await this.read();
    } catch (error) {
      this.log(`Model status could not be read: ${messageOf(error)}`);
      return;
    }
    for (const listener of [...this.listeners]) listener(structuredClone(status));
  }

  private async read(): Promise<ModelStatuses> {
    const entries = await Promise.all(
      this.options.sources.map(async (source): Promise<[ModelName, ModelStatus]> => {
        if (await exists(this.finalPath(source)))
          return [source.name, { state: 'ready', totalBytes: source.size }];
        const known = this.session.get(source.name);
        if (known) return [source.name, known];
        // A .part file left from an earlier run is a download that stopped.
        if (await exists(this.partPath(source)))
          return [
            source.name,
            {
              state: 'interrupted',
              receivedBytes: Math.min(await sizeOf(this.partPath(source)), source.size),
              totalBytes: source.size,
            },
          ];
        return [source.name, { state: 'missing', totalBytes: source.size }];
      }),
    );
    return Object.fromEntries(entries) as ModelStatuses;
  }

  private finalPath(source: ModelSource): string {
    return join(this.options.folder, source.fileName);
  }

  private partPath(source: ModelSource): string {
    return join(this.options.folder, `${source.fileName}.part`);
  }
}

/** The first byte of a `206` response, from `Content-Range: bytes <start>-<end>/<size>`. */
function rangeStart(response: Response): number | null {
  const match = /^bytes (\d+)-/.exec(response.headers.get('content-range') ?? '');
  return match ? Number(match[1]) : null;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return false;
    throw error;
  }
}

/** The size of a file, or 0 when there is none. */
async function sizeOf(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return 0;
    throw error;
  }
}

function sha256Of(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => {
        resolve(hash.digest('hex'));
      });
  });
}

function codeOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
