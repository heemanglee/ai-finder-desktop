import { describe, expect, it } from 'vitest';
import { PREVIEW_SIGNATURE_BYTES } from '../../../src/main/text/limits';
import { hasThumbnailSignature } from '../../../src/main/text/signature';

const ascii = (text: string): number[] => [...Buffer.from(text, 'latin1')];
const bytes = (...parts: number[][]): Uint8Array => Uint8Array.from(parts.flat());

const PNG = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG = bytes([0xff, 0xd8, 0xff]);
const GIF = bytes(ascii('GIF89a'));
const WEBP = bytes(ascii('RIFF'), [0x24, 0, 0, 0], ascii('WEBP'));
const BMP = bytes(ascii('BM'));
const TIFF = bytes([0x49, 0x49, 0x2a, 0x00]);
const HEIC = bytes([0, 0, 0, 0x18], ascii('ftyp'), ascii('heic'));
const PDF = bytes(ascii('%PDF-1.4'));

/** One signature of each kind in the contract table. */
const KINDS: Record<string, Uint8Array> = { PNG, JPEG, GIF, WEBP, BMP, TIFF, HEIC, PDF };

/** The extension and signature table of the preview API contract "축소본을 만들기 전 형식 확인". */
const KIND_OF_EXTENSION: [extension: string, kind: string][] = [
  ['png', 'PNG'],
  ['jpg', 'JPEG'],
  ['jpeg', 'JPEG'],
  ['gif', 'GIF'],
  ['webp', 'WEBP'],
  ['bmp', 'BMP'],
  ['tif', 'TIFF'],
  ['tiff', 'TIFF'],
  ['heic', 'HEIC'],
  ['pdf', 'PDF'],
];

type Case = [name: string, extension: string, start: Uint8Array];

describe('hasThumbnailSignature', () => {
  it.each(KIND_OF_EXTENSION)('accepts a .%s file with the %s signature', (extension, kind) => {
    expect(hasThumbnailSignature(extension, KINDS[kind] as Uint8Array)).toBe(true);
  });

  it('rejects every signature of another kind than the extension names', () => {
    for (const [extension, kind] of KIND_OF_EXTENSION) {
      for (const [other, start] of Object.entries(KINDS)) {
        if (other === kind) continue;
        expect(hasThumbnailSignature(extension, start), `${other} in .${extension}`).toBe(false);
      }
    }
  });

  it.each<Case>([
    ['JPEG content in .png', 'png', JPEG],
    ['PNG content in .jpg', 'jpg', PNG],
    ['PDF content in .jpg', 'jpg', PDF],
    ['PNG content in .pdf', 'pdf', PNG],
    ['GIF content in .webp', 'webp', GIF],
  ])('rejects %s', (_name, extension, start) => {
    expect(hasThumbnailSignature(extension, start)).toBe(false);
  });

  it('compares the extension in any case', () => {
    expect(hasThumbnailSignature('PNG', PNG)).toBe(true);
    expect(hasThumbnailSignature('Jpeg', JPEG)).toBe(true);
    expect(hasThumbnailSignature('HEIC', HEIC)).toBe(true);
    expect(hasThumbnailSignature('TiFf', bytes([0x4d, 0x4d, 0x00, 0x2a]))).toBe(true);
    expect(hasThumbnailSignature('PDF', PDF)).toBe(true);
    expect(hasThumbnailSignature('PNG', JPEG)).toBe(false);
  });

  it('rejects extensions outside the table, heif included', () => {
    expect(hasThumbnailSignature('heif', HEIC)).toBe(false);
    expect(hasThumbnailSignature('docx', bytes([0x50, 0x4b, 0x03, 0x04]))).toBe(false);
    expect(hasThumbnailSignature('', PNG)).toBe(false);
  });

  it.each<Case>([
    ['GIF87a', 'gif', bytes(ascii('GIF87a'))],
    ['TIFF big-endian', 'tiff', bytes([0x4d, 0x4d, 0x00, 0x2a])],
    ...['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'].map((brand): Case => [
      `HEIC brand ${brand}`,
      'heic',
      bytes([0, 0, 0, 0x18], ascii('ftyp'), ascii(brand)),
    ]),
    [
      'a PDF header after other bytes',
      'pdf',
      bytes(new Array<number>(500).fill(0x20), ascii('%PDF-')),
    ],
  ])('accepts %s', (_name, extension, start) => {
    expect(hasThumbnailSignature(extension, start)).toBe(true);
  });

  it.each<Case>([
    ['an empty .png', 'png', bytes()],
    ['text in .png', 'png', bytes(ascii('this is not a picture'))],
    ['a PNG signature cut short', 'png', PNG.subarray(0, 7)],
    ['a PNG signature not at the start', 'png', bytes([0], [...PNG])],
    ['JPEG with two bytes only', 'jpg', bytes([0xff, 0xd8])],
    ['GIF of another version', 'gif', bytes(ascii('GIF88a'))],
    ['RIFF that is not WebP (WAV)', 'webp', bytes(ascii('RIFF'), [0, 0, 0, 0], ascii('WAVE'))],
    ['WEBP without RIFF', 'webp', bytes([0, 0, 0, 0, 0, 0, 0, 0], ascii('WEBP'))],
    ['a lone B', 'bmp', bytes(ascii('B'))],
    ['TIFF with the wrong magic number', 'tif', bytes([0x49, 0x49, 0x2b, 0x00])],
    ['an MP4 ftyp brand', 'heic', bytes([0, 0, 0, 0x18], ascii('ftyp'), ascii('isom'))],
    ['an AVIF ftyp brand', 'heic', bytes([0, 0, 0, 0x18], ascii('ftyp'), ascii('avif'))],
    ['a HEIC brand without ftyp', 'heic', bytes([0, 0, 0, 0x18], ascii('free'), ascii('heic'))],
    ['a PDF header cut short', 'pdf', bytes(ascii('%PDF'))],
  ])('rejects %s', (_name, extension, start) => {
    expect(hasThumbnailSignature(extension, start)).toBe(false);
  });

  it('finds a PDF header that ends at the last byte read', () => {
    const start = new Uint8Array(PREVIEW_SIGNATURE_BYTES);
    start.set(ascii('%PDF-'), PREVIEW_SIGNATURE_BYTES - 5);
    expect(hasThumbnailSignature('pdf', start)).toBe(true);
  });
});
