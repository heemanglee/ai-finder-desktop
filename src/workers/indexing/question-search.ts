import { normalizeForMatch } from '../../shared/question-terms';
import type { Embedder } from './embedder';
import type { IndexStore } from './index-store';
import type { BodyHit, BodySearchRequest, BodySearchResult } from './protocol';

/** Documents a question's body search returns at most. */
const BODY_HITS = 10;

/**
 * Chunks farther than this cosine distance from the question are not matches.
 * Without a limit the vector search returns the nearest chunks even for a
 * question no document is about, and every answer would have sources. The
 * value is a first guess for KURE-v1; AIF-46 measures it with the eval set.
 */
const VECTOR_MAX_DISTANCE = 0.6;

function termsIn(text: string, terms: string[]): string[] {
  const normalized = normalizeForMatch(text);
  return terms.filter((term) => normalized.includes(normalizeForMatch(term)));
}

/**
 * The body search for a question (AIF-43): keyword (FTS5 trigram) and vector
 * (KURE-v1) search over published documents at or under the conversation's
 * folder and the attached items, fused by rank. A document outside the search
 * scope is never returned, even if a row of it were still in the index, so
 * text the user took out of the search scope is not used as a source.
 */
export async function searchBodies(
  store: IndexStore,
  embedder: Embedder,
  request: BodySearchRequest,
): Promise<BodySearchResult> {
  const [embedding] = await embedder.embed([request.question]);
  if (!embedding) throw new Error('The embedder returned no vector for the question.');
  const toHit = (fileKey: string, path: string, excerpt: string): BodyHit => ({
    fileKey,
    path,
    excerpt,
    matchedTerms: termsIn(excerpt, request.terms),
  });

  const hits = store
    .scopedSearch(request.terms, embedding, request.within, {
      limit: BODY_HITS,
      maxDistance: VECTOR_MAX_DISTANCE,
    })
    .filter((hit) => store.inScope(hit.path))
    .map((hit) => toHit(hit.fileKey, hit.path, hit.excerpt));

  const found = new Set(hits.map((hit) => hit.fileKey));
  const attachedLeads = store
    .leadChunks(request.attachedFiles)
    .filter((lead) => !found.has(lead.fileKey) && store.inScope(lead.path))
    .map((lead) => toHit(lead.fileKey, lead.path, lead.text));
  return { hits, attachedLeads };
}
