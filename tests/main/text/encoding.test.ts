import { describe, expect, it } from 'vitest';
import { decodeText, encodeText } from '../../../src/main/text/encoding';
import { MAX_EDITOR_FILE_BYTES } from '../../../src/main/text/limits';
import { MAX_TEXT_FILE_BYTES } from '../../../src/workers/indexing/limits';

const KOREAN_EUC_KR = [0xc7, 0xd1, 0xb1, 0xdb]; // 한글

function bytes(...parts: (number[] | string)[]): Uint8Array {
  const out: number[] = [];
  for (const part of parts) out.push(...(typeof part === 'string' ? Buffer.from(part) : part));
  return Uint8Array.from(out);
}

/** Decodes, then encodes the same text again. */
function roundTrip(input: Uint8Array): Uint8Array {
  const decoded = decodeText(input);
  if (!decoded) throw new Error('did not decode');
  return encodeText(decoded.text, decoded.format).bytes;
}

describe('decodeText', () => {
  it('reads each supported encoding and gives the text with \\n line breaks', () => {
    const cases: [Uint8Array, string, string, boolean][] = [
      [bytes('제주\n체크인'), '제주\n체크인', 'utf-8', false],
      [bytes([0xef, 0xbb, 0xbf], '제주'), '제주', 'utf-8', true],
      [Uint8Array.from([0xff, 0xfe, ...Buffer.from('제주', 'utf16le')]), '제주', 'utf-16le', true],
      [
        Uint8Array.from([0xfe, 0xff, ...Buffer.from('제주', 'utf16le').swap16()]),
        '제주',
        'utf-16be',
        true,
      ],
      [bytes(KOREAN_EUC_KR, '\r\n'), '한글\n', 'euc-kr', false],
      [bytes(''), '', 'utf-8', false],
    ];
    for (const [input, text, encoding, bom] of cases) {
      const decoded = decodeText(input);
      expect(decoded?.text).toBe(text);
      expect(decoded?.format).toMatchObject({ encoding, bom });
    }
  });

  it('refuses bytes that are not exact text, instead of showing replacement characters', () => {
    // Invalid in UTF-8 and in EUC-KR.
    expect(decodeText(Uint8Array.from([0x41, 0xc3, 0x28, 0xff]))).toBeUndefined();
    // A UTF-8 byte order mark followed by invalid UTF-8.
    expect(decodeText(Uint8Array.from([0xef, 0xbb, 0xbf, 0xc3, 0x28]))).toBeUndefined();
    // A UTF-16 byte order mark with an odd number of bytes.
    expect(decodeText(Uint8Array.from([0xff, 0xfe, 0x41]))).toBeUndefined();
  });

  it('finds the most common line break', () => {
    expect(decodeText(bytes('a\r\nb\r\nc\n'))?.format.lineBreak).toBe('\r\n');
    expect(decodeText(bytes('a\rb\r'))?.format.lineBreak).toBe('\r');
    expect(decodeText(bytes('a\nb\r\n'))?.format.lineBreak).toBe('\n');
    expect(decodeText(bytes('no line break'))?.format.lineBreak).toBe('\n');
    expect(decodeText(bytes('a\rb\r\nc'))?.text).toBe('a\nb\nc');
  });
});

describe('encodeText', () => {
  it('gives back the same bytes when the text is not edited', () => {
    const files = [
      bytes('# 메모\r\n\r\n체크인 15:00\r\n'),
      bytes([0xef, 0xbb, 0xbf], 'BOM 메모\n'),
      Uint8Array.from([0xff, 0xfe, ...Buffer.from('메모\r\n😀', 'utf16le')]),
      Uint8Array.from([0xfe, 0xff, ...Buffer.from('메모\n', 'utf16le').swap16()]),
      bytes(KOREAN_EUC_KR, '\r\n', 'ASCII ', [0xb0, 0xa1]), // 가
      bytes('old Mac\rline\r'),
      bytes('NUL\u0000 and NFD 한'.normalize('NFD')),
    ];
    for (const file of files) expect(roundTrip(file)).toEqual(file);
  });

  it('either gives back the same bytes or refuses bytes the runtimes decode differently', () => {
    // Node's ICU reads 0x80 and the user-defined rows; Electron (WHATWG) refuses them.
    for (const file of [bytes('A', [0x80], 'B'), bytes([0xc9, 0xa1]), bytes([0xfe, 0xa1])]) {
      const decoded = decodeText(file);
      if (decoded) expect(encodeText(decoded.text, decoded.format).bytes).toEqual(file);
    }
  });

  it('encodes every EUC-KR character back to its own bytes', () => {
    const failures: string[] = [];
    for (let lead = 0x81; lead <= 0xfe; lead++) {
      for (let trail = 0x41; trail <= 0xfe; trail++) {
        const pair = Uint8Array.of(lead, trail);
        const decoded = decodeText(pair);
        if (decoded?.format.encoding !== 'euc-kr') continue;
        const encoded = encodeText(decoded.text, decoded.format).bytes;
        if (Buffer.compare(encoded, pair) !== 0) failures.push(Buffer.from(pair).toString('hex'));
      }
    }
    expect(failures).toEqual([]);
  });

  it("writes the edited text with the file's line break", () => {
    const decoded = decodeText(bytes('a\r\nb\r\n'));
    if (!decoded) throw new Error('did not decode');
    expect(Buffer.from(encodeText('a\nb\nc\n', decoded.format).bytes).toString()).toBe(
      'a\r\nb\r\nc\r\n',
    );
  });

  it('saves as UTF-8 when EUC-KR cannot hold a new character, keeping the edit', () => {
    const decoded = decodeText(bytes(KOREAN_EUC_KR));
    if (!decoded) throw new Error('did not decode');
    const saved = encodeText('한글 😀', decoded.format);
    expect(saved.format.encoding).toBe('utf-8');
    expect(new TextDecoder().decode(saved.bytes)).toBe('한글 😀');
  });
});

describe('MAX_EDITOR_FILE_BYTES', () => {
  it('opens every text file whose text the search reads', () => {
    expect(MAX_EDITOR_FILE_BYTES).toBeGreaterThanOrEqual(MAX_TEXT_FILE_BYTES);
  });
});
