/**
 * The largest text file the editor opens or saves, in bytes (`too-large`).
 *
 * The editor is a plain textarea, whose cost per keystroke grows faster than
 * the text. Measured on 2026-12-08 in headless Chromium (Playwright 1.64,
 * Apple M5 Pro), typing into the middle of the text:
 *
 * | File size | English text (1 byte per character) | Korean text (about 2.5 bytes per character) |
 * | --------- | ------------------------------------ | ------------------------------------------- |
 * | 500 KB    | 34 ms per key                        | 16 ms per key                               |
 * | 800 KB    | 82 ms per key                        | 36 ms per key                               |
 * | 1 MB      | 122 ms per key                       | 55 ms per key                               |
 * | 2 MB      | about 340 ms per key (mixed text)    | 206 ms per key                              |
 *
 * At 800 KB even English text stays under the 100 ms at which typing starts to
 * feel slow. It is also the size up to which the indexing worker reads a TXT or
 * Markdown file (`MAX_TEXT_FILE_BYTES`), so a text file the editor refuses is
 * one the search does not read either, and every file whose text is searched
 * can be edited. Slower Windows laptops were not measured.
 */
export const MAX_EDITOR_FILE_BYTES = 800_000;

/**
 * How much of a text file `files.preview` reads, in bytes: enough to fill quick
 * look and the preview column, and one read even for a large file (preview API
 * contract "미리보기 데이터 `files.preview`", AIF-21).
 */
export const PREVIEW_TEXT_BYTES = 4_096;

/**
 * The longest edge of an image preview, in pixels. It fills the gallery's
 * large preview while keeping a photo's PNG data URL around 1 MB or less.
 */
export const PREVIEW_THUMBNAIL_MAX_EDGE = 512;

/**
 * How much of an image or PDF `files.preview` reads to check its signature
 * before asking the OS for a thumbnail, in bytes. It covers every signature in
 * the preview API contract "축소본을 만들기 전 형식 확인", including a PDF
 * header anywhere in the first 1,024 bytes, and is less than a text preview
 * reads.
 */
export const PREVIEW_SIGNATURE_BYTES = 1_024;
