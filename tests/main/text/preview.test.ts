import { symlinkSync, writeFileSync } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PREVIEW_SIGNATURE_BYTES,
  PREVIEW_TEXT_BYTES,
  PREVIEW_THUMBNAIL_MAX_EDGE,
} from '../../../src/main/text/limits';
import {
  type MakeThumbnail,
  PreviewFiles,
  type ThumbnailImage,
  fitWithin,
} from '../../../src/main/text/preview';
import { isEditable } from '../../../src/renderer/format';
import type { FilePreview } from '../../../src/shared/files';
import { TempTree, canTestPermissions, errorOf, value } from '../file-ops/helpers';

/** Every file opened by the service, with the bytes read from it, to see what was read. */
const reads = vi.hoisted(() => new Map<string, number>());

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle: FileHandle = await actual.open(...args);
      const path = String(args[0]);
      reads.set(path, reads.get(path) ?? 0);
      const read = handle.read.bind(handle) as (...a: unknown[]) => Promise<{ bytesRead: number }>;
      return Object.assign(handle, {
        read: async (...a: unknown[]) => {
          const result = await read(...a);
          reads.set(path, (reads.get(path) ?? 0) + result.bytesRead);
          return result;
        },
      });
    },
  };
});

/** A thumbnail the size the fake OS made, whose PNG bytes name its size. */
class FakeImage implements ThumbnailImage {
  constructor(private readonly size: { width: number; height: number }) {}
  isEmpty(): boolean {
    return this.size.width === 0 || this.size.height === 0;
  }
  getSize() {
    return this.size;
  }
  resize(options: { width: number; height: number }): ThumbnailImage {
    return new FakeImage({ width: options.width, height: options.height });
  }
  toPNG(): Uint8Array {
    return this.isEmpty()
      ? new Uint8Array()
      : new TextEncoder().encode(`${String(this.size.width)}x${String(this.size.height)}`);
  }
}

let tree: TempTree;
let thumbnails: { path: string; size: { width: number; height: number } }[];

beforeEach(() => {
  tree = new TempTree();
  thumbnails = [];
  reads.clear();
});

afterEach(() => {
  tree.remove();
});

/** A service whose OS makes thumbnails of the given size, or fails with `error`. */
function service(made: { width: number; height: number } | Error = { width: 900, height: 600 }) {
  const makeThumbnail: MakeThumbnail = (path, size) => {
    thumbnails.push({ path, size });
    return made instanceof Error ? Promise.reject(made) : Promise.resolve(new FakeImage(made));
  };
  return new PreviewFiles(makeThumbnail);
}

/** The size named by a fake thumbnail's data URL. */
function imageSize(preview: FilePreview): string {
  if (preview.kind !== 'image') throw new Error(`Expected an image, got ${preview.kind}`);
  expect(preview.dataUrl.startsWith('data:image/png;base64,')).toBe(true);
  return Buffer.from(preview.dataUrl.slice('data:image/png;base64,'.length), 'base64').toString();
}

function bytesFile(name: string, bytes: Uint8Array): string {
  const path = tree.path(name);
  writeFileSync(path, bytes);
  return path;
}

const ascii = (text: string): number[] => [...Buffer.from(text, 'latin1')];

/** The start of a file of each kind the OS makes a thumbnail of, with a byte after the signature. */
const SIGNATURES = {
  png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0],
  jpeg: [0xff, 0xd8, 0xff, 0xe0, 0],
  gif: [...ascii('GIF89a'), 0],
  webp: [...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBP'), 0],
  bmp: [...ascii('BM'), 0],
  tiff: [0x49, 0x49, 0x2a, 0x00, 0],
  heic: [0, 0, 0, 0x18, ...ascii('ftypheic'), 0],
  pdf: [...ascii('%PDF-1.7'), 0x0a],
};

/** EUC-KR bytes of `가` repeated. */
function eucKrGa(count: number): number[] {
  return Array.from({ length: count }, () => [0xb0, 0xa1]).flat();
}

