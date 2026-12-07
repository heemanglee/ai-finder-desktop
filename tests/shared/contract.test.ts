import { describe, expectTypeOf, it } from 'vitest';
import type { AiFinderApi } from '../../src/shared/api';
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
});
