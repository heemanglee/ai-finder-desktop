import type { Result } from '../../shared/result';
import { failFromError } from '../files/errors';
import {
  MAX_SUGGESTED_QUESTIONS,
  compareSuggested,
  findsByName,
  locationQuestion,
} from '../../shared/suggested-questions';
import type { FolderQuestion } from '../../workers/indexing/protocol';
import {
  type FolderScanOptions,
  type ScannedFile,
  openFolder,
  scanOpenedFolder,
} from './folder-summary';

/** The document content questions the indexing worker stored for a folder. */
export type ContentQuestionsFn = (folder: string) => Promise<Result<FolderQuestion[]>>;

/**
 * The suggested questions of a folder (MVP spec "추천 질문 규칙", preload API
 * `assistant.suggestedQuestions`), zero to three:
 *
 * 1. The document content questions stored with the last published index
 *    version, as the indexing worker made them.
 * 2. When there are fewer than three, file location questions about files the
 *    content questions did not use, found by looking through the folder the way
 *    the summary bar does (`folder-summary.ts`): any format, no hidden item, a
 *    link to a folder is not a file, up to 5,000 items. The latest
 *    modification time first, then by path. They are made on each call and not
 *    stored.
 *
 * A name no question word finds is not used, and a question is not repeated.
 * The opened folder follows `listFolder`'s errors. An error from the worker is
 * returned as it is.
 */
export async function suggestedQuestions(
  requested: string,
  contentQuestions: ContentQuestionsFn,
  options: Pick<FolderScanOptions, 'maxEntries' | 'readSystemHidden'> = {},
): Promise<Result<string[]>> {
  const opened = await openFolder(requested);
  if (!opened.ok) return opened;
  const content = await contentQuestions(opened.value.path);
  if (!content.ok) return content;

  const questions = content.value.slice(0, MAX_SUGGESTED_QUESTIONS).map((item) => item.question);
  if (questions.length >= MAX_SUGGESTED_QUESTIONS) return { ok: true, value: questions };

  const used = new Set(content.value.map((item) => item.path));
  const files: ScannedFile[] = [];
  try {
    await scanOpenedFolder(opened.value, {
      ...options,
      onFile: (file) => {
        if (!used.has(file.path)) files.push(file);
      },
    });
  } catch (error) {
    return failFromError(error, opened.value.path);
  }
  for (const file of files.sort(compareSuggested)) {
    if (questions.length >= MAX_SUGGESTED_QUESTIONS) break;
    const question = locationQuestion(file.name);
    if (!questions.includes(question) && findsByName(question, file.name)) questions.push(question);
  }
  return { ok: true, value: questions };
}
