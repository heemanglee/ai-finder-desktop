import { describe, expectTypeOf, it } from 'vitest';
import type { AiFinderApi, AppPlatform } from '../../src/shared/api';
import type { AnswerEvent, AnswerStage } from '../../src/shared/assistant';
import type { PlaceRole, SidebarPlace } from '../../src/shared/files';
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
  it('has the 11 confirmed error codes', () => {
    expectTypeOf<ApiErrorCode>().toEqualTypeOf<
      | 'access-denied'
      | 'not-found'
      | 'already-exists'
      | 'modified-on-disk'
      | 'invalid-name'
      | 'temporarily-unavailable'
      | 'too-large'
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
});
