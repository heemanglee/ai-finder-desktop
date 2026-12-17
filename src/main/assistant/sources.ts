import { lstat } from 'node:fs/promises';
import { basename, dirname, relative, sep } from 'node:path';
import type { Source } from '../../shared/assistant';
import type { FileId } from '../../shared/files';
import { normalizeForMatch } from '../../shared/question-terms';
import type { BodyHit, BodySearchResult } from '../../workers/indexing/protocol';
import type { Candidate } from './candidates';

/** Source cards a question gets at most. Their text also goes to the answer model. */
const MAX_SOURCES = 5;
/** Reciprocal rank fusion constant, as in the index's hybrid search. */
const RRF_K = 60;
/** Characters of a card's excerpt. The answer model reads the whole chunk. */
const CARD_EXCERPT_CHARS = 240;

/** A source with the whole matched chunk, which the answer model reads. */
export interface FoundSource {
  source: Source;
  /** The whole chunk the card's excerpt was cut from. Absent for name-only matches. */
  text?: string;
}

/** A file whose name contains question terms. */
interface NameMatch {
  candidate: Candidate;
  terms: string[];
}

/** Candidates whose names contain at least one term, most terms first. */
export function matchNames(
  candidates: readonly Candidate[],
  terms: readonly string[],
): NameMatch[] {
  if (terms.length === 0) return [];
  return candidates
    .map((candidate) => {
      const name = normalizeForMatch(candidate.name);
      return { candidate, terms: terms.filter((term) => name.includes(term)) };
    })
    .filter((match) => match.terms.length > 0)
    .sort((a, b) => b.terms.length - a.terms.length);
}

/** The OS file number of a path, without following a link, or undefined when it is gone. */
export async function fileIdAt(path: string): Promise<FileId | undefined> {
  try {
    const info = await lstat(path, { bigint: true });
    return `${info.dev.toString()}:${info.ino.toString()}` as FileId;
  } catch {
    return undefined;
  }
}

/**
 * Folder path of `path` relative to the conversation's folder, as path steps.
 * Empty for a file right inside it, and starting with `..` for an attached
 * file outside it.
 */
export function relativeFolder(rootPath: string, path: string): string[] {
  return relative(rootPath, dirname(path))
    .split(sep)
    .filter((step) => step !== '');
}

/** Whether `path` is an attached item or inside an attached folder. */
function isAttached(path: string, attachedPaths: readonly string[]): boolean {
  return attachedPaths.some(
    (item) => path === item || path.startsWith(item.endsWith(sep) ? item : item + sep),
  );
}

/**
 * A part of the chunk around the first matched term, for the card. The answer
 * model reads the whole chunk, but a card shows a few lines.
 */
export function cardExcerpt(text: string, terms: readonly string[]): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const chars = Array.from(flat);
  if (chars.length <= CARD_EXCERPT_CHARS) return flat;
  const lower = normalizeForMatch(flat);
  const found = terms.map((term) => lower.indexOf(term)).filter((index) => index >= 0);
  // Code units to code points, so a cut never splits a character.
  const firstUnit = found.length > 0 ? Math.min(...found) : 0;
  const first = Array.from(flat.slice(0, firstUnit)).length;
  const start = Math.max(0, Math.min(first - 40, chars.length - CARD_EXCERPT_CHARS));
  const end = start + CARD_EXCERPT_CHARS;
  return (
    (start > 0 ? '…' : '') + chars.slice(start, end).join('') + (end < chars.length ? '…' : '')
  );
}

interface Merged {
  path: string;
  fileId?: FileId;
  score: number;
  attached: boolean;
  body?: BodyHit;
  /** The attached file's first chunk, used when it did not match. */
  lead?: BodyHit;
  nameTerms: string[];
}

/**
 * Joins the body and name matches into source cards. A file found both ways
 * is one card. Ranks are fused as in the index's hybrid search, and attached
 * items come first (MVP spec, "자연어 패널"): their matches, then attached
 * files that did not match but are in the index, then the rest.
 */
export async function buildSources(input: {
  rootPath: string;
  attachedPaths: readonly string[];
  body: BodySearchResult;
  names: readonly NameMatch[];
  fileIdOf?: (path: string) => Promise<FileId | undefined>;
}): Promise<FoundSource[]> {
  const { rootPath, attachedPaths, body, names, fileIdOf = fileIdAt } = input;
  const merged = new Map<string, Merged>();
  const entry = (path: string): Merged => {
    let current = merged.get(path);
    if (!current) {
      current = { path, score: 0, attached: isAttached(path, attachedPaths), nameTerms: [] };
      merged.set(path, current);
    }
    return current;
  };
  body.hits.forEach((hit, rank) => {
    const current = entry(hit.path);
    current.fileId = hit.fileKey as FileId;
    current.body = hit;
    current.score += 1 / (RRF_K + rank + 1);
  });
  names.forEach((match, rank) => {
    const current = entry(match.candidate.path);
    current.attached ||= match.candidate.attached;
    current.nameTerms = match.terms;
    current.score += 1 / (RRF_K + rank + 1);
  });
  for (const lead of body.attachedLeads) {
    const current = entry(lead.path);
    current.fileId = lead.fileKey as FileId;
    current.lead = lead;
  }

  const ranked = [...merged.values()]
    .sort((a, b) => Number(b.attached) - Number(a.attached) || b.score - a.score)
    .slice(0, MAX_SOURCES);

  const sources: FoundSource[] = [];
  for (const item of ranked) {
    const fileId = item.fileId ?? (await fileIdOf(item.path));
    // A file that disappeared since the scope was checked is not a source.
    if (fileId === undefined) continue;
    const text = item.body?.excerpt ?? item.lead?.excerpt;
    const matchedIn = item.body ? 'body' : item.nameTerms.length > 0 ? 'name' : 'attachment';
    const matchedTerms =
      item.body && item.body.matchedTerms.length > 0 ? item.body.matchedTerms : item.nameTerms;
    const source: Source = {
      number: sources.length + 1,
      fileId,
      path: item.path,
      name: basename(item.path),
      relativeFolder: relativeFolder(rootPath, item.path),
      matchedIn,
      matchedTerms,
      attached: item.attached,
      ...(text === undefined ? {} : { excerpt: cardExcerpt(text, matchedTerms) }),
    };
    sources.push(text === undefined ? { source } : { source, text });
  }
  return sources;
}
