import type { SkipReason } from '../../shared/search-scope';
import { MAX_PDF_FILE_BYTES, MAX_TEXT_CHARACTERS, MAX_TEXT_FILE_BYTES } from './limits';

/** Document types whose text is searched: TXT, Markdown, and PDF with a text layer. */
export type DocumentKind = 'text' | 'pdf';

const KINDS: Record<string, DocumentKind> = {
  '.txt': 'text',
  '.md': 'text',
  '.markdown': 'text',
  '.pdf': 'pdf',
};

/** The document type of a file name, or undefined for files found by name only. */
export function documentKind(name: string): DocumentKind | undefined {
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? undefined : KINDS[name.slice(dot).toLowerCase()];
}

/** The largest file of this type whose text the worker reads. */
export function maxFileBytes(kind: DocumentKind): number {
  return kind === 'pdf' ? MAX_PDF_FILE_BYTES : MAX_TEXT_FILE_BYTES;
}

export type Extraction = { text: string } | { skip: SkipReason };

/**
 * C0 control characters other than tab and line feed. Chrome prints the space
 * of Apple SD Gothic Neo as U+0001, so a PDF set in that font alone extracts as
 * words glued together unless these become spaces.
 */
// eslint-disable-next-line no-control-regex -- matching control characters is the point.
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;

/** Cleans extracted text before chunking: line breaks, control characters, and Unicode form. */
export function normalizeText(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(CONTROL, ' ').normalize('NFC');
}

/** Extracts and normalizes a document's text, or says why it was skipped. */
export async function extractText(kind: DocumentKind, bytes: Uint8Array): Promise<Extraction> {
  if (bytes.byteLength > maxFileBytes(kind)) return { skip: 'too-large' };
  const raw = kind === 'pdf' ? await pdfText(bytes) : decodeText(bytes);
  if (typeof raw !== 'string') return raw;
  const text = normalizeText(raw);
  if (text.trim() === '') return { skip: kind === 'pdf' ? 'no-text-layer' : 'empty' };
  if (text.length > MAX_TEXT_CHARACTERS) return { skip: 'too-large' };
  return { text };
}

/** Decodes a text file: UTF-8 or UTF-16 with a byte order mark, UTF-8, then EUC-KR (CP949). */
function decodeText(bytes: Uint8Array): string | { skip: SkipReason } {
  const [a, b, c] = bytes;
  if (a === 0xef && b === 0xbb && c === 0xbf) return new TextDecoder('utf-8').decode(bytes);
  if (a === 0xff && b === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (a === 0xfe && b === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  // Older Korean Windows text files are often saved in CP949, which the WHATWG
  // "euc-kr" decoder covers.
  for (const encoding of ['utf-8', 'euc-kr']) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(bytes);
    } catch {
      // Try the next encoding.
    }
  }
  return { skip: 'unreadable' };
}

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
let pdfjs: Promise<PdfJs> | undefined;

/**
 * Loads pdfjs so that it runs as it does in Node.
 *
 * pdfjs decides once, while its modules are evaluated, whether it runs in Node,
 * and an Electron process whose `process.type` is not "browser" does not count.
 * The indexing worker is a utility process (`process.type` is "utility"), so
 * pdfjs took it for a web page: `getDocument` asked for a Web Worker script
 * (`GlobalWorkerOptions.workerSrc`) and threw (AIF-71). `process.type` is hidden
 * while both pdfjs modules load, so pdfjs takes the Node path the unit tests
 * use. Its worker module is handed over in `globalThis.pdfjsWorker`, where
 * pdfjs looks first, so it is not imported later, after `process.type` is back.
 * In Node `process.type` does not exist and nothing is hidden.
 */
async function loadPdfJs(): Promise<PdfJs> {
  const type = Object.getOwnPropertyDescriptor(process, 'type');
  if (type) Reflect.deleteProperty(process, 'type');
  try {
    const [api, worker] = await Promise.all([
      import('pdfjs-dist/legacy/build/pdf.mjs'),
      import('pdfjs-dist/legacy/build/pdf.worker.mjs'),
    ]);
    (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = worker;
    return api;
  } finally {
    if (type) Object.defineProperty(process, 'type', type);
  }
}

/** The text layer of every page. Pages are separated by a blank line. */
async function pdfText(bytes: Uint8Array): Promise<string | { skip: SkipReason }> {
  // The legacy build runs in Node without a DOM. It is loaded on first use.
  pdfjs ??= loadPdfJs().catch((error: unknown) => {
    // A failed load is not kept, or every later PDF in this worker would fail
    // with it. The next PDF loads pdfjs again.
    pdfjs = undefined;
    throw error;
  });
  const { getDocument } = await pdfjs;
  // pdfjs takes over the buffer and rejects Node Buffers, so it gets a plain Uint8Array copy.
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  try {
    const document = await task.promise;
    const pages: string[] = [];
    let length = 0;
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      const content = await page.getTextContent();
      let text = '';
      for (const item of content.items)
        if ('str' in item) text += item.str + (item.hasEOL ? '\n' : '');
      page.cleanup();
      pages.push(text);
      length += text.length;
      // Stop reading once the text is over the limit; the rest would be thrown away.
      if (length > MAX_TEXT_CHARACTERS) return { skip: 'too-large' };
    }
    return pages.join('\n\n');
  } catch {
    // Damaged files and files that need a password.
    return { skip: 'unreadable' };
  } finally {
    await task.destroy();
  }
}
