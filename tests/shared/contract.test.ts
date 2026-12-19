import { describe, expectTypeOf, it } from 'vitest';
import type { AiFinderApi, AppPlatform, Unsubscribe } from '../../src/shared/api';
import type {
  AnswerEvent,
  AnswerStage,
  Conversation,
  ConversationSource,
  ConversationSummary,
  ConversationTurn,
  ModelStatus,
  Source,
  SourceFileState,
} from '../../src/shared/assistant';
import type { FileId, FolderChange, PlaceRole, SidebarPlace } from '../../src/shared/files';
import { IPC } from '../../src/shared/ipc-channels';
import type { ApiErrorCode, Result } from '../../src/shared/result';
import type {
  IncludedItem,
  IndexEvent,
  IndexJob,
  JobStatus,
  SkipReason,
} from '../../src/shared/search-scope';

// These checks run in `npm run typecheck`. They pin the identifiers fixed in
// docs/superpowers/specs/2026-12-07-preload-api.md of the project repository.

describe('preload API contract', () => {
  it('has the 12 confirmed error codes', () => {
    expectTypeOf<ApiErrorCode>().toEqualTypeOf<
      | 'access-denied'
      | 'not-found'
      | 'already-exists'
      | 'modified-on-disk'
      | 'invalid-name'
      | 'temporarily-unavailable'
      | 'too-large'
      | 'not-text'
      | 'model-not-installed'
      | 'cancelled'
      | 'invalid-input'
      | 'internal'
    >();
  });

  it('lets a job wait for confirmation and be confirmed by id', () => {
    expectTypeOf<'awaiting-confirmation'>().toExtend<JobStatus>();
    expectTypeOf<{
      type: 'confirmation-required';
      jobId: string;
      total: number;
    }>().toExtend<IndexEvent>();
    expectTypeOf<AiFinderApi['searchScope']['confirmJob']>().toEqualTypeOf<
      (jobId: string) => Promise<Result<IndexJob>>
    >();
  });

  it('skips documents that are only temporarily unavailable', () => {
    expectTypeOf<'temporarily-unavailable'>().toExtend<SkipReason>();
  });

  it('lists included items with the paths excluded inside them', () => {
    expectTypeOf<IncludedItem>().toEqualTypeOf<{ path: string; excludedPaths: string[] }>();
    expectTypeOf<AiFinderApi['searchScope']['includedItems']>().toEqualTypeOf<
      () => Promise<Result<IncludedItem[]>>
    >();
  });

  it('tells sidebar places apart by role, not by name', () => {
    expectTypeOf<PlaceRole>().toEqualTypeOf<
      'home' | 'desktop' | 'documents' | 'downloads' | 'trash' | 'folder'
    >();
    expectTypeOf<SidebarPlace>().toEqualTypeOf<{
      section: 'favorites' | 'locations';
      name: string;
      path: string;
      role: PlaceRole;
    }>();
  });

  it('sends the candidate count only with the match stage', () => {
    expectTypeOf<AnswerStage>().toEqualTypeOf<'scope' | 'match' | 'answer'>();
    expectTypeOf<Extract<AnswerEvent, { type: 'stage' }>>().toEqualTypeOf<
      | { type: 'stage'; requestId: string; stage: 'scope' }
      | { type: 'stage'; requestId: string; stage: 'match'; candidateCount: number }
      | { type: 'stage'; requestId: string; stage: 'answer' }
    >();
    expectTypeOf<Extract<AnswerEvent, { type: 'stage' }>['stage']>().toEqualTypeOf<AnswerStage>();
  });

  it('asks main for the start folder on files:startFolder', () => {
    expectTypeOf<AiFinderApi['files']['startFolder']>().toEqualTypeOf<
      () => Promise<Result<string>>
    >();
    expectTypeOf(IPC.files.startFolder).toEqualTypeOf<'files:startFolder'>();
  });

  it('exposes the OS as a fixed value without an IPC channel', () => {
    expectTypeOf<AppPlatform>().toEqualTypeOf<'darwin' | 'win32'>();
    expectTypeOf<AiFinderApi['platform']>().toEqualTypeOf<AppPlatform>();
    expectTypeOf(IPC).not.toHaveProperty('platform');
  });

  it('marks saved sources as available or missing, and keeps live sources as they were', () => {
    expectTypeOf<SourceFileState>().toEqualTypeOf<'available' | 'missing'>();
    // A saved source is a live source plus its file state, and nothing else.
    expectTypeOf<ConversationSource>().toExtend<Source>();
    expectTypeOf<Pick<ConversationSource, keyof Source>>().toEqualTypeOf<Source>();
    expectTypeOf<Omit<ConversationSource, keyof Source>>().toEqualTypeOf<{
      fileState: SourceFileState;
    }>();
    expectTypeOf<Extract<AnswerEvent, { type: 'sources' }>>().toEqualTypeOf<{
      type: 'sources';
      requestId: string;
      sources: Source[];
    }>();
    expectTypeOf<Source>().toEqualTypeOf<{
      number: number;
      fileId: FileId;
      path: string;
      name: string;
      relativeFolder: string[];
      matchedIn: 'body' | 'name' | 'attachment';
      matchedTerms: string[];
      excerpt?: string;
      attached: boolean;
    }>();
  });

  it('splits a conversation turn by status, with no answer or sources while incomplete', () => {
    expectTypeOf<ConversationTurn>().toEqualTypeOf<
      | {
          question: string;
          askedAt: string;
          attachedNames: string[];
          status: 'answered';
          answer: string;
          sources: ConversationSource[];
        }
      | { question: string; askedAt: string; attachedNames: string[]; status: 'incomplete' }
    >();
    expectTypeOf<Conversation['turns']>().toEqualTypeOf<ConversationTurn[]>();
  });

  it('keeps the conversation API, channels, and errors as they were', () => {
    expectTypeOf<AiFinderApi['assistant']['conversations']>().toEqualTypeOf<
      () => Promise<Result<ConversationSummary[]>>
    >();
    expectTypeOf<AiFinderApi['assistant']['conversation']>().toEqualTypeOf<
      (id: string) => Promise<Result<Conversation>>
    >();
    expectTypeOf(IPC.assistant.conversations).toEqualTypeOf<'assistant:conversations'>();
    expectTypeOf(IPC.assistant.conversation).toEqualTypeOf<'assistant:conversation'>();
  });

  it('watches the open folder and reports its changes with the folder path only', () => {
    expectTypeOf<FolderChange>().toEqualTypeOf<{ path: string }>();
    expectTypeOf<AiFinderApi['files']['watchFolder']>().toEqualTypeOf<
      (path: string) => Promise<Result<null>>
    >();
    expectTypeOf<AiFinderApi['files']['onFolderChanged']>().toEqualTypeOf<
      (listener: (change: FolderChange) => void) => Unsubscribe
    >();
    expectTypeOf(IPC.files.watchFolder).toEqualTypeOf<'files:watchFolder'>();
    expectTypeOf(IPC.files.folderChanged).toEqualTypeOf<'files:folderChanged'>();
  });

  it('tells an interrupted download apart and gives every model state its file size (AIF-36)', () => {
    expectTypeOf<ModelStatus>().toEqualTypeOf<
      | { state: 'missing'; totalBytes: number }
      | { state: 'downloading'; receivedBytes: number; totalBytes: number }
      | { state: 'interrupted'; receivedBytes: number; totalBytes: number }
      | { state: 'verify-failed'; totalBytes: number }
      | { state: 'ready'; totalBytes: number }
    >();
    expectTypeOf<AiFinderApi['models']['install']>().toEqualTypeOf<() => Promise<Result<null>>>();
  });

  it('opens the access settings through system.openAccessSettings without input (AIF-36)', () => {
    expectTypeOf<AiFinderApi['system']['openAccessSettings']>().toEqualTypeOf<
      () => Promise<Result<null>>
    >();
    expectTypeOf(IPC.system.openAccessSettings).toEqualTypeOf<'system:openAccessSettings'>();
  });
});
