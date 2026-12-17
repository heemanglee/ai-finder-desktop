import { describe, expect, it } from 'vitest';
import { SentenceStream } from '../../../src/main/assistant/sentences';

describe('SentenceStream', () => {
  it('passes on whole sentences as the text streams in, and the rest at the end', () => {
    const stream = new SentenceStream();
    const pieces = [
      ...stream.push('체크인은 오후 3'),
      ...stream.push('시부터예요 [1]. 숙소는'),
      ...stream.push(' 제주시에 있어요 [1]'),
    ];
    expect(pieces).toEqual(['체크인은 오후 3시부터예요 [1]. ']);
    expect(stream.flush()).toBe('숙소는 제주시에 있어요 [1]');
  });

  it('does not end a sentence at a period inside a number or a file name', () => {
    const stream = new SentenceStream();
    expect(stream.push('Qwen3.5와 a.md를 봤어요? 네!\n끝')).toEqual([
      'Qwen3.5와 a.md를 봤어요? ',
      '네!\n',
    ]);
    expect(stream.flush()).toBe('끝');
  });

  it('gives back the text unchanged when the pieces are joined', () => {
    const text = '첫 문장이에요.  둘째 문장.\n\n셋째';
    const stream = new SentenceStream();
    const pieces = Array.from(text, (char) => stream.push(char)).flat();
    expect(pieces.join('') + stream.flush()).toBe(text);
  });
});
