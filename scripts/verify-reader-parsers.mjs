#!/usr/bin/env node
/**
 * Resonance Reader & Document Parser Verification Suite (Phase 1)
 *
 * Validates EPUB spine apparatus classification, inline span/note-badge cleanup,
 * h3–h6 TOC hygiene, PDF /Outlines bookmark extraction, and soft-hyphen repair.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const tmpBuildDir = '/tmp/resonance-parser-verify';
fs.rmSync(tmpBuildDir, { recursive: true, force: true });
execSync(
  `npx tsc --module esnext --moduleResolution bundler --target es2022 --skipLibCheck --outDir ${tmpBuildDir} ` +
    `packages/core/src/types.ts packages/core/src/bible-canon.ts ` +
    `packages/core/src/epub-pdf-enhancements.ts packages/core/src/corpus-pipeline.ts packages/core/src/reader-utils.ts`,
  { cwd: ROOT, stdio: 'pipe' }
);

const enh = await import(`file://${tmpBuildDir}/epub-pdf-enhancements.js`);
const pipeline = await import(`file://${tmpBuildDir}/corpus-pipeline.js`);
const reader = await import(`file://${tmpBuildDir}/reader-utils.js`);

let passed = 0;
function test(name, fn) {
  fn();
  console.log(`  PASS  ${name}`);
  passed++;
}

console.log('\n=== Resonance Phase 1 EPUB/PDF Parser Verification ===\n');

test('Crossway Study Bible spine classifier separates footnotes, crossrefs, studynotes, and .main.xhtml index pages', () => {
  assert.equal(enh.classifyEpubSpineRole('Text/b01.00.Genesis.footnotes.xhtml', '<html><body><h1>Footnotes</h1></body></html>', false), 'footnotes');
  assert.equal(enh.classifyEpubSpineRole('Text/b01.00.Genesis.crossrefs.xhtml', '<html><body><h1>Cross-references</h1></body></html>', false), 'crossrefs');
  assert.equal(enh.classifyEpubSpineRole('Text/b01.00.Genesis.studynotes.xhtml', '<html><body><h1>Study Notes</h1></body></html>', false), 'studynotes');
  assert.equal(
    enh.classifyEpubSpineRole(
      'Text/b01.00.Genesis.main.xhtml',
      '<html><body><p class="index"><a href="#1">Gen 1</a><a href="#2">Gen 2</a></p></body></html>',
      true
    ),
    'index'
  );
  assert.equal(enh.classifyEpubSpineRole('Text/b01.00.Genesis.text.xhtml', '<html><body><p>In the beginning</p></body></html>', false), 'primary');
});

test('Standard Ebooks & EPUB 3 semantic epub:type separates endnotes, loi, colophon, and titlepage', () => {
  assert.equal(enh.classifyEpubSpineRole('text/endnotes.xhtml', '<html epub:type="backmatter"><body epub:type="endnotes"></body></html>', true), 'footnotes');
  assert.equal(enh.classifyEpubSpineRole('text/loi.xhtml', '<html><body epub:type="loi"></body></html>', true), 'index');
  assert.equal(enh.classifyEpubSpineRole('text/colophon.xhtml', '<html><body epub:type="colophon"></body></html>', true), 'index');
  assert.equal(enh.classifyEpubSpineRole('text/part99.xhtml', '<html><body>' + '<p><a href="c1.xhtml">Back</a> note</p>'.repeat(6) + '</body></html>', false), 'footnotes');
});

test('extractInlineTextAndSpans strips [†], [^], crossref letters, noterefs and preserves exact UTF-16 spans', () => {
  const html =
    '<span class="book-name">GENESIS</span><span class="chapter-num"> 1 </span>' +
    '<a href="b01.00.Genesis.studynotes.xhtml#n1">[†]</a>In the ' +
    '<span class="crossref"><a href="b01.00.Genesis.crossrefs.xhtml#c1">a</a></span>beginning, ' +
    'the <span class="small-caps">Lord</span> spoke <em>gracious</em> and <strong>true</strong> words' +
    '<a epub:type="noteref" href="#fn1">1</a>. <span class="verse-num">2</span><a href="d311.resources.xhtml#hs01001002">[^]</a>The earth was void.';
  const { text, spans } = enh.extractInlineTextAndSpans(html);
  assert.ok(!text.includes('[†]') && !text.includes('[^]'));
  assert.ok(text.includes('In the beginning, the Lord spoke gracious and true words. 2 The earth was void.'));
  const sc = spans.find((s) => s.kind === 'smallcaps');
  const em = spans.find((s) => s.kind === 'italic');
  const strong = spans.find((s) => s.kind === 'bold');
  assert.equal(text.slice(sc.start, sc.end), 'Lord');
  assert.equal(text.slice(em.start, em.end), 'gracious');
  assert.equal(text.slice(strong.start, strong.end), 'true');
});

test('stripEpubAsideNotes removes W3C EPUB 3 pop-up <aside epub:type="footnote"> blocks', () => {
  const body = '<p>Main prose.</p><aside epub:type="footnote" id="f1"><p>Hidden footnote.</p></aside><p>More prose.</p>';
  const cleaned = enh.stripEpubAsideNotes(body);
  assert.ok(cleaned.includes('Main prose.') && cleaned.includes('More prose.'));
  assert.ok(!cleaned.includes('Hidden footnote.'));
});

test('corpus-pipeline gates divisions to h1/h2 so h3–h6 subheadings never shatter TOC', () => {
  const proc = pipeline.processPersonalDocument({
    format: 'epub',
    filename: 'confessions.epub',
    rawText: '',
    detectedMetadata: { title: 'Confessions' },
    ocrRequired: false,
    warnings: [],
    blocks: [
      { kind: 'heading', level: 1, text: 'Book I' },
      { kind: 'heading', level: 4, text: 'Footnote from Book I:1 (Back)' },
      { kind: 'paragraph', text: 'Thou hast made us for Thyself, O Lord, and our heart is restless until it rests in Thee.' },
      { kind: 'heading', level: 3, text: 'Minor Subheading' },
      { kind: 'paragraph', text: 'Great art Thou, O Lord, and greatly to be praised; great is Thy power, and Thy wisdom infinite.' },
    ],
  });
  assert.deepEqual(proc.divisions, ['Book I']);
  const doc = reader.reconstructBookDocument(
    'confessions',
    proc.chunks.map((c, i) => ({
      id: i + 1,
      book_id: 'confessions',
      chapter: c.chapter,
      verse_start: null,
      verse_end: null,
      text: c.text,
      translation: null,
      chunk_id: c.chunkIndex,
      division: c.division,
    }))
  );
  assert.equal(doc.chapters.length, 1);
  assert.equal(doc.chapters[0].title, 'Book I');
});

test('extractPdfOutlines decodes 2-level /Outlines (literal + UTF-16BE) and dehyphenatePdfText rejoins wrapped words', () => {
  const utf16Title = 'FEFF0042006F006F006B002000492014004300720065006100740069006F006E';
  const pdfStr =
    `%PDF-1.7\n` +
    `2 0 obj\n<< /Type /Outlines /First 3 0 R /Last 5 0 R >>\nendobj\n` +
    `3 0 obj\n<< /Title <${utf16Title}> /Parent 2 0 R /First 4 0 R /Next 5 0 R >>\nendobj\n` +
    `4 0 obj\n<< /Title (Chapter 1: Knowledge of God) /Parent 3 0 R >>\nendobj\n` +
    `5 0 obj\n<< /Title (Book II: Redemption) /Parent 2 0 R >>\nendobj\n%%EOF\n`;
  const outlines = enh.extractPdfOutlines(new TextEncoder().encode(pdfStr));
  assert.equal(outlines.length, 3);
  assert.deepEqual(outlines[0], { title: 'Book I—Creation', level: 1 });
  assert.deepEqual(outlines[1], { title: 'Chapter 1: Knowledge of God', level: 2 });
  assert.deepEqual(outlines[2], { title: 'Book II: Redemption', level: 1 });

  const repaired = enh.dehyphenatePdfText('God grants forgive-\nness and im- manent grace.');
  assert.equal(repaired, 'God grants forgiveness and immanent grace.');
});

console.log(`\nAll ${passed} Phase 1 parser verification checks passed.\n`);