describe('files.preview of text files', () => {
  it('returns the whole text of a small file, with `\\n` line breaks', async () => {
    const path = tree.file('메모.md', '# 제목\r\n본문');
    expect(value(await service().preview(path))).toEqual({ kind: 'text', text: '# 제목\n본문' });
  });

  it('treats the editor extensions as text in any case', async () => {
    for (const name of ['a.md', 'b.HTML', 'c.css', 'd.Js', 'e.TXT']) {
      const path = tree.file(name, 'hello');
      expect(value(await service().preview(path)), name).toEqual({ kind: 'text', text: 'hello' });
    }
  });

  it('uses the same text extensions as the editor (`isEditable`)', async () => {
    const names = ['a.md', 'a.html', 'a.css', 'a.js', 'a.txt', 'a.json', 'a.csv', 'a.ts', 'a.xml'];
    for (const name of names) {
      const path = tree.file(name, 'x');
      const preview = value(await service().preview(path));
      expect(preview.kind === 'text', name).toBe(isEditable(name));
    }
  });

  it('reads no more than the first 4,096 bytes of a large file', async () => {
    const big = 'a'.repeat(5 * 1024 * 1024);
    const path = tree.file('big.txt', big);

    const preview = value(await service().preview(path));

    expect(preview).toEqual({ kind: 'text', text: 'a'.repeat(PREVIEW_TEXT_BYTES) });
    expect(reads.get(await realpathOf(path))).toBe(PREVIEW_TEXT_BYTES);
  });

  it('drops a UTF-8 character cut off at the 4,096th byte', async () => {
    // `가` is three bytes, and 4,096 = 3 × 1,365 + 1.
    const path = tree.file('한글.txt', '가'.repeat(2000));
    expect(value(await service().preview(path))).toEqual({
      kind: 'text',
      text: '가'.repeat(1365),
    });
  });

  it('reads EUC-KR, dropping a character cut off at the end', async () => {
    // `a` then two-byte characters: the 4,096th byte is the first half of one.
    const path = bytesFile('옛 문서.txt', Uint8Array.from([0x61, ...eucKrGa(3000)]));
    expect(value(await service().preview(path))).toEqual({
      kind: 'text',
      text: `a${'가'.repeat(2047)}`,
    });
  });

  it('reads UTF-16 with a byte order mark, dropping a character cut off at the end', async () => {
    // An emoji is four bytes in UTF-16, and 4,096 = 2 (the mark) + 4 × 1,023 + 2.
    const body = Buffer.from('😀'.repeat(2000), 'utf16le');
    const path = bytesFile('utf16.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), body]));
    expect(value(await service().preview(path))).toEqual({
      kind: 'text',
      text: '😀'.repeat(1023),
    });
  });

  it('returns none for a file that is not text in any of the encodings', async () => {
    const path = bytesFile('binary.txt', Uint8Array.from([0x00, 0xff, 0x41, 0xff, 0xfe, 0x00]));
    expect(value(await service().preview(path))).toEqual({ kind: 'none' });
  });

  it('returns none for a small file that ends in half a character, as it is not cut off by the preview', async () => {
    const path = bytesFile('broken.txt', Uint8Array.from([0x61, 0xf0]));
    expect(value(await service().preview(path))).toEqual({ kind: 'none' });
  });

  it('returns none when invalid bytes come before the cut', async () => {
    const bytes = new Uint8Array(PREVIEW_TEXT_BYTES * 2).fill(0x61);
    bytes[100] = 0xff;
    bytes[101] = 0xff;
    const path = bytesFile('mixed.txt', bytes);
    expect(value(await service().preview(path))).toEqual({ kind: 'none' });
  });

  it('returns an empty text for an empty file', async () => {
    const path = tree.file('빈 파일.txt', '');
    expect(value(await service().preview(path))).toEqual({ kind: 'text', text: '' });
  });
});

describe('files.preview of images and PDFs', () => {
  it('returns a PNG data URL of the OS thumbnail, asking for a 512 px square', async () => {
    const path = bytesFile('사진.png', Uint8Array.from(SIGNATURES.png));
    const previews = service({ width: 400, height: 300 });

    expect(imageSize(value(await previews.preview(path)))).toBe('400x300');
    expect(thumbnails).toEqual([
      { path: await realpathOf(path), size: { width: 512, height: 512 } },
    ]);
  });

  it('makes thumbnails when the signature is the kind of the extension, in any case', async () => {
    const files: [string, number[]][] = [
      ['a.png', SIGNATURES.png],
      ['a.PNG', SIGNATURES.png],
      ['a.jpg', SIGNATURES.jpeg],
      ['a.Jpg', SIGNATURES.jpeg],
      ['a.jpeg', SIGNATURES.jpeg],
      ['a.JPEG', SIGNATURES.jpeg],
      ['a.gif', SIGNATURES.gif],
      ['a.GIF', SIGNATURES.gif],
      ['a.webp', SIGNATURES.webp],
      ['a.WebP', SIGNATURES.webp],
      ['a.bmp', SIGNATURES.bmp],
      ['a.BMP', SIGNATURES.bmp],
      ['a.heic', SIGNATURES.heic],
      ['a.HEIC', SIGNATURES.heic],
      ['a.tif', SIGNATURES.tiff],
      ['a.TIF', SIGNATURES.tiff],
      ['a.tiff', SIGNATURES.tiff],
      ['a.pdf', SIGNATURES.pdf],
      ['a.PDF', SIGNATURES.pdf],
    ];
    for (const [name, bytes] of files) {
      const path = bytesFile(name, Uint8Array.from(bytes));
      expect(value(await service().preview(path)).kind, name).toBe('image');
    }
  });

  it('shrinks a thumbnail larger than 512 px, keeping its proportions', async () => {
    const path = bytesFile('wide.jpg', Uint8Array.from(SIGNATURES.jpeg));
    expect(imageSize(value(await service({ width: 2048, height: 1536 }).preview(path)))).toBe(
      '512x384',
    );
    // Windows sizes a thumbnail by its width only, so a tall one can come back taller.
    expect(imageSize(value(await service({ width: 512, height: 1024 }).preview(path)))).toBe(
      '256x512',
    );
  });

  it('reads no more than the first 1,024 bytes of a large image to check its signature', async () => {
    const bytes = new Uint8Array(5 * 1024 * 1024);
    bytes.set(SIGNATURES.png);
    const path = bytesFile('큰 사진.png', bytes);

    expect(value(await service().preview(path)).kind).toBe('image');
    expect(reads.get(await realpathOf(path))).toBe(PREVIEW_SIGNATURE_BYTES);
  });

  it('returns none for a damaged image without asking the OS for a thumbnail', async () => {
    const path = tree.file('손상된 사진.png', 'this is not a picture');
    expect(value(await service().preview(path))).toEqual({ kind: 'none' });
    expect(thumbnails).toEqual([]);
  });

  it('returns none for an empty image file without asking the OS', async () => {
    const path = bytesFile('빈 사진.jpg', new Uint8Array());
    expect(value(await service().preview(path))).toEqual({ kind: 'none' });
    expect(thumbnails).toEqual([]);
  });

  it('returns none without asking the OS when the content is another kind than the extension says', async () => {
    // macOS Quick Look returns a generic document icon for these (AIF-59).
    const files: [string, number[]][] = [
      ['사실은 JPEG.png', SIGNATURES.jpeg],
      ['사실은 PNG.jpg', SIGNATURES.png],
      ['사실은 PDF.jpg', SIGNATURES.pdf],
      ['사실은 PNG.PDF', SIGNATURES.png],
      ['사실은 GIF.webp', SIGNATURES.gif],
      ['사실은 HEIC.tiff', SIGNATURES.heic],
    ];
    for (const [name, bytes] of files) {
      const path = bytesFile(name, Uint8Array.from(bytes));
      expect(value(await service().preview(path)), name).toEqual({ kind: 'none' });
    }
    expect(thumbnails).toEqual([]);
  });

  it('returns none for a .heif file, which is not a thumbnail extension', async () => {
    const path = bytesFile('사진.heif', Uint8Array.from(SIGNATURES.heic));
    expect(value(await service().preview(path))).toEqual({ kind: 'none' });
    expect(thumbnails).toEqual([]);
  });

  it('checks a file shorter than 1,024 bytes by all of its bytes', async () => {
    const short = bytesFile('짧은 사진.gif', Uint8Array.from(SIGNATURES.gif));
    expect(value(await service().preview(short)).kind).toBe('image');
    expect(reads.get(await realpathOf(short))).toBe(SIGNATURES.gif.length);

    const tooShort = bytesFile('잘린 사진.png', Uint8Array.from(SIGNATURES.png.slice(0, 4)));
    expect(value(await service().preview(tooShort))).toEqual({ kind: 'none' });
  });

  it('accepts a PDF header anywhere in the first 1,024 bytes, and not after them', async () => {
    const header = Uint8Array.from(SIGNATURES.pdf);
    const near = new Uint8Array(PREVIEW_SIGNATURE_BYTES);
    near.set(header, PREVIEW_SIGNATURE_BYTES - header.length);
    const late = new Uint8Array(PREVIEW_SIGNATURE_BYTES + header.length);
    late.set(header, PREVIEW_SIGNATURE_BYTES);

    expect(value(await service().preview(bytesFile('앞에 쓰레기.pdf', near))).kind).toBe('image');
    expect(value(await service().preview(bytesFile('늦은 머리말.pdf', late)))).toEqual({
      kind: 'none',
    });
  });

  it('returns none when the OS makes no thumbnail', async () => {
    const path = bytesFile('사진.heic', Uint8Array.from(SIGNATURES.heic));
    expect(value(await service(new Error('Failed to get thumbnail')).preview(path))).toEqual({
      kind: 'none',
    });
    expect(value(await service({ width: 0, height: 0 }).preview(path))).toEqual({ kind: 'none' });
  });
});

describe('fitWithin', () => {
  it('keeps the longest edge at most the limit, and no edge under one pixel', () => {
    const max = PREVIEW_THUMBNAIL_MAX_EDGE;
    expect(fitWithin({ width: 512, height: 512 }, max)).toEqual({ width: 512, height: 512 });
    expect(fitWithin({ width: 100, height: 40 }, max)).toEqual({ width: 100, height: 40 });
    expect(fitWithin({ width: 1000, height: 1000 }, max)).toEqual({ width: 512, height: 512 });
    expect(fitWithin({ width: 1023, height: 511 }, max)).toEqual({ width: 512, height: 256 });
    expect(fitWithin({ width: 10_000, height: 1 }, max)).toEqual({ width: 512, height: 1 });
  });
});

describe('files.preview of other files', () => {
  it('returns none for Office documents and other files without opening them', async () => {
    const names = [
      '보고서.docx',
      '표.xlsx',
      '발표.pptx',
      '옛 문서.doc',
      '한글.hwp',
      'a.zip',
      'a.json',
      '확장자 없음',
    ];
    for (const name of names) {
      const path = tree.file(name, 'text that is not shown');
      expect(value(await service().preview(path)), name).toEqual({ kind: 'none' });
    }
    expect(reads.size).toBe(0);
    expect(thumbnails).toEqual([]);
  });

  it('goes by the name of a symbolic link, not of the file it points to', async () => {
    const target = tree.file('원본.bin', 'hello');
    const link = tree.path('링크.txt');
    symlinkSync(target, link);
    expect(value(await service().preview(link))).toEqual({ kind: 'text', text: 'hello' });
  });
});

describe('files.preview errors', () => {
  it('refuses a folder and a relative path with invalid-input', async () => {
    const folder = tree.folder('사진.png');
    expect(errorOf(await service().preview(folder)).code).toBe('invalid-input');
    expect(errorOf(await service().preview('relative/a.txt')).code).toBe('invalid-input');
  });

  it('returns not-found for a missing file', async () => {
    const error = errorOf(await service().preview(tree.path('없음.txt')));
    expect(error).toMatchObject({ code: 'not-found', path: tree.path('없음.txt') });
  });

  it.runIf(canTestPermissions)(
    'returns access-denied for a text or image file it cannot read',
    async () => {
      const text = tree.file('잠김.txt', 'x');
      const image = bytesFile('잠김.png', Uint8Array.from(SIGNATURES.png));
      tree.chmod(text, 0o000);
      tree.chmod(image, 0o000);
      expect(errorOf(await service().preview(text)).code).toBe('access-denied');
      expect(errorOf(await service().preview(image)).code).toBe('access-denied');
      expect(thumbnails).toEqual([]);
    },
  );
});

async function realpathOf(path: string): Promise<string> {
  const { realpath } = await import('node:fs/promises');
  return realpath(path);
}
