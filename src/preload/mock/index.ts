import type { AiFinderApi, AppPlatform } from '../../shared/api';
import type { ModelName, ModelStatus } from '../../shared/assistant';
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
  /** Whether the models are installed. Defaults to `ready`. */
  models?: 'ready' | 'missing';
  /** The OS the renderer sees. Defaults to `darwin`, the OS of the reference images. */
  platform?: AppPlatform;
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
    [sample.includedId],
    {
      scanMs: options.scanMs ?? 400,
      documentMs: options.documentMs ?? 600,
      confirmationThreshold: options.confirmationThreshold ?? 2000,
    },
    new Set(options.temporarilyUnavailable),
  );
  const files = new MockFiles(tree, scope, sample.trashId);
  const models = createModels(options.models ?? 'ready');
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
      listFolder: (path) => resolve(files.listFolder(path)),
      // Nothing changes the sample folders from outside the app, so no change event ever comes.
      watchFolder: () => resolve(ok(null)),
      onFolderChanged: () => () => undefined,
      readText: (path) => resolve(files.readText(path)),
      writeText: (file) => resolve(files.writeText(file)),
      preview: (path) => resolve(files.preview(path)),
      copy: (request) => resolve(files.copy(request)),
      move: (request) => resolve(files.move(request)),
      rename: (path, newName) => resolve(files.rename(path, newName)),
      createFolder: (parentPath, name) => resolve(files.createFolder(parentPath, name)),
      trash: (paths) => resolve(files.trash(paths)),
      openWithDefaultApp: (path) => resolve(files.openWithDefaultApp(path)),
    },
    searchScope: {
      // Like main, `include` and `refresh` need the embedding model before they make a job.
      include: (path) => resolve(models.embeddingReady() ? scope.include(path) : modelMissing()),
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
        resolve(folderAt(folderPath, (folder): string | null => assistant.folderSummary(folder))),
      conversations: () => resolve(ok(assistant.conversations())),
      conversation: (id) => resolve(assistant.conversation(id)),
    },
    models: {
      status: () => resolve(ok(models.status())),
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

const modelMissing = () => fail('model-not-installed', 'The embedding model is not installed.');

/**
 * `ai-finder`, followed by node so a rename keeps it. Once it has gone to the
 * trash, the home folder, as main falls back to home for a folder that is gone.
 */
function startFolderOf({ tree, startId, homeId, trashId }: Sample): string {
  const start = tree.get(startId);
  return start && !tree.within(startId, trashId) ? tree.pathOf(startId) : tree.pathOf(homeId);
}

/** File sizes of the models main downloads (MVP spec, "모델 출처"). */
const MODEL_BYTES: Record<ModelName, number> = { embedding: 634_554_272, answer: 3_032_091_584 };

/** Model status. Installing finishes at once: the mock has nothing to download. */
function createModels(initial: 'ready' | 'missing') {
  const all = (state: 'ready' | 'missing'): Record<ModelName, ModelStatus> => ({
    embedding: { state, totalBytes: MODEL_BYTES.embedding },
    answer: { state, totalBytes: MODEL_BYTES.answer },
  });
  let status = all(initial);
  const listeners = new Set<(status: Record<ModelName, ModelStatus>) => void>();
  return {
    ready: () => status.embedding.state === 'ready' && status.answer.state === 'ready',
    embeddingReady: () => status.embedding.state === 'ready',
    status: () => structuredClone(status),
    install() {
      status = all('ready');
      for (const listener of [...listeners]) listener(structuredClone(status));
    },
    onStatus(listener: (status: Record<ModelName, ModelStatus>) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
