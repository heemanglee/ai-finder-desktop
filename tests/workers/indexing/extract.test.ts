import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  documentKind,
  extractText,
  normalizeText,
  type Extraction,
} from '../../../src/workers/indexing/extract';
import {
  MAX_PDF_FILE_BYTES,
  MAX_TEXT_CHARACTERS,
  MAX_TEXT_FILE_BYTES,
} from '../../../src/workers/indexing/limits';

const fixture = (name: string) =>
  new Uint8Array(readFileSync(join(import.meta.dirname, '../../fixtures/pdf', name)));
const utf8 = (text: string) => new TextEncoder().encode(text);

function textOf(result: Extraction): string {
  if (!('text' in result)) throw new Error(`Expected text, got ${result.skip}`);
  return result.text;
}

describe('document kinds', () => {
  it('searches the text of TXT, Markdown, and PDF only', () => {
    expect(documentKind('메모.txt')).toBe('text');
    expect(documentKind('README.MD')).toBe('text');
    expect(documentKind('계약서.pdf')).toBe('pdf');
    expect(documentKind('표.xlsx')).toBeUndefined();
    expect(documentKind('.md')).toBeUndefined();
    expect(documentKind('Makefile')).toBeUndefined();
  });
});

describe('normalizing extracted text', () => {
  it('turns control characters into spaces and keeps line breaks and tabs', () => {
    expect(normalizeText('제주\u0001숙소\u0000체크인\u001f시간')).toBe('제주 숙소 체크인 시간');
    expect(normalizeText('첫 줄\r\n둘째\t줄\r셋째 줄')).toBe('첫 줄\n둘째\t줄\n셋째 줄');
  });

  it('composes decomposed Hangul so keyword search matches it', () => {
    expect(normalizeText('체크인'.normalize('NFD'))).toBe('체크인');
  });
});

describe('PDF text', () => {
  // The first pdfjs import takes about 7 s on Windows CI runners, longer than a
  // test's 5 s limit. Load it once here; extractText's own import reuses it.
  beforeAll(async () => {
    await import('pdfjs-dist/legacy/build/pdf.mjs');
  }, 60_000);

  it('separates words in a PDF printed with Apple SD Gothic Neo alone', async () => {
    const bytes = fixture('apple-sd-gothic-neo-only.pdf');
    // The fixture really has the problem: its raw text layer uses U+0001 as the space.
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const task = getDocument({ data: bytes.slice(), verbosity: 0 });
    const page = await (await task.promise).getPage(1);
    const raw = (await page.getTextContent()).items.map((i) => ('str' in i ? i.str : '')).join('');
    await task.destroy();
    expect(raw).toContain('제주\u0001숙소');

    const text = textOf(await extractText('pdf', bytes));
    expect(text).toContain('제주 숙소 체크인은 오후 세 시부터');
    expect(text).toContain('Check in after 3 PM.');
    expect(text).not.toContain('\u0001');
  });

  it('extracts a PDF whose spaces come from a Latin font', async () => {
    expect(textOf(await extractText('pdf', fixture('arial-first.pdf')))).toContain(
      '마케팅 비용은 1,200만 원으로 확정했다',
    );
  });

  it('skips a PDF without a text layer', async () => {
    expect(await extractText('pdf', fixture('image-only.pdf'))).toEqual({ skip: 'no-text-layer' });
  });

  it('skips a damaged PDF as unreadable', async () => {
    const damaged = fixture('arial-first.pdf').slice(0, 2000);
    expect(await extractText('pdf', damaged)).toEqual({ skip: 'unreadable' });
    expect(await extractText('pdf', utf8('not a pdf'))).toEqual({ skip: 'unreadable' });
  });

  it('skips a PDF over the file size limit without parsing it', async () => {
    expect(await extractText('pdf', new Uint8Array(MAX_PDF_FILE_BYTES + 1))).toEqual({
      skip: 'too-large',
    });
  });
});

describe('TXT and Markdown text', () => {
  it('reads UTF-8 with and without a byte order mark', async () => {
    expect(await extractText('text', utf8('회의록'))).toEqual({ text: '회의록' });
    expect(await extractText('text', utf8('﻿회의록'))).toEqual({ text: '회의록' });
  });

  it('reads UTF-16 with a byte order mark', async () => {
    const text = '﻿회의록';
    const bytes = new Uint8Array(text.length * 2);
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      bytes[i * 2] = code & 0xff;
      bytes[i * 2 + 1] = code >> 8;
    }
    expect(await extractText('text', bytes)).toEqual({ text: '회의록' });
  });

  it('reads EUC-KR files saved by older Korean Windows programs', async () => {
    // "회의록" in EUC-KR.
    const bytes = new Uint8Array([0xc8, 0xb8, 0xc0, 0xc7, 0xb7, 0xcf]);
    expect(await extractText('text', bytes)).toEqual({ text: '회의록' });
  });

  it('skips empty files and files of whitespace only', async () => {
    expect(await extractText('text', utf8(''))).toEqual({ skip: 'empty' });
    expect(await extractText('text', utf8(' \n\t\n'))).toEqual({ skip: 'empty' });
  });

  it('skips binary data that is not text in any supported encoding', async () => {
    expect(await extractText('text', new Uint8Array([0xff, 0x00, 0xfe, 0x80, 0x81, 0xc0]))).toEqual(
      { skip: 'unreadable' },
    );
  });

  it('skips text over the character limit and files over the byte limit', async () => {
    expect(await extractText('text', utf8('가'.repeat(MAX_TEXT_CHARACTERS)))).toEqual({
      text: '가'.repeat(MAX_TEXT_CHARACTERS),
    });
    expect(await extractText('text', utf8('a'.repeat(MAX_TEXT_CHARACTERS + 1)))).toEqual({
      skip: 'too-large',
    });
    expect(await extractText('text', new Uint8Array(MAX_TEXT_FILE_BYTES + 1).fill(0x61))).toEqual({
      skip: 'too-large',
    });
  });
});
