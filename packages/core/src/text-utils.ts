/**
 * Lightweight, zero-dependency text & Bible reference helpers.
 *
 * Kept separate from `patterns-engine.ts` and `reader-utils.ts` so initial
 * Journal boot never pulls the full concordance or reader utility graphs.
 */

const BIBLE_BOOK_CANONICAL_ALIASES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['Psalms', ['psalms', 'psalm', 'psa', 'ps']],
  ['Song of Solomon', ['song of solomon', 'song of songs', 'songs', 'song', 'sng', 'sos']],
  ['Genesis', ['genesis', 'gen', 'ge']],
  ['Exodus', ['exodus', 'exod', 'exo', 'ex']],
  ['Leviticus', ['leviticus', 'lev', 'le']],
  ['Numbers', ['numbers', 'num', 'nu']],
  ['Deuteronomy', ['deuteronomy', 'deut', 'deu', 'dt']],
  ['Joshua', ['joshua', 'josh', 'jos']],
  ['Judges', ['judges', 'judg', 'jdg']],
  ['Ruth', ['ruth', 'rut']],
  ['1 Samuel', ['1 samuel', '1samuel', '1 sam', '1sam', '1sa']],
  ['2 Samuel', ['2 samuel', '2samuel', '2 sam', '2sam', '2sa']],
  ['1 Kings', ['1 kings', '1kings', '1 kgs', '1kgs', '1 ki', '1ki']],
  ['2 Kings', ['2 kings', '2kings', '2 kgs', '2kgs', '2 ki', '2ki']],
  ['1 Chronicles', ['1 chronicles', '1chronicles', '1 chr', '1chr', '1 ch', '1ch']],
  ['2 Chronicles', ['2 chronicles', '2chronicles', '2 chr', '2chr', '2 ch', '2ch']],
  ['Ezra', ['ezra', 'ezr']],
  ['Nehemiah', ['nehemiah', 'neh']],
  ['Esther', ['esther', 'esth', 'est']],
  ['Job', ['job']],
  ['Proverbs', ['proverbs', 'prov', 'prv', 'pr']],
  ['Ecclesiastes', ['ecclesiastes', 'eccl', 'ecc']],
  ['Isaiah', ['isaiah', 'isa']],
  ['Jeremiah', ['jeremiah', 'jer']],
  ['Lamentations', ['lamentations', 'lam']],
  ['Ezekiel', ['ezekiel', 'ezek', 'ezk']],
  ['Daniel', ['daniel', 'dan']],
  ['Hosea', ['hosea', 'hos']],
  ['Joel', ['joel', 'jol']],
  ['Amos', ['amos', 'amo']],
  ['Obadiah', ['obadiah', 'obad', 'oba']],
  ['Jonah', ['jonah', 'jon']],
  ['Micah', ['micah', 'mic']],
  ['Nahum', ['nahum', 'nah']],
  ['Habakkuk', ['habakkuk', 'hab']],
  ['Zephaniah', ['zephaniah', 'zeph', 'zep']],
  ['Haggai', ['haggai', 'hag']],
  ['Zechariah', ['zechariah', 'zech', 'zec']],
  ['Malachi', ['malachi', 'mal']],
  ['Matthew', ['matthew', 'matt', 'mat', 'mt']],
  ['Mark', ['mark', 'mrk', 'mk']],
  ['Luke', ['luke', 'luk', 'lk']],
  ['1 John', ['1 john', '1john', '1 jn', '1jn']],
  ['2 John', ['2 john', '2john', '2 jn', '2jn']],
  ['3 John', ['3 john', '3john', '3 jn', '3jn']],
  ['John', ['john', 'joh', 'jhn', 'jn']],
  ['Acts', ['acts', 'act']],
  ['Romans', ['romans', 'rom']],
  ['1 Corinthians', ['1 corinthians', '1corinthians', '1 cor', '1cor', '1co']],
  ['2 Corinthians', ['2 corinthians', '2corinthians', '2 cor', '2cor', '2co']],
  ['Galatians', ['galatians', 'gal']],
  ['Ephesians', ['ephesians', 'eph']],
  ['Philippians', ['philippians', 'phil', 'php']],
  ['Colossians', ['colossians', 'col']],
  ['1 Thessalonians', ['1 thessalonians', '1thessalonians', '1 thess', '1thess', '1th']],
  ['2 Thessalonians', ['2 thessalonians', '2thessalonians', '2 thess', '2thess', '2th']],
  ['1 Timothy', ['1 timothy', '1timothy', '1 tim', '1tim', '1ti']],
  ['2 Timothy', ['2 timothy', '2timothy', '2 tim', '2tim', '2ti']],
  ['Titus', ['titus', 'tit']],
  ['Philemon', ['philemon', 'phlm', 'phm']],
  ['Hebrews', ['hebrews', 'heb']],
  ['James', ['james', 'jas', 'jam']],
  ['1 Peter', ['1 peter', '1peter', '1 pet', '1pet', '1pe']],
  ['2 Peter', ['2 peter', '2peter', '2 pet', '2pet', '2pe']],
  ['Jude', ['jude', 'jud']],
  ['Revelation', ['revelation', 'rev']],
];

