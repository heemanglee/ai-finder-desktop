// Sentence rules of the suggested questions (MVP spec "추천 질문 규칙", AIF-66).
// The indexing worker makes the document content questions when a job
// publishes, and main adds file location questions when it is asked, so both
// sides use these rules.
import { normalizeForMatch, questionTerms } from './question-terms';

/** Questions `assistant.suggestedQuestions` returns at most. */
export const MAX_SUGGESTED_QUESTIONS = 3;

/** Rank 1: a document in the last published index. */
export function contentQuestion(name: string): string {
  return `${name}에 어떤 내용이 있어?`;
}

/** Rank 2: a file found by looking through the folder when asked. */
export function locationQuestion(name: string): string {
  return `${name} 어디 있어?`;
}

/**
 * Whether a question about the file `name` finds that file by name: one of the
 * question's words (`questionTerms`) is in the name, as `matchNames` compares
 * them when the question is asked. A name such as a single character gives no
 * such word, and a question about it could come back with no source card.
 */
export function findsByName(question: string, name: string): boolean {
  const normalized = normalizeForMatch(name);
  return questionTerms(question).some((term) => normalized.includes(term));
}

const collator = new Intl.Collator('ko', { numeric: true });

/**
 * The order files are suggested in: the latest modification time first, then
 * the path in the order of the list's 이름 column (Korean order, numbers
 * compared by value), so the result does not depend on the order files were
 * read or stored in.
 */
export function compareSuggested(
  a: { path: string; modifiedMs: number },
  b: { path: string; modifiedMs: number },
): number {
  return b.modifiedMs - a.modifiedMs || collator.compare(a.path, b.path);
}
