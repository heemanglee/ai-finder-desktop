import type { AiFinderApi, AppPlatform } from '../../shared/api';
import { MODEL_FILE_BYTES, type ModelName, type ModelStatus } from '../../shared/assistant';
import type { Result } from '../../shared/result';
import { MockAssistant } from './assistant';
import { MockFiles } from './files';
import { fail, ok } from './result';
import { createSample, type Sample } from './sample';
import { MockSearchScope } from './search-scope';
import type { MockNode } from './tree';

export interface MockApiOptions {
  /** Scan time of a job. Defaults to the prototype's 400 ms. */
  scanMs?: number;
  /** Time per document. Defaults to the prototype's 600 ms. */
  documentMs?: number;
  /** Pause after each answer stage. Defaults to the prototype's 240 ms. */
  stageMs?: number;
  /** Newly included items above this many documents wait for confirmation. Defaults to 2,000. */
  confirmationThreshold?: number;
  /** Documents that cannot be read now, as on a disconnected drive. They are skipped with `temporarily-unavailable`. */
  temporarilyUnavailable?: string[];
  /**
   * Whether the models are installed. Defaults to `ready`. With `missing`
   * (query `models=missing`) the app runs for the first time: nothing is in the
   * search scope yet, and `install` simulates the download.
   */
  models?: 'ready' | 'missing';
  /** The download stops once at 40% (query `download=fail`), and `install` again resumes it. */
  downloadFails?: boolean;
  /** The OS the renderer sees. Defaults to `darwin`, the OS of the reference images. */
  platform?: AppPlatform;
  /**
   * How long `folderSummary` takes to answer, as on a drive whose cache is
   * empty (query `summary=slow`: 3,000 ms). A newer request ends the one
   * before it with `cancelled`, as main does. Defaults to 0: no timer.
   */
  summaryDelayMs?: number;
  /**
   * Names of items that the OS blocks, with everything below them (query
   * `denied=<이름>`): the calls that read them fail with `access-denied`.
   */
  denied?: string[];
  /**
   * Names of items that cannot be read now, with everything below them, as on
   * a disconnected drive (query `unavailable=<이름>`): the calls that read them
   * fail with `temporarily-unavailable`.
   */
  unavailable?: string[];
}

/**
 * A `window.aiFinder` without main: the prototype's sample folders, suggested
 * questions, answers, and search scope jobs, with the prototype's timings. It
 * follows the same contract as the IPC API in ../api.ts, so the renderer cannot
 * tell them apart. Times come from `Date` and `setTimeout`, so a fixed clock
 * (Playwright `page.clock`, Vitest fake timers) gives the same result every run.
 */
