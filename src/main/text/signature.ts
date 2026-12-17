/**
 * Whether the start of a file is an image or a PDF the OS makes a thumbnail
 * of (preview API contract "축소본을 만들기 전 형식 확인", AIF-59).
 *
 * macOS Quick Look returns a generic document icon instead of failing for a
 * file whose name says image but whose bytes do not, so `files.preview` checks
 * the bytes first. The kind of the signature does not have to match the
 * extension, as the contract says. On macOS 27 Quick Look still returns the
 * document icon for a `.png` holding a JPEG (seen in AIF-59), so such a file
 * passes this check and comes back as that icon.
 *
 * `bytes` is the start of the file, at most `PREVIEW_SIGNATURE_BYTES` long,
 * or the whole file when it is shorter.
 */
export function hasThumbnailSignature(bytes: Uint8Array): boolean {
  return IMAGE_SIGNATURES.some((matches) => matches(bytes)) || containsPdfHeader(bytes);
}

const ascii = (text: string): number[] => [...Buffer.from(text, 'latin1')];

/** Whether `bytes` holds `expected` from byte `offset`. */
function startsWithAt(bytes: Uint8Array, expected: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + expected.length) return false;
  return expected.every((byte, index) => bytes[offset + index] === byte);
}

/** HEIF brands at byte 8 after `ftyp` at byte 4. */
const HEIC_BRANDS = ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'].map(ascii);

const IMAGE_SIGNATURES: ((bytes: Uint8Array) => boolean)[] = [
  // PNG
  (bytes) => startsWithAt(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  // JPEG
  (bytes) => startsWithAt(bytes, [0xff, 0xd8, 0xff]),
  // GIF
  (bytes) => startsWithAt(bytes, ascii('GIF87a')) || startsWithAt(bytes, ascii('GIF89a')),
  // WebP
  (bytes) => startsWithAt(bytes, ascii('RIFF')) && startsWithAt(bytes, ascii('WEBP'), 8),
  // BMP
  (bytes) => startsWithAt(bytes, ascii('BM')),
  // TIFF, little-endian and big-endian
  (bytes) =>
    startsWithAt(bytes, [0x49, 0x49, 0x2a, 0x00]) || startsWithAt(bytes, [0x4d, 0x4d, 0x00, 0x2a]),
  // HEIC
  (bytes) =>
    startsWithAt(bytes, ascii('ftyp'), 4) &&
    HEIC_BRANDS.some((brand) => startsWithAt(bytes, brand, 8)),
];

const PDF_HEADER = ascii('%PDF-');

/** A PDF header may come anywhere in the bytes read, as PDF readers accept. */
function containsPdfHeader(bytes: Uint8Array): boolean {
  for (let offset = 0; offset + PDF_HEADER.length <= bytes.length; offset += 1) {
    if (startsWithAt(bytes, PDF_HEADER, offset)) return true;
  }
  return false;
}