const BIBLE_BOOK_PREFIX_MAP = new Map<string, string>();
for (const [canonical, aliases] of BIBLE_BOOK_CANONICAL_ALIASES) {
  for (const alias of aliases) {
    BIBLE_BOOK_PREFIX_MAP.set(alias, canonical);
  }
}

const BOOK_PARSE_CACHE_MAX = 512;
const bookParseCache = new Map<string, string | null>();
const TRANSLATION_PREFIX_RE = /^(?:web|kjv|esv|niv|nrsv)[_-]+/i;
const TRAILING_TRANS_RE = /\s*\([A-Z]{2,5}\)\s*$/i;
const VERSE_PARTS_TAIL_RE = /(\d+)(?::(\d+))?(?:\s*[-–]\s*\d+)?\s*$/;

function isWordBoundaryChar(code: number): boolean {
  // Match JS \b behavior for ASCII letters/digits/underscore
  return !(
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

/**
 * Parse a canonical 66-book Bible name from a verse ref, chapter ref, or book_id
 * in O(1) time via prefix-token lookup + bounded memoization.
 */
export function parseBibleBookName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const rawStr = String(raw);
  const cached = bookParseCache.get(rawStr);
  if (cached !== undefined) return cached;

  let cleaned = rawStr.trim();
  let result: string | null = null;
  if (cleaned.length > 0) {
    if (cleaned.length > 4) {
      const ch = cleaned.charCodeAt(3);
      if (ch === 95 || ch === 45 || cleaned.charCodeAt(4) === 95 || cleaned.charCodeAt(4) === 45) {
        cleaned = cleaned.replace(TRANSLATION_PREFIX_RE, '');
      }
    }
    if (cleaned.indexOf('_') >= 0) cleaned = cleaned.replace(/_/g, ' ');
    if (cleaned.charCodeAt(cleaned.length - 1) === 41) {
      cleaned = cleaned.replace(TRAILING_TRANS_RE, '').trim();
    }
    const lower = cleaned.toLowerCase();
    // Collect up to 3 whitespace-separated token end positions
    const ends: number[] = [];
    let i = 0;
    const len = lower.length;
    while (i < len && ends.length < 3) {
      while (i < len && lower.charCodeAt(i) <= 32) i++;
      if (i >= len) break;
      const start = i;
      while (i < len && !isWordBoundaryChar(lower.charCodeAt(i))) i++;
      if (i > start) {
        ends.push(i);
      } else {
        i++;
      }
      // Collapse spaces for next token
      while (i < len && lower.charCodeAt(i) <= 32) i++;
      if (ends.length === 1 && i < len && lower.charCodeAt(i) === 46) break;
    }

    // Check longest prefix first (3 words -> 2 words -> 1 word)
    for (let k = ends.length - 1; k >= 0; k--) {
      const candidate = lower.slice(0, ends[k]).replace(/\s+/g, ' ');
      const hit = BIBLE_BOOK_PREFIX_MAP.get(candidate);
      if (hit) {
        result = hit;
        break;
      }
    }
  }

  if (bookParseCache.size >= BOOK_PARSE_CACHE_MAX) {
    const firstKey = bookParseCache.keys().next().value;
    if (firstKey !== undefined) bookParseCache.delete(firstKey);
  }
  bookParseCache.set(rawStr, result);
  return result;
}

/**
 * Parse `{ book, chapter, verse }` from a Scripture reference string.
 */
export function parseVerseRefParts(raw: string | null | undefined): {
  book: string | null;
  chapter: number | null;
  verse: number | null;
} {
  const book = parseBibleBookName(raw);
  if (!book || !raw) return { book: null, chapter: null, verse: null };
  const cleaned = String(raw).replace(TRAILING_TRANS_RE, '').trim();
  const match = VERSE_PARTS_TAIL_RE.exec(cleaned);
  if (!match) return { book, chapter: null, verse: null };
  const chapter = Number(match[1]);
  const verse = match[2] ? Number(match[2]) : null;
  return {
    book,
    chapter: Number.isFinite(chapter) ? chapter : null,
    verse: verse !== null && Number.isFinite(verse) ? verse : null,
  };
}

/**
 * Zero-allocation whitespace word counter matching `text.trim().split(/\s+/).length`.
 */
export function countReadingWords(text: string): number {
  let words = 0;
  let inWord = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    const isWs =
      c === 32 || c === 9 || c === 10 || c === 13 || c === 11 || c === 12 || c === 160;
    if (!isWs) {
      if (!inWord) {
        words++;
        inWord = true;
      }
    } else if (inWord) {
      inWord = false;
    }
  }
  return words;
}