export function createMockApi(options: MockApiOptions = {}): AiFinderApi {
  const sample = createSample();
  const { tree } = sample;
  const scope = new MockSearchScope(
    tree,
    sample.trashId,
    // A first run has included nothing yet.
    options.models === 'missing' ? [] : [sample.includedId],
    {
      scanMs: options.scanMs ?? 400,
      documentMs: options.documentMs ?? 600,
      confirmationThreshold: options.confirmationThreshold ?? 2000,
    },
    new Set(options.temporarilyUnavailable),
  );
  const files = new MockFiles(tree, scope, sample.trashId);
  const trashPath = tree.pathOf(sample.trashId);
  const models = createModels(options.models ?? 'ready', options.downloadFails ?? false);
  const assistant = new MockAssistant(tree, scope, sample.trashId, options.stageMs ?? 240, () =>
    models.ready(),
  );

  const folderAt = <T>(path: string, read: (folder: MockNode) => T): Result<T> => {
    const folder = tree.find(path);
    if (!folder?.folder) return fail('not-found', `No folder at ${path}.`, path);
    return ok(read(folder));
  };
  const itemStatesOf = (paths: string[]) =>
    ok(
      Object.fromEntries(
        paths.map((path) => {
          const node = tree.find(path);
          return [path, node ? scope.itemState(node) : null];
        }),
      ),
    );

  // Every call resolves without a timer, as an IPC reply would, so a paused clock does not hold it.
  const resolve = <T>(result: Result<T>) => Promise.resolve(result);
  /**
   * Runs a call that reads the item at `path`, unless the item or a folder above
   * it is named in `denied` or `unavailable` (preload API "mock preload와 시나리오
   * 쿼리"). The name nearest the top decides, as in the prototype's `accessProblem`.
   */
  const denied = new Set(options.denied);
  const unavailable = new Set(options.unavailable);
  const reading = <T>(path: string, read: () => Result<T>): Result<T> => {
    const node = tree.find(path);
    for (const item of node ? tree.ancestors(node.id) : []) {
      if (denied.has(item.name)) return fail('access-denied', `${path} is blocked.`, path);
      if (unavailable.has(item.name)) {
        return fail('temporarily-unavailable', `${path} cannot be read now.`, path);
      }
    }
    return read();
  };
  const summaries = createSummaryReplies(options.summaryDelayMs ?? 0);

  return {
    platform: options.platform ?? 'darwin',
    files: {
      sidebarPlaces: () =>
        resolve(
          ok(
            sample.places.flatMap(({ section, role, id }) => {
              const node = tree.get(id);
              return node ? [{ section, name: node.name, path: tree.pathOf(id), role }] : [];
            }),
          ),
        ),
      startFolder: () => resolve(ok(startFolderOf(sample))),
      listFolder: (path) => resolve(reading(path, () => files.listFolder(path))),
      // Nothing changes the sample folders from outside the app, so no change event ever comes.
      watchFolder: () => resolve(ok(null)),
      onFolderChanged: () => () => undefined,
      readText: (path) => resolve(reading(path, () => files.readText(path))),
      writeText: (file) => resolve(files.writeText(file)),
      preview: (path) => resolve(reading(path, () => files.preview(path))),
      copy: (request) => resolve(files.copy(request)),
      move: (request) => resolve(files.move(request)),
      rename: (path, newName) => resolve(files.rename(path, newName)),
      createFolder: (parentPath, name) => resolve(files.createFolder(parentPath, name)),
      trash: (paths) => resolve(files.trash(paths)),
      openWithDefaultApp: (path) => resolve(files.openWithDefaultApp(path)),
    },
    searchScope: {
      // Like main, `include` and `refresh` need the embedding model before they make a job.
      // `include` checks the input first, then the model, then the item (preload API
      // "검색 대상 작업 전 모델 확인").
      include: (path) => {
        if (path === trashPath || path.startsWith(`${trashPath}/`)) {
          return resolve(fail('invalid-input', 'Items in the trash cannot be included.', path));
        }
        if (!models.embeddingReady()) return resolve(modelMissing());
        return resolve(reading(path, () => scope.include(path)));
      },
      exclude: (path) => resolve(scope.exclude(path)),
      refresh: () => resolve(models.embeddingReady() ? scope.refresh() : modelMissing()),
      cancelJob: (jobId) => resolve(scope.cancelJob(jobId)),
      confirmJob: (jobId) => resolve(scope.confirmJob(jobId)),
      jobs: () => resolve(ok(scope.listJobs())),
      includedItems: () => resolve(ok(scope.includedItems())),
      itemStates: (paths) => resolve(itemStatesOf(paths)),
      onEvent: (listener) => scope.onEvent(listener),
    },
    assistant: {
      ask: (request) => resolve(assistant.ask(request)),
      onEvent: (listener) => assistant.onEvent(listener),
      suggestedQuestions: (folderPath) =>
        resolve(folderAt(folderPath, (folder) => assistant.suggestedQuestions(folder))),
      folderSummary: (folderPath) =>
        summaries.answer(
          reading(folderPath, () =>
            folderAt(folderPath, (folder): string | null => assistant.folderSummary(folder)),
          ),
        ),
      conversations: () => resolve(ok(assistant.conversations())),
      conversation: (id) => resolve(assistant.conversation(id)),
    },
    models: {
      status: () => resolve(ok(models.status())),
      // Starting, already running, and done are all `ok`, as in main.
      install: () => {
        models.install();
        return resolve(ok(null));
      },
      onStatus: (listener) => models.onStatus(listener),
    },
    system: {
      // There is no System Settings to open in the browser, so the call just succeeds, as on macOS.
      openAccessSettings: () =>
        resolve(
          options.platform === 'win32'
            ? fail('invalid-input', 'Windows has no Full Disk Access settings.')
            : ok(null),
        ),
    },
  };
}

