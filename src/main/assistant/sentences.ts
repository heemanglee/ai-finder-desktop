/**
 * Groups streamed answer text into sentences, so the panel receives the answer
 * a sentence at a time (MVP spec, "모델과 실행 방식"). A sentence ends at
 * `.`, `?`, `!`, or `。` followed by white space, or at a line break. A period
 * inside a number (`3.5`) or a name (`a.md`) is not followed by white space, so
 * it does not end one. Joining every piece gives back the text unchanged.
 */
export class SentenceStream {
  private buffer = '';

  /** Adds text and returns the sentences it completed, each with the white space after it. */
  push(text: string): string[] {
    this.buffer += text;
    const sentences: string[] = [];
    const boundary = /[.?!。][\s]|\n/g;
    let start = 0;
    for (let match = boundary.exec(this.buffer); match; match = boundary.exec(this.buffer)) {
      const end = match.index + match[0].length;
      sentences.push(this.buffer.slice(start, end));
      start = end;
    }
    this.buffer = this.buffer.slice(start);
    return sentences;
  }

  /** The text left after the last sentence, once the answer is complete. */
  flush(): string {
    const rest = this.buffer;
    this.buffer = '';
    return rest;
  }
}
