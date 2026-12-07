/** Characters per chunk. About 420 KURE-v1 tokens for Korean, well inside its 8,192-token window. */
const CHUNK_CHARACTERS = 800;
/** Text repeated from the end of the previous chunk, so a sentence on a boundary is found in one piece. */
const CHUNK_OVERLAP = 100;

/**
 * Splits text into chunks of at most `size` characters. It breaks at blank
 * lines, then line ends, then sentence ends, then spaces, and cuts a long word
 * only when nothing else fits. Each chunk after the first starts with up to
 * `overlap` characters from the end of the one before.
 */
export function chunkText(
  text: string,
  size = CHUNK_CHARACTERS,
  overlap = CHUNK_OVERLAP,
): string[] {
  const pieces = splitPieces(text, size);
  const chunks: string[] = [];
  let current: string[] = [];
  let length = 0;
  let fresh = 0;

  const flush = () => {
    const chunk = current.join('').trim();
    if (chunk !== '') chunks.push(chunk);
    // Carry the last pieces that fit in the overlap into the next chunk.
    const carried: string[] = [];
    let carriedLength = 0;
    for (let i = current.length - 1; i >= 0; i--) {
      const piece = current[i] ?? '';
      if (carriedLength + piece.length > overlap) break;
      carried.unshift(piece);
      carriedLength += piece.length;
    }
    current = carried;
    length = carriedLength;
    fresh = 0;
  };

  for (const piece of pieces) {
    if (length + piece.length > size && fresh > 0) flush();
    // Drop the overlap if the next piece would not fit beside it.
    if (length + piece.length > size) {
      current = [];
      length = 0;
    }
    current.push(piece);
    length += piece.length;
    fresh += 1;
  }
  if (fresh > 0) flush();
  return chunks;
}

const SEPARATORS = [/(?<=\n\n)/, /(?<=\n)/, /(?<=[.!?。]\s)/, /(?<=\s)/];

/** Splits text into pieces no longer than `size`, keeping separators so the pieces join back exactly. */
function splitPieces(text: string, size: number, level = 0): string[] {
  if (text.length <= size) return text === '' ? [] : [text];
  const separator = SEPARATORS[level];
  if (!separator) {
    const parts: string[] = [];
    for (let i = 0; i < text.length; i += size) parts.push(text.slice(i, i + size));
    return parts;
  }
  return text.split(separator).flatMap((part) => splitPieces(part, size, level + 1));
}
