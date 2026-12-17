import { describe, expect, it } from 'vitest';
import { PREVIEW_SIGNATURE_BYTES } from '../../../src/main/text/limits';
import { hasThumbnailSignature } from '../../../src/main/text/signature';

const ascii = (text: string): number[] => [...Buffer.from(text, 'latin1')];
const bytes = (...parts: number[][]): Uint8Array => Uint8Array.from(parts.flat());

type Case = [name: string, start: Uint8Array];

// The signature table of the preview API contract "축소본을 만들기 전 형식 확인".
describe('hasThumbnailSignature', () => {
  it.each<Case>([
    ['PNG', bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
    ['JPEG', bytes([0xff, 0xd8, 0xff])],
    ['GIF87a', bytes(ascii('GIF87a'))],
    ['GIF89a', bytes(ascii('GIF89a'))],
    ['WebP', bytes(ascii('RIFF'), [0x24, 0, 0, 0], ascii('WEBP'))],
    ['BMP', bytes(ascii('BM'))],
    ['TIFF little-endian', bytes([0x49, 0x49, 0x2a, 0x00])],
    ['TIFF big-endian', bytes([0x4d, 0x4d, 0x00, 0x2a])],
    ...['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'].map((brand): Case => [
      `HEIC ${brand}`,
      bytes([0, 0, 0, 0x18], ascii('ftyp'), ascii(brand)),
    ]),
    ['PDF at the start', bytes(ascii('%PDF-1.4'))],
    ['PDF after other bytes', bytes(new Array<number>(500).fill(0x20), ascii('%PDF-'))],
  ])('accepts %s', (_name, start) => {
    expect(hasThumbnailSignature(start)).toBe(true);
  });

  it.each<Case>([
    ['an empty file', bytes()],
    ['text', bytes(ascii('this is not a picture'))],
    ['a PNG signature cut short', bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a])],
    [
      'a PNG signature not at the start',
      bytes([0], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    ],
    ['JPEG with two bytes only', bytes([0xff, 0xd8])],
    ['GIF of another version', bytes(ascii('GIF88a'))],
    ['RIFF that is not WebP (WAV)', bytes(ascii('RIFF'), [0, 0, 0, 0], ascii('WAVE'))],
    ['WEBP without RIFF', bytes([0, 0, 0, 0, 0, 0, 0, 0], ascii('WEBP'))],
    ['a lone B', bytes(ascii('B'))],
    ['TIFF with the wrong magic number', bytes([0x49, 0x49, 0x2b, 0x00])],
    ['an MP4 ftyp brand', bytes([0, 0, 0, 0x18], ascii('ftyp'), ascii('isom'))],
    ['an AVIF ftyp brand', bytes([0, 0, 0, 0x18], ascii('ftyp'), ascii('avif'))],
    ['a HEIC brand without ftyp', bytes([0, 0, 0, 0x18], ascii('free'), ascii('heic'))],
    ['a PDF header cut short', bytes(ascii('%PDF'))],
    ['a ZIP (Office document)', bytes([0x50, 0x4b, 0x03, 0x04])],
  ])('rejects %s', (_name, start) => {
    expect(hasThumbnailSignature(start)).toBe(false);
  });

  it('finds a PDF header that ends at the last byte read', () => {
    const start = new Uint8Array(PREVIEW_SIGNATURE_BYTES);
    start.set(ascii('%PDF-'), PREVIEW_SIGNATURE_BYTES - 5);
    expect(hasThumbnailSignature(start)).toBe(true);
  });
});
