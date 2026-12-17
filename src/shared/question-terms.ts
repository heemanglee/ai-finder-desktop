// Words of a question used to match file names (main) and document text (the
// indexing worker's keyword search). Both sides compare with
// `normalizeForMatch`, so they agree on what a match is.

/**
 * Lower case and Unicode NFC. macOS file names are often stored decomposed
 * (NFD), which would not match typed Korean otherwise.
 */
export function normalizeForMatch(text: string): string {
  return text.normalize('NFC').toLowerCase();
}

/**
 * Endings that close a question (`시야` → `시`, `언제야` → `언제`). They are
 * always removed, and a word left with one character is dropped below.
 */
const QUESTION_ENDINGS = ['인가요', '이에요', '이야', '인가', '예요', '야'];

/**
 * Particles removed from the end of a word, longest first, as the prototype's
 * `searchFiles` does (`체크인은` → `체크인`). A word is kept whole when removing
 * one would leave fewer than two characters, so `포도` stays `포도`.
 */
const PARTICLES = ['에서는', '에서', '으로', '은', '는', '을', '를', '에', '의', '도'];

/** Words that ask rather than describe, so matching them finds nothing useful. */
const QUESTION_WORDS = new Set([
  '알려줘',
  '찾아줘',
  '보여줘',
  '몇시',
  '언제',
  '어디',
  '어디야',
  '어디에',
  '무엇',
  '뭐야',
  '뭐지',
  '어떤',
  '어떻게',
  '있어',
  '있나요',
  '있는',
  'what',
  'where',
  'when',
  'the',
]);

function withoutEnding(word: string): string {
  for (const ending of QUESTION_ENDINGS)
    if (word.endsWith(ending)) {
      word = word.slice(0, -ending.length);
      break;
    }
  for (const particle of PARTICLES)
    if (word.endsWith(particle) && Array.from(word).length - particle.length >= 2)
      return word.slice(0, -particle.length);
  return word;
}

/**
 * The words of a question to look for, normalized, each once: `제주 숙소
 * 체크인은 몇 시야?` gives `제주`, `숙소`, `체크인`. Single characters are
 * dropped, since they match almost every name and text.
 */
export function questionTerms(question: string): string[] {
  const words = normalizeForMatch(question)
    .split(/[^\p{L}\p{N}._-]+/u)
    .map((word) => word.replace(/^[._-]+|[._-]+$/g, ''))
    .map(withoutEnding)
    .filter((word) => Array.from(word).length >= 2 && !QUESTION_WORDS.has(word));
  return [...new Set(words)];
}
