/**
 * Decoding and encoding for the text editor. Saving a file the user only
 * edited must not change anything else about it, so the editor writes back in
 * the file's own encoding, byte order mark, and line breaks. Saving without
 * edits gives the same bytes.
 *
 * Encodings are tried in the order the indexing worker uses (`extract.ts`), so
 * the editor and the search read a file the same way: a byte order mark first,
 * then UTF-8, then EUC-KR (CP949). Unlike the worker, every decoder here is
 * strict: a file that does not decode exactly is refused rather than shown with
 * replacement characters, which a save would then write over the original.
 */

export type TextEncodingName = 'utf-8' | 'utf-16le' | 'utf-16be' | 'euc-kr';

export type LineBreak = '\n' | '\r\n' | '\r';

/** How a text file is stored, so a save can store it the same way. */
export interface TextFormat {
  encoding: TextEncodingName;
  /** Whether the file starts with a byte order mark. */
  bom: boolean;
  /** The file's most common line break. The editor's text always uses `\n`. */
  lineBreak: LineBreak;
}

export interface DecodedText {
  /** The text with every line break as `\n`, as a textarea holds it. */
  text: string;
  format: TextFormat;
}

const BOMS: Record<TextEncodingName, readonly number[]> = {
  'utf-8': [0xef, 0xbb, 0xbf],
  'utf-16le': [0xff, 0xfe],
  'utf-16be': [0xfe, 0xff],
  'euc-kr': [],
};

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  return prefix.length > 0 && prefix.every((byte, index) => bytes[index] === byte);
}

/**
 * Decodes strictly, or returns undefined. The decoders drop a leading byte
 * order mark. With `cut`, a character the bytes end in the middle of is left
 * out instead of failing; any other invalid byte still fails.
 */
function strictDecode(
  encoding: TextEncodingName,
  bytes: Uint8Array,
  cut = false,
): string | undefined {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream: cut });
  } catch {
    return undefined;
  }
}

/**
 * The most common line break of the text. A file without line breaks, and a
 * tie, count as `\n`. A file mixing line breaks is saved with the most common
 * one everywhere.
 */
function lineBreakOf(text: string): LineBreak {
  let crlf = 0;
  let cr = 0;
  let lf = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '\r') {
      if (text[index + 1] === '\n') {
        crlf++;
        index++;
      } else cr++;
    } else if (char === '\n') lf++;
  }
  if (crlf > lf && crlf >= cr) return '\r\n';
  if (cr > lf && cr > crlf) return '\r';
  return '\n';
}

/**
 * Decodes a text file, or returns undefined when it is in none of the
 * supported encodings (a binary file, or another encoding such as Shift_JIS).
 *
 * `cut` says the bytes are only the start of the file (`files.preview`). A
 * character cut off at the end is then dropped, so the start of a large file
 * decodes the way the whole file would.
 */
export function decodeText(bytes: Uint8Array, { cut = false } = {}): DecodedText | undefined {
  const withBom = (['utf-8', 'utf-16le', 'utf-16be'] as const).find((encoding) =>
    startsWith(bytes, BOMS[encoding]),
  );
  const candidates: TextEncodingName[] = withBom ? [withBom] : ['utf-8', 'euc-kr'];
  for (const encoding of candidates) {
    const raw = strictDecode(encoding, bytes, cut);
    if (raw === undefined) continue;
    return {
      text: raw.replace(/\r\n?/g, '\n'),
      format: { encoding, bom: withBom !== undefined, lineBreak: lineBreakOf(raw) },
    };
  }
  return undefined;
}

let eucKrTable: Map<string, number> | undefined;

/**
 * The EUC-KR encoder: the exact inverse of this runtime's EUC-KR decoder,
 * built once from every one- and two-byte sequence it accepts (about 8,500, a
 * few milliseconds). Building it from the decoder keeps reading and saving
 * consistent where runtimes differ: Node's ICU accepts 0x80 and the
 * user-defined rows (0xC9, 0xFE) that Electron's main process, following the
 * WHATWG table, refuses. A file with them opens in neither the editor nor the
 * search under Electron.
 */
function eucKrCodes(): Map<string, number> {
  if (eucKrTable) return eucKrTable;
  const table = new Map<string, number>();
  const add = (bytes: Uint8Array, code: number) => {
    const char = strictDecode('euc-kr', bytes);
    // Only sequences that decode to exactly one character have a code of their own.
    const one =
      char !== undefined && char !== '' && String.fromCodePoint(char.codePointAt(0) ?? 0) === char;
    if (one && !table.has(char)) table.set(char, code);
  };
  for (let byte = 0; byte <= 0xff; byte++) add(Uint8Array.of(byte), byte);
  for (let lead = 0x81; lead <= 0xfe; lead++) {
    for (let trail = 0x41; trail <= 0xfe; trail++)
      add(Uint8Array.of(lead, trail), (lead << 8) | trail);
  }
  eucKrTable = table;
  return table;
}

/** EUC-KR bytes of the text, or undefined when a character has no EUC-KR code (an emoji, for example). */
function encodeEucKr(text: string): Uint8Array | undefined {
  const table = eucKrCodes();
  const bytes: number[] = [];
  for (const char of text) {
    const code = table.get(char);
    if (code === undefined) return undefined;
    if (code > 0xff) bytes.push(code >> 8, code & 0xff);
    else bytes.push(code);
  }
  return Uint8Array.from(bytes);
}

function encodeUtf16(text: string, bigEndian: boolean): Uint8Array {
  const bytes = Buffer.from(text, 'utf16le');
  if (bigEndian) bytes.swap16();
  return bytes;
}

/**
 * The bytes to save: the text with `\n` turned into the file's line break, in
 * the file's encoding with its byte order mark. Text that EUC-KR cannot hold
 * is saved as UTF-8 without a byte order mark, so the user's edit is kept
 * rather than refused; the returned format says which was used.
 */
export function encodeText(
  text: string,
  format: TextFormat,
): { bytes: Uint8Array; format: TextFormat } {
  const lines = format.lineBreak === '\n' ? text : text.replace(/\n/g, format.lineBreak);
  let body: Uint8Array | undefined;
  if (format.encoding === 'euc-kr') body = encodeEucKr(lines);
  else if (format.encoding === 'utf-16le') body = encodeUtf16(lines, false);
  else if (format.encoding === 'utf-16be') body = encodeUtf16(lines, true);
  else body = new TextEncoder().encode(lines);

  if (body === undefined) {
    return encodeText(text, { ...format, encoding: 'utf-8', bom: false });
  }
  if (!format.bom) return { bytes: body, format };
  const bom = BOMS[format.encoding];
  const bytes = new Uint8Array(bom.length + body.length);
  bytes.set(bom);
  bytes.set(body, bom.length);
  return { bytes, format };
}
