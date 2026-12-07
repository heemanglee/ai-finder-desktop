/**
 * Size limits for reading a document's text (`too-large`), set from
 * measurements on 2026-12-07 (Apple M5 Pro, Node 24, KURE-v1 Q8_0 GGUF with
 * node-llama-cpp 3.22, pdfjs-dist 6.5).
 *
 * Embedding dominates the time per document. Measured on Korean text in
 * 800-character chunks (1.9 characters per token):
 *
 * | Runtime                 | Characters per second |
 * | ----------------------- | --------------------- |
 * | Metal (GPU)             | about 29,000          |
 * | CPU, 18 threads         | about 3,900           |
 * | CPU, 4 threads          | about 2,900           |
 *
 * A Windows laptop without a usable GPU is assumed to reach about 1,000
 * characters per second. At 200,000 characters one document takes about 7
 * seconds on Metal, about 70 seconds on 4 CPU threads, and about 3 to 4 minutes
 * on that laptop, while the job can only be cancelled between documents and
 * embedding batches. 200,000 characters is about 90 A4 pages of Korean text
 * (a 72-page PDF extracted to 159,000 characters).
 */
export const MAX_TEXT_CHARACTERS = 200_000;

/**
 * TXT and Markdown files are read whole. UTF-8, UTF-16, and EUC-KR use at most
 * four bytes per character, so a larger file always has more than
 * `MAX_TEXT_CHARACTERS` characters and is skipped without reading it.
 */
export const MAX_TEXT_FILE_BYTES = MAX_TEXT_CHARACTERS * 4;

/**
 * pdfjs keeps the whole file in memory while it parses. Text extraction took
 * 1.7 seconds for a 360-page, 6.6 MB text PDF and 52 ms for a 115 MB image-only
 * PDF, whose worker memory grew by 246 MB (about 2.1 times the file). 100 MB
 * keeps one PDF at about 210 MB next to the embedding model (about 0.7 GB).
 * Larger PDFs are almost always scans without a text layer.
 */
export const MAX_PDF_FILE_BYTES = 100 * 1000 * 1000;