/**
 * Replies to `folderSummary`. The sentence is made when it is asked, and with
 * a delay it comes that much later. A newer request ends the one waiting
 * before it with `cancelled` at once (preload API "폴더 요약", 동작 3).
 */
function createSummaryReplies(delayMs: number) {
  let waiting: (() => void) | undefined;
  return {
    answer(result: Result<string | null>): Promise<Result<string | null>> {
      waiting?.();
      waiting = undefined;
      if (delayMs <= 0) return Promise.resolve(result);
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          waiting = undefined;
          resolve(result);
        }, delayMs);
        waiting = () => {
          clearTimeout(timer);
          resolve(fail('cancelled', 'A newer folderSummary request replaced this one.'));
        };
      });
    },
  };
}

const modelMissing = () => fail('model-not-installed', 'The embedding model is not installed.');

/**
 * `ai-finder`, followed by node so a rename keeps it. Once it has gone to the
 * trash, the home folder, as main falls back to home for a folder that is gone.
 */
function startFolderOf({ tree, startId, homeId, trashId }: Sample): string {
  const start = tree.get(startId);
  return start && !tree.within(startId, trashId) ? tree.pathOf(startId) : tree.pathOf(homeId);
}

/**
 * Model status, and a download simulation like the prototype's `installModels`
 * and `tickModels` (preload API "mock preload와 시나리오 쿼리"). The two models
 * download one after the other, embedding first, as main does. With
 * `downloadFails` the download stops once at 40% (`interrupted`), and the next
 * `install` resumes from the bytes received.
 */
function createModels(initial: 'ready' | 'missing', downloadFails: boolean) {
  // Both model files together, counted in steps of 1% every 100 ms (the prototype's
  // `MODEL_TICK_MS` and `MODEL_TICK_BYTES`), so the download ends in 10 s.
  const MODELS_TOTAL = MODEL_FILE_BYTES.embedding + MODEL_FILE_BYTES.answer;
  const DOWNLOAD_TICK_MS = 100;
  const DOWNLOAD_TICK_BYTES = Math.ceil(MODELS_TOTAL / 100);
  let received = initial === 'ready' ? MODELS_TOTAL : 0;
  let phase: 'idle' | 'downloading' | 'interrupted' = 'idle';
  let failOnce = downloadFails;
  const listeners = new Set<(status: Record<ModelName, ModelStatus>) => void>();

  /** One model's status from the bytes received for both, in download order. */
  const statusOf = (name: ModelName, before: number): ModelStatus => {
    const totalBytes = MODEL_FILE_BYTES[name];
    const mine = Math.min(Math.max(received - before, 0), totalBytes);
    if (mine === totalBytes) return { state: 'ready', totalBytes };
    // The answer model waits until the embedding model is done.
    if (phase === 'idle' || (before > 0 && received <= before)) {
      return { state: 'missing', totalBytes };
    }
    return {
      state: phase === 'interrupted' ? 'interrupted' : 'downloading',
      receivedBytes: mine,
      totalBytes,
    };
  };
  const status = (): Record<ModelName, ModelStatus> => ({
    embedding: statusOf('embedding', 0),
    answer: statusOf('answer', MODEL_FILE_BYTES.embedding),
  });
  const notify = () => {
    for (const listener of [...listeners]) listener(status());
  };
  const tick = () => {
    setTimeout(() => {
      received = Math.min(MODELS_TOTAL, received + DOWNLOAD_TICK_BYTES);
      if (failOnce && received >= MODELS_TOTAL * 0.4) {
        failOnce = false;
        phase = 'interrupted';
      } else if (received >= MODELS_TOTAL) {
        phase = 'idle';
      } else {
        tick();
      }
      notify();
    }, DOWNLOAD_TICK_MS);
  };

  return {
    ready: () => received >= MODELS_TOTAL,
    embeddingReady: () => received >= MODEL_FILE_BYTES.embedding,
    status,
    /** Starts or resumes the download. Nothing happens while it runs or once it is done. */
    install() {
      if (received >= MODELS_TOTAL || phase === 'downloading') return;
      phase = 'downloading';
      tick();
      notify();
    },
    onStatus(listener: (status: Record<ModelName, ModelStatus>) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
