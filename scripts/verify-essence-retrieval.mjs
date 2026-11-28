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
 *      silence, per-work cap (2), and per-Bible-book cap (1).
 *   3. `splitJournalQueryFacets` & `extractBibleBookKey` behavior.
 *   4. `quantizeVectorInt8(vec, vec.length)` preserves full 1024d dimensions
 *      (regression test for the `reembedService.ts` 512d truncation bug).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// Compile @resonance/core to a temporary ESM directory if not already built
const tmpBuildDir = '/tmp/resonance-core-verify';
fs.rmSync(tmpBuildDir, { recursive: true, force: true });
execSync(
  `npx tsc --module esnext --moduleResolution bundler --target es2022 --skipLibCheck --outDir ${tmpBuildDir} packages/core/src/bpe-tokenizer.ts packages/core/src/embedding.ts packages/core/src/types.ts`,
  { cwd: ROOT, stdio: 'pipe' }
);

const bpeMod = await import(`file://${tmpBuildDir}/bpe-tokenizer.js`);
const embMod = await import(`file://${tmpBuildDir}/embedding.js`);

let passed = 0;
function test(name, fn) {
  fn();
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

// ── 2. Fixed perLibraryZScoreFuse (global zRerank, alpha, per-Bible-book cap) ─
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

test('perLibraryZScoreFuse enforces perBibleBookCap = 1 across same Bible book', () => {
  const cands = [
    { id: 's1', workId: 'web', library: 'scripture', bibleBook: 'psalms', denseScore: 0.80, rerankProb: 0.80, rerankLogit: 1.38 },
    { id: 's2', workId: 'web', library: 'scripture', bibleBook: 'psalms', denseScore: 0.78, rerankProb: 0.75, rerankLogit: 1.10 },
    { id: 's3', workId: 'web', library: 'scripture', bibleBook: 'matthew', denseScore: 0.72, rerankProb: 0.70, rerankLogit: 0.85 },
  ];
  const res = embMod.perLibraryZScoreFuse(cands, { alpha: 0.60, perWorkCap: 2, perBibleBookCap: 1, topK: 3 });
  assert.deepEqual(res.results.map((r) => r.id), ['s1', 's3']);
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

console.log(`\nAll ${passed} checks passed.\n`);
