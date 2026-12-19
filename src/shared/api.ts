import type {
  AnswerEvent,
  AskRequest,
  AskStarted,
  Conversation,
  ConversationSummary,
  ModelName,
  ModelStatus,
} from './assistant';
import type {
  FileEntry,
  FilePreview,
  FolderChange,
  FolderListing,
  SidebarPlace,
  TextFile,
  TransferRequest,
} from './files';
import type { Result } from './result';
import type { IncludedItem, IndexEvent, IndexJob, ItemSearchState } from './search-scope';

/** Stops listening to an event. */
export type Unsubscribe = () => void;

/** The OS the app runs on. Every OS other than Windows counts as macOS. */
export type AppPlatform = 'darwin' | 'win32';

/**
 * The API the preload script exposes to the renderer as `window.aiFinder`.
 * The renderer reaches files, search, and models only through these calls.
 */
export interface AiFinderApi {
  /**
   * The OS, a fixed value rather than a call. The renderer picks the shortcut
   * keys and their labels (⌘ or Ctrl) and leaves room for the Windows window
   * buttons by it.
   */
  readonly platform: AppPlatform;
  files: {
    sidebarPlaces(): Promise<Result<SidebarPlace[]>>;
    /**
     * The folder shown when the app opens. It always returns a path, and fails
     * only with `internal`: a folder that cannot be read is reported by the
     * `listFolder` call that follows.
     */
    startFolder(): Promise<Result<string>>;
    /**
     * The items in a folder, without hidden items (names starting with a dot,
     * and on Windows items whose hidden and system attributes are both on).
     * Opening a subfolder in the list is another call with its path.
     */
    listFolder(path: string): Promise<Result<FolderListing>>;
    /**
     * Watches the items right inside the folder now open, and stops watching
     * the one before. Only one folder is watched at a time, and the same path
     * again keeps the watch as it is. Fails with `not-found`, `access-denied`,
     * or `internal`, after the previous watch has already ended. The renderer
     * does not show the failure: the list just stops updating by itself.
     */
    watchFolder(path: string): Promise<Result<null>>;
    /**
     * Changes in the watched folder, at most one per 300 ms. Changes to items
     * whose names start with a dot are left out. The returned function removes
     * only this listener; the watch itself ends with the next `watchFolder` or
     * when the window closes.
     */
    onFolderChanged(listener: (change: FolderChange) => void): Unsubscribe;
    /**
     * Fails with `too-large` over 800,000 bytes and with `not-text` when the
     * file is not text in UTF-8, UTF-16, or EUC-KR. The renderer opens quick
     * look instead of the editor for both, without a message.
     */
    readText(path: string): Promise<Result<TextFile>>;
    /** Fails with `modified-on-disk` when the file changed on disk after `modifiedAt`. */
    writeText(file: TextFile): Promise<Result<FileEntry>>;
    /**
     * The start of a text file (the first 4,096 bytes), or a thumbnail of an
     * image or a PDF's first page. Other files, and files that cannot be shown,
     * give `{ kind: 'none' }` rather than an error. A folder is `invalid-input`.
     */
    preview(path: string): Promise<Result<FilePreview>>;
    copy(request: TransferRequest): Promise<Result<FileEntry[]>>;
    move(request: TransferRequest): Promise<Result<FileEntry[]>>;
    rename(path: string, newName: string): Promise<Result<FileEntry>>;
    createFolder(parentPath: string, name: string): Promise<Result<FileEntry>>;
    /** Moves items to the OS trash. Nothing is deleted permanently. */
    trash(paths: string[]): Promise<Result<null>>;
    openWithDefaultApp(path: string): Promise<Result<null>>;
  };
  searchScope: {
    /**
     * Adds the item to the search scope and starts a job, or refreshes it if
     * already included. Fails with `model-not-installed`, before the item is
     * checked and without making a job, when the embedding model is not ready.
     */
    include(path: string): Promise<Result<IndexJob>>;
    /** Removes the item from the search scope. Files are not deleted. */
    exclude(path: string): Promise<Result<null>>;
    /**
     * Rechecks the whole search scope and processes only changed documents.
     * Fails with `model-not-installed`, without making a job, when the
     * embedding model is not ready.
     */
    refresh(): Promise<Result<IndexJob>>;
    /**
     * Cancels the job. Cancelling a job in `awaiting-confirmation` also removes
     * the items it newly added from the search scope.
     */
    cancelJob(jobId: string): Promise<Result<null>>;
    /**
     * Starts processing a job in `awaiting-confirmation`, which then becomes
     * `running`. Fails with `not-found` when there is no such job, and with
     * `cancelled` when it was cancelled or is not awaiting confirmation.
     */
    confirmJob(jobId: string): Promise<Result<IndexJob>>;
    /** Recent jobs, newest first. */
    jobs(): Promise<Result<IndexJob[]>>;
    /**
     * The items included in the search scope. The renderer reloads the list
     * after `include` and `exclude` finish.
     */
    includedItems(): Promise<Result<IncludedItem[]>>;
    /** The state shown next to each name, for the given paths. */
    itemStates(paths: string[]): Promise<Result<Record<string, ItemSearchState>>>;
    onEvent(listener: (event: IndexEvent) => void): Unsubscribe;
  };
  assistant: {
    ask(request: AskRequest): Promise<Result<AskStarted>>;
    onEvent(listener: (event: AnswerEvent) => void): Unsubscribe;
    /** Three questions for the folder, from the last published index version. */
    suggestedQuestions(folderPath: string): Promise<Result<string[]>>;
    /** The read-only summary shown above the file list. Null while it is not ready. */
    folderSummary(folderPath: string): Promise<Result<string | null>>;
    conversations(): Promise<Result<ConversationSummary[]>>;
    conversation(id: string): Promise<Result<Conversation>>;
  };
  models: {
    /** Fails only with `internal`. The renderer then shows no install notice. */
    status(): Promise<Result<Record<ModelName, ModelStatus>>>;
    /**
     * Starts downloading every model that is not ready: an `interrupted` one
     * resumes from the bytes it has, `missing` and `verify-failed` ones start
     * over. It is `ok` when downloading started, was already running, or every
     * model is ready, and fails with `internal` when it cannot start (such as
     * when the model folder cannot be made). Errors while downloading are not
     * failures of this call: the model turns `interrupted`. Progress arrives
     * through `onStatus`.
     */
    install(): Promise<Result<null>>;
    onStatus(listener: (status: Record<ModelName, ModelStatus>) => void): Unsubscribe;
  };
  system: {
    /**
     * Opens the Full Disk Access page of System Settings on macOS. Fails with
     * `internal` when it cannot be opened, and with `invalid-input` on Windows,
     * which has no such page. The renderer calls it only on macOS.
     */
    openAccessSettings(): Promise<Result<null>>;
  };
}
