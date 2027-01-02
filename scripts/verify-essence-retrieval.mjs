#!/usr/bin/env node
/**
 * Unit & Parity Verification Suite for Resonance Conceptual Essence Retrieval.
 *
 * Verifies:
 *   1. Exact ByteLevel BPE tokenizer (`packages/core/src/bpe-tokenizer.ts`) —
 *      round-trip behavior on contractions, punctuation, em-dashes, newlines,
 *      special chat tokens (`<|im_start|>`, `<think>`), and optional live parity
 *      against a downloaded Hugging Face `tokenizer.json` + reference JSON.
 *   2. `perLibraryZScoreFuse` — per-library z_dense, GLOBAL z_rerank, correct
 *      alpha direction (`alpha * zDense + (1 - alpha) * zRerank`), calibrated
 *      silence, and the per-work cap (2) — applied per Bible book for
 *      Scripture (Addendum A: each Bible book is its own work). The same
 *      per-book cap for the ID-only librarian card builder is covered via
 *      `diversityWorkKey` (Addendum A extension).
 *   3. `splitJournalQueryFacets` & `extractBibleBookKey` behavior.
 *   4. `quantizeVectorInt8(vec, vec.length)` preserves full 1024d dimensions
 *      (regression test for the `reembedService.ts` 512d truncation bug).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// Compile @resonance/core to a temporary ESM directory if not already built
const tmpBuildDir = '/tmp/resonance-core-verify';
fs.rmSync(tmpBuildDir, { recursive: true, force: true });
execSync(
  `npx tsc --module commonjs --esModuleInterop --target es2022 --skipLibCheck --outDir ${tmpBuildDir} packages/core/src/bpe-tokenizer.ts packages/core/src/embedding.ts packages/core/src/bible-canon.ts packages/core/src/types.ts packages/core/src/epub-pdf-enhancements.ts packages/core/src/document-parsers.ts`,
  { cwd: ROOT, stdio: 'pipe' }
);

const bpeMod = await import(`file://${tmpBuildDir}/bpe-tokenizer.js`);
const embMod = await import(`file://${tmpBuildDir}/embedding.js`);
const canonMod = await import(`file://${tmpBuildDir}/bible-canon.js`);
const docMod = await import(`file://${tmpBuildDir}/document-parsers.js`);

let passed = 0;
function test(name, fn) {
  fn();
  console.log(`  PASS  ${name}`);
  passed++;
}
async function asyncTest(name, fn) {
  await fn();
  console.log(`  PASS  ${name}`);
  passed++;
}

console.log('\n=== Resonance Conceptual Essence Retrieval Verification ===\n');

// ── 1. Multi-facet splitter & Bible book key ────────────────────────────────
test('splitJournalQueryFacets separates multi-sentence journal cleanly', () => {
  const entry =
    "Drove Mom to her third appointment this week. She asked me the same question four times in the car and I answered it gentle every time. This is the long goodbye and nobody trains you for it.";
  const facets = embMod.splitJournalQueryFacets(entry, 5);
  assert.equal(facets[0], entry);
  assert.ok(facets.length >= 4, `Expected >=4 facets, got ${facets.length}`);
  assert.ok(facets.some((f) => f.includes('long goodbye')));
});

test('extractBibleBookKey normalizes WEB/KJV refs and numbered books', () => {
  assert.equal(embMod.extractBibleBookKey('Psalms 42:1 (WEB)'), 'psalms');
  assert.equal(embMod.extractBibleBookKey('Psalm 127:2'), 'psalms');
  assert.equal(embMod.extractBibleBookKey('1 Corinthians 10:13 (WEB)'), '1 corinthians');
  assert.equal(embMod.extractBibleBookKey('Song of Songs 2:15'), 'song of solomon');
  assert.equal(embMod.extractBibleBookKey('WEB_2_Corinthians'), '2 corinthians');
});

// ── 2. Fixed perLibraryZScoreFuse (global zRerank, alpha, per-book cap) ────
test('perLibraryZScoreFuse uses GLOBAL zRerank (weak library cannot beat strong library)', () => {
  // All Scripture candidates score poorly on reranker (P~0.02); Witnesses score strongly (P~0.80)
  const cands = [
    { id: 's1', workId: 'web', library: 'scripture', bibleBook: 'job', denseScore: 0.55, rerankProb: 0.03, rerankLogit: -3.48 },
    { id: 's2', workId: 'web', library: 'scripture', bibleBook: 'ezekiel', denseScore: 0.50, rerankProb: 0.01, rerankLogit: -4.60 },
    { id: 'w1', workId: 'augustine', library: 'witness', denseScore: 0.62, rerankProb: 0.85, rerankLogit: 1.73 },
    { id: 'w2', workId: 'kempis', library: 'witness', denseScore: 0.58, rerankProb: 0.78, rerankLogit: 1.27 },
  ];
  const res = embMod.perLibraryZScoreFuse(cands, { alpha: 0.40, topK: 4 });
  assert.equal(res.silent, false);
  // Under the OLD buggy per-lib zRerank, s1 got zRerank=+1.0 and tied w1!
  // Under the FIXED global zRerank, both strong Witnesses rank above weak Scripture.
  assert.equal(res.results[0].id, 'w1');
  assert.equal(res.results[1].id, 'w2');
  assert.ok(res.results[0].zRerank > 0 && res.results[2].zRerank < 0);
});

test('perLibraryZScoreFuse treats each Bible book as its own work — 2 per book, no total Scripture ceiling (Addendum A)', () => {
  const mk = (id, workId, library, bibleBook, s) => ({
    id,
    workId,
    library,
    bibleBook,
    denseScore: s,
    rerankProb: s,
    rerankLogit: Math.log(s / (1 - s)),
  });
  // 3+ passages from EACH of two Bible books (all sharing workId 'web'),
  // plus 3 passages from a single library work.
  const cands = [
    mk('p1', 'web', 'scripture', 'psalms', 0.95),
    mk('p2', 'web', 'scripture', 'psalms', 0.94),
    mk('p3', 'web', 'scripture', 'psalms', 0.93),
    mk('m1', 'web', 'scripture', 'matthew', 0.92),
    mk('m2', 'web', 'scripture', 'matthew', 0.91),
    mk('m3', 'web', 'scripture', 'matthew', 0.9),
    mk('a1', 'augustine', 'witness', null, 0.89),
    mk('a2', 'augustine', 'witness', null, 0.88),
    mk('a3', 'augustine', 'witness', null, 0.87),
  ];
  const res = embMod.perLibraryZScoreFuse(cands, { alpha: 0.6, topK: 10 });
  assert.equal(res.silent, false);
  const scripture = res.results.filter((r) => r.library === 'scripture');
  // ≤2 per Bible book…
  assert.equal(scripture.filter((r) => r.bibleBook === 'psalms').length, 2);
  assert.equal(scripture.filter((r) => r.bibleBook === 'matthew').length, 2);
  // …but Scripture CAN exceed 2 in total (no whole-Bible ceiling)…
  assert.equal(scripture.length, 4);
  // …and a single library work is still capped at 2.
  assert.equal(res.results.filter((r) => r.workId === 'augustine').length, 2);
  assert.deepEqual(
    new Set(res.results.map((r) => r.id)),
    new Set(['p1', 'p2', 'm1', 'm2', 'a1', 'a2'])
  );
});

test('diversityWorkKey counts Scripture per Bible book, everything else per work (Addendum A)', () => {
  assert.equal(embMod.diversityWorkKey('scripture', 'web', 'psalms'), 'bible:psalms');
  // Unidentified Bible book falls back to the shared workId — capped, never uncapped.
  assert.equal(embMod.diversityWorkKey('scripture', 'web', null), 'web');
  assert.equal(embMod.diversityWorkKey('witness', 'augustine', null), 'augustine');
  assert.equal(embMod.diversityWorkKey('personal', 'my-journal-book', null), 'my-journal-book');
});

test('librarian card-builder cap: 2 per Bible book, no total Scripture ceiling (Addendum A extension)', () => {
  // buildCardsFromLibrarianSelection lives in the React-Native service layer
  // and cannot be imported into this Node harness, so this case exercises the
  // exact capping logic it runs — diversityWorkKey over extractBibleBookKey
  // (from each hit's source), counted against OFFLINE_ENGINE_MANIFEST.perWorkCap
  // — and the wiring test below pins the function itself to that logic.
  const perWorkCap = embMod.OFFLINE_ENGINE_MANIFEST.perWorkCap;
  const mkHit = (library, workId, source) => ({ library, workId, source });
  const hits = [
    mkHit('scripture', 'web', 'Psalms 1:1 (WEB)'),
    mkHit('scripture', 'web', 'Psalms 2:1 (WEB)'),
    mkHit('scripture', 'web', 'Psalms 3:1 (WEB)'),
    mkHit('scripture', 'web', 'Matthew 1:1 (WEB)'),
    mkHit('scripture', 'web', 'Matthew 2:1 (WEB)'),
    mkHit('scripture', 'web', 'Matthew 3:1 (WEB)'),
    mkHit('witness', 'augustine', 'Augustine — Confessions'),
    mkHit('witness', 'augustine', 'Augustine — Confessions'),
    mkHit('witness', 'augustine', 'Augustine — Confessions'),
  ];
  const counts = new Map();
  const selected = [];
  for (const hit of hits) {
    const key = embMod.diversityWorkKey(
      hit.library,
      hit.workId,
      hit.library === 'scripture' ? embMod.extractBibleBookKey(hit.source) : null
    );
    const c = counts.get(key) ?? 0;
    if (c >= perWorkCap) continue;
    counts.set(key, c + 1);
    selected.push(hit);
  }
  const scripture = selected.filter((h) => h.library === 'scripture');
  // ≤2 per Bible book…
  assert.equal(scripture.filter((h) => h.source.startsWith('Psalms')).length, 2);
  assert.equal(scripture.filter((h) => h.source.startsWith('Matthew')).length, 2);
  // …but Scripture CAN exceed 2 in total (no whole-Bible ceiling)…
  assert.equal(scripture.length, 4);
  // …and a single library work is still capped at 2.
  assert.equal(selected.filter((h) => h.workId === 'augustine').length, 2);
});

test('buildCardsFromLibrarianSelection is wired to diversityWorkKey (Addendum A extension)', () => {
  const embDir = path.join(ROOT, 'apps/mobile/src/embedding');
  const src = fs
    .readdirSync(embDir)
    .filter((f) => f.startsWith('resonance') && f.endsWith('.ts'))
    .map((f) => fs.readFileSync(path.join(embDir, f), 'utf8'))
    .join('\n');
  const start = src.indexOf('function buildCardsFromLibrarianSelection');
  assert.ok(start >= 0, 'buildCardsFromLibrarianSelection not found in resonance modules');
  const body = src.slice(start, src.indexOf('\n}\n', start));
  assert.ok(
    body.includes('diversityWorkKey'),
    'card builder must count Scripture per Bible book via diversityWorkKey'
  );
  assert.ok(
    !body.includes('bibleBookCounts'),
    'card builder must not keep the old ≤1-per-book bibleBookCounts cap'
  );
});

test('perLibraryZScoreFuse honors calibrated silence threshold', () => {
  const cands = [
    { id: 's1', workId: 'web', library: 'scripture', bibleBook: 'job', denseScore: 0.60, rerankProb: 0.02, rerankLogit: -3.9 },
  ];
  const res = embMod.perLibraryZScoreFuse(cands, { silenceThreshold: 0.06 });
  assert.equal(res.silent, true);
  assert.equal(res.results.length, 0);
});

// ── 3. Full-dimension int8 quantization regression test (reembedService 512d bug) ─
test('quantizeVectorInt8 preserves full 1024d vectors when targetDim = vec.length', () => {
  const vec = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) vec[i] = Math.sin(i * 0.13);
  const { quantized, scale } = embMod.quantizeVectorInt8(vec, vec.length);
  assert.equal(quantized.length, 1024);
  const recon = embMod.dequantizeVectorInt8(quantized, scale);
  const cos = embMod.cosineSimilarity(vec, recon);
  assert.ok(cos > 0.999, `Expected >0.999 cosine after int8 round-trip, got ${cos}`);
});

test('reembedService.ts passes explicit vec.length at all quantizeVectorInt8 call sites', () => {
  const src = fs.readFileSync(path.join(ROOT, 'apps/mobile/src/openrouter/reembedService.ts'), 'utf8');
  const bareCalls = src.match(/quantizeVectorInt8\([^,)]+\)/g) ?? [];
  assert.equal(bareCalls.length, 0, `Found bare 512d-truncating quantizeVectorInt8 calls: ${bareCalls.join(', ')}`);
});

// ── 4. ByteLevel BPE Tokenizer unit & optional live HF parity test ──────────
test('parseHuggingFaceTokenizer + encodeBpeText handles special tokens and merges', () => {
  const miniTokJson = {
    model: {
      type: 'BPE',
      vocab: {
        'H': 1, 'e': 2, 'l': 3, 'o': 4, 'He': 5, 'll': 6, 'llo': 7, 'Hello': 8,
        '\u0120': 9, 'w': 10, 'r': 11, 'd': 12, '\u0120w': 13, 'or': 14, 'ld': 15,
        '\u0120world': 16, '!': 17, '\u010a': 18, '\u0120the': 19,
      },
      merges: ['H e', 'l l', 'll o', 'He llo', '\u0120 w', 'o r', 'l d', '\u0120w or', '\u0120wor ld'],
    },
    added_tokens: [
      { id: 100, content: '<|im_start|>', special: true },
      { id: 101, content: '<|im_end|>', special: true },
    ],
  };
  const tok = bpeMod.parseHuggingFaceTokenizer(miniTokJson, 64);
  assert.ok(tok && tok.isByteLevel);
  const enc = bpeMod.encodeBpeText(tok, '<|im_start|>Hello world!\n<|im_end|>');
  assert.deepEqual(enc.inputIds, [100, 8, 16, 17, 18, 101]);
});

// Optional live parity check against real Hugging Face tokenizer.json + reference IDs
const paritySpecPath = process.env.HF_TOKENIZER_PARITY_JSON;
if (paritySpecPath && fs.existsSync(paritySpecPath)) {
  const spec = JSON.parse(fs.readFileSync(paritySpecPath, 'utf8'));
  const tokJson = JSON.parse(fs.readFileSync(spec.tokenizerJsonPath, 'utf8'));
  const tok = bpeMod.parseHuggingFaceTokenizer(tokJson, spec.maxLen ?? 512);
  assert.ok(tok, 'Failed to parse real Hugging Face tokenizer.json');
  let exact = 0;
  const mismatches = [];
  for (const tc of spec.cases) {
    const got = bpeMod.encodeBpeText(tok, tc.text, spec.maxLen ?? 512).inputIds;
    const eq = got.length === tc.expectedIds.length && got.every((v, i) => v === tc.expectedIds[i]);
    if (eq) exact++;
    else mismatches.push({ id: tc.id, expectedLen: tc.expectedIds.length, gotLen: got.length });
  }
  console.log(`  INFO  Real HF Tokenizer parity (${spec.name}): ${exact}/${spec.cases.length} exact matches`);
  if (mismatches.length > 0) {
    console.log('  INFO  Sample mismatches:', JSON.stringify(mismatches.slice(0, 5)));
  }
  assert.ok(exact / spec.cases.length >= 0.96, `Expected >=96% exact HF BPE parity, got ${exact}/${spec.cases.length}`);
  passed++;
}

test('parseScriptureReference handles ranges, abbreviations, single-chapter books, and rejects garbage', () => {
  assert.deepEqual(canonMod.parseScriptureReference('Psalms 42:1-5'), {
    bookName: 'Psalms',
    chapter: 42,
    verseStart: 1,
    verseEnd: 5,
  });
  assert.deepEqual(canonMod.parseScriptureReference('Psalm 127:2 (WEB)'), {
    bookName: 'Psalms',
    chapter: 127,
    verseStart: 2,
    verseEnd: 2,
  });
  assert.deepEqual(canonMod.parseScriptureReference('1 Kings 19:4–12'), {
    bookName: '1 Kings',
    chapter: 19,
    verseStart: 4,
    verseEnd: 12,
  });
  assert.deepEqual(canonMod.parseScriptureReference('1 Cor. 13:4-7'), {
    bookName: '1 Corinthians',
    chapter: 13,
    verseStart: 4,
    verseEnd: 7,
  });
  assert.deepEqual(canonMod.parseScriptureReference('Song of Songs 2:8-14'), {
    bookName: 'Song of Solomon',
    chapter: 2,
    verseStart: 8,
    verseEnd: 14,
  });
  assert.deepEqual(canonMod.parseScriptureReference('Jude 22'), {
    bookName: 'Jude',
    chapter: 1,
    verseStart: 22,
    verseEnd: 22,
  });
  assert.deepEqual(canonMod.parseScriptureReference('Psalm 23'), {
    bookName: 'Psalms',
    chapter: 23,
    verseStart: null,
    verseEnd: null,
  });
  assert.equal(canonMod.parseScriptureReference('Augustine Confessions 9:12'), null);
  assert.equal(canonMod.parseScriptureReference(''), null);
});

test('Canonical Recall defaults to ~deepseek/deepseek-flash-latest with fast non-thinking tuning', () => {
  assert.equal(embMod.DEFAULT_OPENROUTER_CANONICAL_RECALL_MODEL, '~deepseek/deepseek-flash-latest');
  assert.equal(embMod.DEFAULT_OPENROUTER_LIBRARIAN_MODEL, '~deepseek/deepseek-flash-latest');
  const dsTuning = embMod.getCanonicalModelRequestTuning('~deepseek/deepseek-flash-latest');
  assert.deepEqual(dsTuning.reasoning, { enabled: false });
  assert.ok(dsTuning.maxTokens >= 600);
  const emberTuning = embMod.getCanonicalModelRequestTuning('meta/muse-ember');
  assert.deepEqual(emberTuning.reasoning, { effort: 'low' });
  assert.ok(emberTuning.maxTokens >= 1500);
});

test('Mobile and Web OpenRouter chat clients enforce strict ZDR (data_collection: deny + zdr: true)', () => {
  const mobileClient = fs.readFileSync(
    path.join(ROOT, 'apps/mobile/src/openrouter/openrouterClient.ts'),
    'utf8'
  );
  const webClient = fs.readFileSync(
    path.join(ROOT, 'apps/web/lib/essence-search.ts'),
    'utf8'
  );
  assert.ok(
    mobileClient.includes("data_collection: 'deny', zdr: true"),
    'Mobile OpenRouter client must enforce both data_collection: deny and zdr: true on chat completions'
  );
  assert.ok(
    webClient.includes("data_collection: 'deny', zdr: true"),
    'Web essence-search client must enforce both data_collection: deny and zdr: true'
  );
});

test('Gemini Embedding 2 (1024d multimodal) is default OpenRouter embedder & decodeStoredVector handles INT8 + Float32', () => {
  assert.equal(embMod.DEFAULT_OPENROUTER_EMBEDDING_MODEL, 'google/gemini-embedding-2');
  assert.equal(embMod.getPreferredOpenRouterEmbedDim('google/gemini-embedding-2'), 1024);
  assert.equal(embMod.modelSupportsMultimodalEmbeddings('google/gemini-embedding-2'), true);
  assert.equal(embMod.isVoyage4SharedSpace('google/gemini-embedding-2'), false);
  assert.equal(embMod.getVectorSpaceId('google/gemini-embedding-2'), 'google/gemini-embedding-2');

  // Round-trip INT8 1024d row (vector_blob = null)
  const raw1024 = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) raw1024[i] = Math.cos(i * 0.07);
  const { quantized, scale } = embMod.quantizeVectorInt8(raw1024, 1024);
  const qBytes = new Uint8Array(quantized.buffer, quantized.byteOffset, quantized.byteLength);
  const decodedInt8 = embMod.decodeStoredVector({
    dim: 1024,
    scale,
    vector_int8: qBytes,
    vector_blob: null,
  });
  assert.ok(decodedInt8 && decodedInt8.length === 1024);
  assert.ok(embMod.cosineSimilarity(raw1024, decodedInt8) > 0.999);

  // Round-trip legacy Float32 vector_blob row (vector_int8 = null)
  const raw512 = new Float32Array(512);
  for (let i = 0; i < 512; i++) raw512[i] = Math.sin(i * 0.11);
  const blob = new Uint8Array(embMod.vectorToBlob(raw512));
  const decodedBlob = embMod.decodeStoredVector({
    dim: 512,
    scale: null,
    vector_int8: null,
    vector_blob: blob,
  });
  assert.ok(decodedBlob && decodedBlob.length === 512);
  assert.ok(embMod.cosineSimilarity(raw512, decodedBlob) > 0.99999);

  // Truncated INT8 row with no blob returns null safely
  assert.equal(
    embMod.decodeStoredVector({
      dim: 1024,
      scale,
      vector_int8: qBytes.subarray(0, 512),
      vector_blob: null,
    }),
    null
  );
});

test('Dual-space offline redundancy, Patterns/Bookshelf isolation & multimodal photo re-embed invariants hold', () => {
  const patternsSrc = fs.readFileSync(
    path.join(ROOT, 'apps/mobile/src/embedding/patternsService.ts'),
    'utf8'
  );
  assert.ok(patternsSrc.includes('decodeStoredVector'), 'patternsService must decode vector_int8 & vector_blob');
  assert.ok(patternsSrc.includes('WHERE model_id IN'), 'patternsService must isolate vector spaces by model_id');
  assert.ok(patternsSrc.includes("'photo'"), 'patternsService must include photo/voice/video diary segments');

  const bookshelfSrc = fs.readFileSync(
    path.join(ROOT, 'apps/mobile/src/embedding/offlinePatternsStore.ts'),
    'utf8'
  );
  assert.ok(bookshelfSrc.includes('decodeStoredVector'), 'offlinePatternsStore must decode vector_int8 & vector_blob');
  assert.ok(bookshelfSrc.includes('AND model_id IN'), 'offlinePatternsStore must filter passage_vectors by model_id');

  const reembedSrc = fs.readFileSync(
    path.join(ROOT, 'apps/mobile/src/openrouter/reembedService.ts'),
    'utf8'
  );
  assert.ok(
    reembedSrc.includes('embedMultimodalViaOpenRouter'),
    'reembedService must re-embed existing diary photos multimodally'
  );

  const embDir = path.join(ROOT, 'apps/mobile/src/embedding');
  const resSrc = fs
    .readdirSync(embDir)
    .filter((f) => f.startsWith('resonance') && f.endsWith('.ts'))
    .map((f) => fs.readFileSync(path.join(embDir, f), 'utf8'))
    .join('\n');
  assert.ok(resSrc.includes('loadedMatricesBySpace'), 'resonance modules must cache matrices per vector space');
  assert.ok(resSrc.includes('mirrorSegmentVectorLocally'), 'resonance modules must mirror cloud segments to local Voyage-4-Nano');

  const hlSrc = fs.readFileSync(
    path.join(ROOT, 'apps/mobile/src/embedding/highlightEmbeddingService.ts'),
    'utf8'
  );
  assert.ok(hlSrc.includes('mirrorHighlightVectorLocally'), 'highlightEmbeddingService must mirror cloud highlights to local Voyage-4-Nano');
});

test('Chunked bytesToBase64 & base64ToBytes round-trip 64 KB binary buffer cleanly', () => {
  const buf = new Uint8Array(65537);
  for (let i = 0; i < buf.length; i++) buf[i] = (i * 73 + 19) & 0xff;
  const b64 = docMod.bytesToBase64(buf);
  assert.equal(b64, Buffer.from(buf).toString('base64'));
  const roundTripped = docMod.base64ToBytes(b64);
  assert.equal(roundTripped.length, buf.length);
  for (let i = 0; i < buf.length; i++) {
    if (roundTripped[i] !== buf[i]) {
      assert.fail(`Mismatch at byte ${i}`);
    }
  }
});

await asyncTest(
  'extractDocumentFromBytesAsync parses FlateDecode PDF text, skips font/image streams, reports progress, and supports cancellation',
  async () => {
    const textContent =
      'BT /F1 12 Tf 72 720 Td (Grace and peace be multiplied to you through the knowledge of God.) Tj ET\n' +
      'BT /F1 12 Tf 72 700 Td (Let us walk humbly in quiet trust each morning.) Tj ET';
    const compressedText = zlib.deflateSync(Buffer.from(textContent, 'latin1'));
    // Deliberately bogus binary payloads inside an embedded font (/Length1) and image (/Subtype /Image)
    // stream — the parser MUST skip them before calling inflateZlib!
    const fakeFontBinary = Buffer.alloc(16_384, 0xff);
    const fakeImageBinary = Buffer.alloc(8_192, 0xaa);

    const pdfParts = [
      Buffer.from('%PDF-1.5\n1 0 obj\n<< /Title (Morning Meditations) /Author (Test Author) >>\nendobj\n', 'latin1'),
      Buffer.from(`2 0 obj\n<< /Length ${fakeFontBinary.length} /Length1 40000 /Filter /FlateDecode >>\nstream\n`, 'latin1'),
      fakeFontBinary,
      Buffer.from('\nendstream\nendobj\n', 'latin1'),
      Buffer.from(`3 0 obj\n<< /Type /XObject /Subtype /Image /Width 600 /Height 800 /Filter /FlateDecode /Length ${fakeImageBinary.length} >>\nstream\n`, 'latin1'),
      fakeImageBinary,
      Buffer.from('\nendstream\nendobj\n', 'latin1'),
      Buffer.from(`4 0 obj\n<< /Length ${compressedText.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'),
      compressedText,
      Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
    ];
    const pdfBytes = new Uint8Array(Buffer.concat(pdfParts));

    const progressValues = [];
    const extracted = await docMod.extractDocumentFromBytesAsync(
      pdfBytes,
      'morning-meditations.pdf',
      'pdf',
      {
        onProgress: (p) => progressValues.push(p),
      }
    );

    assert.equal(extracted.format, 'pdf');
    assert.equal(extracted.detectedMetadata.title, 'Morning Meditations');
    assert.ok(extracted.blocks.length >= 1, 'Expected at least 1 extracted PDF block');
    assert.ok(
      extracted.rawText.includes('Grace and peace be multiplied'),
      `Extracted text missing expected prose: ${extracted.rawText}`
    );
    assert.ok(progressValues.length >= 1, 'Expected onProgress callbacks during async PDF extraction');
    assert.equal(progressValues[progressValues.length - 1], 1, 'Expected final progress to reach 1');

    // Verify cooperative cancellation aborts cleanly
    let cancelledError = null;
    try {
      await docMod.extractDocumentFromBytesAsync(pdfBytes, 'morning-meditations.pdf', 'pdf', {
        isCancelled: () => true,
      });
    } catch (err) {
      cancelledError = err;
    }
    assert.ok(cancelledError, 'Expected isCancelled() to abort async extraction');
  }
);

test('Non-blocking Stage 1 loading & separate Stage 2 background embedding invariants hold', () => {
  const modalSrc = fs.readFileSync(
    path.join(ROOT, 'apps/mobile/src/components/PersonalLibraryImportModal.tsx'),
    'utf8'
  );
  const pickBlockMatch = modalSrc.match(/const handlePickFiles = async \(\) => \{[\s\S]*?\n  \};/);
  assert.ok(pickBlockMatch, 'handlePickFiles must exist');
  assert.ok(
    pickBlockMatch[0].includes('startBatchImport(added)') && pickBlockMatch[0].includes('handleClose()'),
    'handlePickFiles must immediately queue non-blocking startBatchImport(added) and close the modal'
  );
  assert.ok(
    !pickBlockMatch[0].includes('handleInspectFile'),
    'handlePickFiles must NOT block on handleInspectFile while keeping the modal open'
  );

  const serviceSrc = fs.readFileSync(
    path.join(ROOT, 'apps/mobile/src/personal/personalLibraryService.ts'),
    'utf8'
  );
  assert.ok(serviceSrc.includes('stageContentUriLocally'), 'personalLibraryService must stage Android content:// URIs via native copyAsync');
  assert.ok(serviceSrc.includes('peekHeaderFormatAsync'), 'personalLibraryService must detect format via fast 256-byte header peek in pickFiles');
  assert.ok(serviceSrc.includes('extractDocumentFromBytesAsync'), 'personalLibraryService must use cooperative async-yielding document parser');
  assert.ok(serviceSrc.includes('lastImportedWork'), 'personalLibraryService must surface Stage 1 completion via lastImportedWork');

  const rootNavSrc = fs.readFileSync(
    path.join(ROOT, 'apps/mobile/src/navigation/RootNavigator.tsx'),
    'utf8'
  );
  assert.ok(rootNavSrc.includes('BackgroundActivityBar'), 'RootNavigator must mount global non-blocking BackgroundActivityBar');

  const barSrc = fs.readFileSync(
    path.join(ROOT, 'apps/mobile/src/components/BackgroundActivityBar.tsx'),
    'utf8'
  );
  assert.ok(barSrc.includes('pointerEvents="box-none"'), 'BackgroundActivityBar must never block touches on the rest of the app');
  assert.ok(barSrc.includes('Stage 1 of 2'), 'BackgroundActivityBar must clearly distinguish Stage 1 loading from Stage 2 embedding');
  assert.ok(barSrc.includes('useReembedStore'), 'BackgroundActivityBar must also surface active library re-embedding');
  assert.ok(barSrc.includes('MinimizedProgressCircle'), 'BackgroundActivityBar must collapse into a compact circular progress indicator');
  assert.ok(barSrc.includes('AUTO_MINIMIZE_DELAY_MS'), 'BackgroundActivityBar must auto-minimize long-running embedding so it never covers app content');
});

test('Android dataSync Foreground Service keep-alive plugin & uninterrupted background embedding invariants hold', () => {
  const appJson = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'apps/mobile/app.json'), 'utf8')
  );
  assert.ok(
    appJson.expo.plugins.includes('./plugins/withBackgroundKeepAlive'),
    'app.json must register ./plugins/withBackgroundKeepAlive'
  );

  const pluginSrc = fs.readFileSync(
    path.join(ROOT, 'apps/mobile/plugins/withBackgroundKeepAlive.js'),
    'utf8'
  );
  assert.ok(pluginSrc.includes('android.permission.FOREGROUND_SERVICE'), 'Plugin must declare FOREGROUND_SERVICE');
  assert.ok(pluginSrc.includes('android.permission.FOREGROUND_SERVICE_DATA_SYNC'), 'Plugin must declare FOREGROUND_SERVICE_DATA_SYNC');
  assert.ok(pluginSrc.includes('android.permission.WAKE_LOCK'), 'Plugin must declare WAKE_LOCK');
  assert.ok(pluginSrc.includes('android.permission.POST_NOTIFICATIONS'), 'Plugin must declare POST_NOTIFICATIONS');
  assert.ok(pluginSrc.includes("android:foregroundServiceType': 'dataSync'"), 'Plugin must set foregroundServiceType=dataSync');
  assert.ok(pluginSrc.includes('ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC'), 'Kotlin service must call startForeground with FOREGROUND_SERVICE_TYPE_DATA_SYNC');
  assert.ok(pluginSrc.includes('override fun onTimeout(startId: Int, fgsType: Int)'), 'Kotlin service must handle Android 15+ dataSync onTimeout');
  assert.ok(pluginSrc.includes('PARTIAL_WAKE_LOCK'), 'Kotlin service must hold partial WakeLock while active');
  assert.ok(pluginSrc.includes('updateNotificationIfRunning'), 'Module must update running service notification without re-calling startForegroundService');
  assert.ok(pluginSrc.includes('add(ResonanceBackgroundPackage())'), 'Plugin must register ResonanceBackgroundPackage in MainApplication.kt');

  const keepAliveSrc = fs.readFileSync(
    path.join(ROOT, 'apps/mobile/src/utils/backgroundKeepAlive.ts'),
    'utf8'
  );
  assert.ok(keepAliveSrc.includes('ResonanceBackgroundService'), 'JS coordinator must bridge to NativeModules.ResonanceBackgroundService');
  assert.ok(keepAliveSrc.includes('POST_NOTIFICATIONS'), 'JS coordinator must gently request POST_NOTIFICATIONS on Android 13+');

  const personalSrc = fs.readFileSync(
    path.join(ROOT, 'apps/mobile/src/personal/personalLibraryService.ts'),
    'utf8'
  );
  assert.ok(personalSrc.includes("acquireBackgroundTask('personal_import'"), 'Stage 1 import must acquire personal_import keep-alive');
  assert.ok(personalSrc.includes("acquireBackgroundTask('personal_embed'"), 'Stage 2 embedding must acquire personal_embed keep-alive');
  assert.ok(personalSrc.includes("releaseBackgroundTask('personal_embed')"), 'Stage 2 embedding must release personal_embed keep-alive');
  assert.ok(personalSrc.includes('maxAttempts'), 'Stage 2 embedding must retry transient background network hiccups');

  const reembedSrc = fs.readFileSync(
    path.join(ROOT, 'apps/mobile/src/openrouter/reembedService.ts'),
    'utf8'
  );
  assert.ok(reembedSrc.includes("acquireBackgroundTask('library_reembed'"), 'Re-embed service must acquire library_reembed keep-alive');
  assert.ok(reembedSrc.includes("releaseBackgroundTask('library_reembed')"), 'Re-embed service must release library_reembed keep-alive');
  assert.ok(reembedSrc.includes('runWithTransientRetry'), 'Re-embed service must retry transient network errors');
  assert.ok(reembedSrc.includes('resumePendingReembed'), 'Re-embed service must persist and auto-resume interrupted jobs');

  const engineSrc = fs.readFileSync(
    path.join(ROOT, 'apps/mobile/src/packages/offlineEngineManager.ts'),
    'utf8'
  );
  assert.ok(engineSrc.includes('isBackgroundKeepAliveActive()'), 'offlineEngineManager must not pause downloads while foreground keep-alive is active');

  const appSrc = fs.readFileSync(
    path.join(ROOT, 'apps/mobile/App.tsx'),
    'utf8'
  );
  assert.ok(appSrc.includes('resumePendingReembed'), 'App.tsx must auto-resume any pending re-embed on startup/foreground');
});

console.log(`\nAll ${passed} checks passed.\n`);
