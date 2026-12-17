/**
 * Whether the start of a file is the image or PDF its extension names, so
 * the OS can make a thumbnail of it (preview API contract "축소본을 만들기 전
 * 형식 확인", AIF-59).
 *
 * macOS Quick Look reads a file as the kind its extension names, not its
 * bytes. For a damaged `.png`, and for a `.png` holding a JPEG, it returns a
 * generic "PNG" document icon instead of failing. So `files.preview` asks the
 * OS only when the signature is the one of the extension. A signature of
 * another supported kind does not count.
 *
 * `extension` is without the dot, in any case. An extension outside the
 * table gives false. `bytes` is the start of the file, at most
 * `PREVIEW_SIGNATURE_BYTES` long, or the whole file when it is shorter.
 */
export function hasThumbnailSignature(extension: string, bytes: Uint8Array): boolean {
  const matches = SIGNATURE_OF_EXTENSION.get(extension.toLowerCase());
  return matches ? matches(bytes) : false;
}

type Signature = (bytes: Uint8Array) => boolean;

const ascii = (text: string): number[] => [...Buffer.from(text, 'latin1')];

/** Whether `bytes` holds `expected` from byte `offset`. */
function startsWithAt(bytes: Uint8Array, expected: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + expected.length) return false;
  return expected.every((byte, index) => bytes[offset + index] === byte);
}

const png: Signature = (bytes) =>
  startsWithAt(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const jpeg: Signature = (bytes) => startsWithAt(bytes, [0xff, 0xd8, 0xff]);

const gif: Signature = (bytes) =>
  startsWithAt(bytes, ascii('GIF87a')) || startsWithAt(bytes, ascii('GIF89a'));

const webp: Signature = (bytes) =>
  startsWithAt(bytes, ascii('RIFF')) && startsWithAt(bytes, ascii('WEBP'), 8);

const bmp: Signature = (bytes) => startsWithAt(bytes, ascii('BM'));

/** Little-endian and big-endian TIFF. */
const tiff: Signature = (bytes) =>
  startsWithAt(bytes, [0x49, 0x49, 0x2a, 0x00]) || startsWithAt(bytes, [0x4d, 0x4d, 0x00, 0x2a]);

/** HEIF brands at byte 8 after `ftyp` at byte 4. */
const HEIC_BRANDS = ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'].map(ascii);

const heic: Signature = (bytes) =>
  startsWithAt(bytes, ascii('ftyp'), 4) &&
  HEIC_BRANDS.some((brand) => startsWithAt(bytes, brand, 8));

const PDF_HEADER = ascii('%PDF-');

/** A PDF header may come anywhere in the bytes read, as PDF readers accept. */
const pdf: Signature = (bytes) => {
  for (let offset = 0; offset + PDF_HEADER.length <= bytes.length; offset += 1) {
    if (startsWithAt(bytes, PDF_HEADER, offset)) return true;
  }
  return false;
};

/**
 * The table of the contract. `heif` is not in the thumbnail extensions, so it
 * is not here either; when it is added, it takes the `heic` signature.
 */
const SIGNATURE_OF_EXTENSION = new Map<string, Signature>([
  ['png', png],
  ['jpg', jpeg],
  ['jpeg', jpeg],
  ['gif', gif],
  ['webp', webp],
  ['bmp', bmp],
  ['tif', tiff],
  ['tiff', tiff],
  ['heic', heic],
  ['pdf', pdf],
]);
