import type {
  AnswerEvent,
  AskRequest,
  AskStarted,
  Conversation,
  ConversationSummary,
  ModelName,
  ModelStatus,
} from './assistant';
import type { FileEntry, FolderListing, SidebarPlace, TextFile, TransferRequest } from './files';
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
    readText(path: string): Promise<Result<TextFile>>;
    /** Fails with `modified-on-disk` when the file changed on disk after `modifiedAt`. */
    writeText(file: TextFile): Promise<Result<FileEntry>>;
    copy(request: TransferRequest): Promise<Result<FileEntry[]>>;
    move(request: TransferRequest): Promise<Result<FileEntry[]>>;
    rename(path: string, newName: string): Promise<Result<FileEntry>>;
    createFolder(parentPath: string, name: string): Promise<Result<FileEntry>>;
    /** Moves items to the OS trash. Nothing is deleted permanently. */
    trash(paths: string[]): Promise<Result<null>>;
    openWithDefaultApp(path: string): Promise<Result<null>>;
  };
  searchScope: {
    /** Adds the item to the search scope and starts a job, or refreshes it if already included. */
    include(path: string): Promise<Result<IndexJob>>;
    /** Removes the item from the search scope. Files are not deleted. */
    exclude(path: string): Promise<Result<null>>;
    /** Rechecks the whole search scope and processes only changed documents. */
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
    status(): Promise<Result<Record<ModelName, ModelStatus>>>;
    /** Starts or resumes downloading both models. Progress arrives through `onStatus`. */
    install(): Promise<Result<null>>;
    onStatus(listener: (status: Record<ModelName, ModelStatus>) => void): Unsubscribe;
  };
}
