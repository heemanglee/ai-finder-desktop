import type { AnswerPrompt } from '../../workers/indexing/protocol';
import type { FoundSource } from './sources';

/**
 * The answer when no source matched, as the prototype's `answerFromSources`
 * says it. No model is asked: there is nothing to answer from.
 */
export const NOTHING_FOUND_ANSWER =
  '이 폴더와 하위 폴더에서는 질문에 맞는 파일을 찾지 못했어요. 다른 폴더로 이동하거나 표현을 바꿔서 다시 물어봐 주세요.';

const SYSTEM = [
  '너는 사용자의 컴퓨터에 있는 문서에서 찾은 근거만으로 질문에 답하는 도우미다.',
  '- 한국어 존댓말(해요체)로 두세 문장 안에 짧게 답한다.',
  '- 근거 목록에 적힌 내용만 쓴다. 근거에 없는 사실을 지어내거나 추측하지 않는다.',
  '- 근거를 쓴 문장 끝에 그 근거의 번호를 [1]처럼 붙인다.',
  '- "파일명만 일치"인 근거는 본문을 읽지 못한 것이다. 그 파일을 찾았다고만 알리고, 파일명만으로는 세부 내용을 확인할 수 없다고 밝힌다.',
  '- 근거에서 답을 확인할 수 없으면 찾지 못했다고 솔직하게 말한다.',
].join('\n');

function describe({ source, text }: FoundSource): string {
  const folder = source.relativeFolder.length > 0 ? `${source.relativeFolder.join('/')}/` : '';
  const labels = [
    source.attached ? '첨부' : undefined,
    text === undefined ? '파일명만 일치' : undefined,
  ]
    .filter((label) => label !== undefined)
    .join(', ');
  const heading = `[${String(source.number)}] ${folder}${source.name}${labels ? ` (${labels})` : ''}`;
  return text === undefined ? heading : `${heading}\n${text.trim()}`;
}

/** The instructions and the question with its numbered sources, for the answer model. */
export function answerPrompt(question: string, sources: readonly FoundSource[]): AnswerPrompt {
  return {
    system: SYSTEM,
    user: `근거 목록:\n\n${sources.map(describe).join('\n\n')}\n\n질문: ${question}`,
  };
}
