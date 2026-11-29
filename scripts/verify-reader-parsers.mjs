#!/usr/bin/env node
/**
 * Resonance Reader & Document Parser Verification Suite (Phase 1)
 *
 * Validates EPUB spine apparatus classification, inline span/note-badge cleanup,
 * h3–h6 TOC hygiene, PDF /Outlines bookmark extraction, soft-hyphen repair,
 * AND end-to-end sync/async EPUB & PDF parsing via `document-parsers.ts`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

/** Build a valid Stored (method 0) ZIP buffer in memory for end-to-end EPUB tests. */
function buildStoredZip(files) {
  const localChunks = [];
  const cdChunks = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const dataBuf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(0, 8); // Stored
    lh.writeUInt32LE(0, 14);
    lh.writeUInt32LE(dataBuf.length, 18);
    lh.writeUInt32LE(dataBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    localChunks.push(lh, nameBuf, dataBuf);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt32LE(0, 16);
    cd.writeUInt32LE(dataBuf.length, 20);
    cd.writeUInt32LE(dataBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt32LE(offset, 42);
    cdChunks.push(cd, nameBuf);

    offset += lh.length + nameBuf.length + dataBuf.length;
  }

  const cdBuf = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return new Uint8Array(Buffer.concat([...localChunks, cdBuf, eocd]));
}

const tmpBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resonance-parser-verify-'));
try {
  execFileSync(
    'npx',
    [
      'tsc',
      '--module',
      'commonjs',
      '--target',
      'ES2022',
      '--esModuleInterop',
      '--skipLibCheck',
      '--outDir',
      tmpBuildDir,
      'packages/core/src/types.ts',
      'packages/core/src/bible-canon.ts',
      'packages/core/src/epub-pdf-enhancements.ts',
      'packages/core/src/document-parsers.ts',
      'packages/core/src/corpus-pipeline.ts',
      'packages/core/src/reader-utils.ts',
    ],
    { cwd: ROOT, stdio: 'pipe' }
  );

  const enh = await import(path.join(tmpBuildDir, 'epub-pdf-enhancements.js'));
  const parsers = await import(path.join(tmpBuildDir, 'document-parsers.js'));
  const pipeline = await import(path.join(tmpBuildDir, 'corpus-pipeline.js'));
  const reader = await import(path.join(tmpBuildDir, 'reader-utils.js'));

  let passed = 0;
  async function test(name, fn) {
    await fn();
    console.log(`  PASS  ${name}`);
    passed++;
  }

  console.log('\n=== Resonance Phase 1 EPUB/PDF Parser Verification ===\n');

  await test('Crossway Study Bible spine classifier separates footnotes, crossrefs, studynotes, and .main.xhtml index pages', () => {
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

  await test('Standard Ebooks & EPUB 3 semantic epub:type separates apparatus without misclassifying chapters with inline asides or "lot" in filename', () => {
    assert.equal(enh.classifyEpubSpineRole('text/endnotes.xhtml', '<html epub:type="backmatter"><body epub:type="endnotes"></body></html>', true), 'footnotes');
    assert.equal(enh.classifyEpubSpineRole('text/loi.xhtml', '<html><body epub:type="loi"></body></html>', true), 'index');
    assert.equal(enh.classifyEpubSpineRole('text/colophon.xhtml', '<html><body epub:type="colophon"></body></html>', true), 'index');
    assert.equal(enh.classifyEpubSpineRole('text/part99.xhtml', '<html><body>' + '<p><a href="c1.xhtml">Back</a> note</p>'.repeat(6) + '</body></html>', false), 'footnotes');

    // Regression: normal W3C EPUB 3 chapter containing an inline <aside epub:type="footnote"> near the top
    const chapterWithAside =
      '<html><head><title>Ch 1</title></head><body><h1>Chapter 1</h1>' +
      '<p>Main prose<a epub:type="noteref" href="#f1">1</a>.</p>' +
      '<aside epub:type="footnote" id="f1"><p>Inline note.</p></aside></body></html>';
    assert.equal(enh.classifyEpubSpineRole('Text/chapter01.xhtml', chapterWithAside, true), 'primary');

    // Regression: chapter filename containing "lot" or "cover" as part of a chapter title must stay primary
    assert.equal(enh.classifyEpubSpineRole('Text/ch04-lot.xhtml', '<html><body><h1>Lot</h1><p>Story of Lot.</p></body></html>', true), 'primary');
    assert.equal(enh.classifyEpubSpineRole('Text/lot.xhtml', '<html><body><h1>List of Tables</h1></body></html>', true), 'index');
  });

  await test('extractInlineTextAndSpans strips badges, preserves prose links, avoids smallcaps false positives, handles self-closing tags & leading <br/>', () => {
    const html =
      '<span class="book-name">GENESIS</span><span class="chapter-num"> 1 </span>' +
      '<a href="b01.00.Genesis.studynotes.xhtml#n1">[†]</a>In the ' +
      '<span class="crossref"><a href="b01.00.Genesis.crossrefs.xhtml#c1"><span class="letter">a</span></a></span>beginning, ' +
      'the <span class="small-caps">Lord</span> spoke <em>gracious</em> and <strong>true</strong> words' +
      '<a epub:type="noteref" href="#fn1">1</a>. <span class="verse-num">2</span><a href="d311.resources.xhtml#hs01001002">[^]</a><em>The</em> earth was void.';
    const { text, spans } = enh.extractInlineTextAndSpans(html);
    assert.ok(!text.includes('[†]') && !text.includes('[^]'));
    assert.ok(text.includes('In the beginning, the Lord spoke gracious and true words. 2 The earth was void.'), `Got: ${text}`);
    const sc = spans.find((s) => s.kind === 'smallcaps');
    const em1 = spans.find((s) => s.kind === 'italic');
    const em2 = spans.filter((s) => s.kind === 'italic')[1];
    const strong = spans.find((s) => s.kind === 'bold');
    assert.equal(text.slice(sc.start, sc.end), 'Lord');
    assert.equal(text.slice(em1.start, em1.end), 'gracious');
    assert.equal(text.slice(strong.start, strong.end), 'true');
    assert.equal(text.slice(em2.start, em2.end), 'The');

    // Regression: class="scripture" / class="description" must NOT trigger smallcaps
    const noFalseSc = enh.extractInlineTextAndSpans('<span class="scripture">In the beginning</span> and <span class="description">a note</span>');
    assert.equal(noFalseSc.spans.length, 0);

    // Regression: leading <br/> must not shift span offsets
    const leadBr = enh.extractInlineTextAndSpans('<br/><em>Hello</em>');
    assert.equal(leadBr.text, 'Hello');
    assert.equal(leadBr.text.slice(leadBr.spans[0].start, leadBr.spans[0].end), 'Hello');

    // Regression: self-closing XHTML tags must not leak formatting
    const selfClose = enh.extractInlineTextAndSpans('Before <i class="orn"/>after <span class="sc"/>plain');
    assert.equal(selfClose.text, 'Before after plain');
    assert.equal(selfClose.spans.length, 0);

    // Regression: single-pass entity decoding, safe invalid codepoint, & prose link preservation
    const ent = enh.extractInlineTextAndSpans('Literal &amp;lt;tag&amp;gt;&hellip; &#9999999; <a href="endnotes.xhtml#n1">See the endnote on grace</a>.');
    assert.equal(ent.text, 'Literal &lt;tag&gt;… See the endnote on grace.');
  });

  await test('stripEpubAsideNotes removes W3C EPUB 3 pop-up <aside epub:type="footnote"> blocks', () => {
    const body = '<p>Main prose.</p><aside epub:type="footnote" id="f1"><p>Hidden footnote.</p></aside><aside epub:type="notice"><p>Keep notice.</p></aside><p>More prose.</p>';
    const cleaned = enh.stripEpubAsideNotes(body);
    assert.ok(cleaned.includes('Main prose.') && cleaned.includes('More prose.') && cleaned.includes('Keep notice.'));
    assert.ok(!cleaned.includes('Hidden footnote.'));
  });

  await test('corpus-pipeline gates non-TOC h3–h6 subheadings while preserving 3-level official TOC headings', () => {
    const proc = pipeline.processPersonalDocument({
      format: 'epub',
      filename: 'confessions.epub',
      rawText: '',
      detectedMetadata: { title: 'Confessions' },
      ocrRequired: false,
      warnings: [],
      blocks: [
        { kind: 'heading', level: 1, text: 'Book I', isTocHeading: true },
        { kind: 'heading', level: 4, text: 'Footnote from Book I:1 (Back)' },
        { kind: 'paragraph', text: 'Thou hast made us for Thyself, O Lord, and our heart is restless until it rests in Thee.' },
        { kind: 'heading', level: 3, text: 'Minor Subheading' },
        { kind: 'paragraph', text: 'Great art Thou, O Lord, and greatly to be praised; great is Thy power, and Thy wisdom infinite.' },
        { kind: 'heading', level: 3, text: 'Book I — Section A — Chapter 1', isTocHeading: true },
        { kind: 'paragraph', text: 'Let me seek Thee, Lord, in calling upon Thee, and call upon Thee in believing in Thee.' },
      ],
    });
    assert.deepEqual(proc.divisions, ['Book I', 'Book I — Section A — Chapter 1']);
    assert.ok(!proc.chunks.some((c) => c.text.includes('Footnote from Book I:1 (Back)')));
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
    assert.ok(doc.chapters.some((c) => c.title === 'Book I'));
  });

  await test('extractPdfOutlines decodes UTF-16BE, balanced literal parens, /ObjStm streams, and dehyphenatePdfText preserves suspended hyphens', () => {
    const utf16Title = 'FEFF0042006F006F006B002000492014004300720065006100740069006F006E';
    const pdfStr =
      `%PDF-1.7\n` +
      `2 0 obj\n<< /Type /Outlines /First 3 0 R /Last 5 0 R >>\nendobj\n` +
      `3 0 obj\n<< /Title <${utf16Title}> /Parent 2 0 R /First 4 0 R /Next 5 0 R >>\nendobj\n` +
      `4 0 obj\n<< /Title (Chapter 1 (Knowledge of God)) /Parent 3 0 R >>\nendobj\n` +
      `5 0 obj\n<< /Title (Book II: Redemption) /Parent 2 0 R >>\nendobj\n%%EOF\n`;
    const outlines = enh.extractPdfOutlines(new TextEncoder().encode(pdfStr));
    assert.equal(outlines.length, 3);
    assert.deepEqual(outlines[0], { title: 'Book I—Creation', level: 1 });
    assert.deepEqual(outlines[1], { title: 'Chapter 1 (Knowledge of God)', level: 2 });
    assert.deepEqual(outlines[2], { title: 'Book II: Redemption', level: 1 });

    // Regression: dehyphenatePdfText rejoins line-wrap hyphens without corrupting suspended hyphens or dashes
    const repaired = enh.dehyphenatePdfText('God grants forgive-\nness in pre- and post-exilic times, grace- that is, unmerited favor.');
    assert.equal(repaired, 'God grants forgiveness in pre- and post-exilic times, grace- that is, unmerited favor.');

    // PDF 1.5+ compressed /ObjStm outline extraction
    const obj10 = '<< /Type /Outlines /First 11 0 R /Last 11 0 R >>';
    const obj11 = '<< /Title (Part I (Compressed)) /Parent 10 0 R >>';
    const header = `10 0 11 ${obj10.length + 1} `;
    const stmPayload = zlib.deflateSync(Buffer.from(`${header}${obj10}\n${obj11}`, 'latin1'));
    const objStmPdf = Buffer.concat([
      Buffer.from(`%PDF-1.5\n9 0 obj\n<< /Type /ObjStm /N 2 /First ${header.length} /Filter /FlateDecode /Length ${stmPayload.length} >>\nstream\n`, 'latin1'),
      stmPayload,
      Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
    ]);
    const stmOutlines = enh.extractPdfOutlines(new Uint8Array(objStmPdf), parsers.inflateZlib);
    assert.deepEqual(stmOutlines, [{ title: 'Part I (Compressed)', level: 1 }]);
  });

  await test('End-to-end parseEpubBytes & parseEpubBytesAsync wire apparatus separation, pending-TOC carry-forward, inline spans, and h2 demotion', async () => {
    const epubBytes = buildStoredZip({
      mimetype: 'application/epub+zip',
      'META-INF/container.xml':
        '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
      'OEBPS/content.opf': `<?xml version="1.0"?>
        <package xmlns="http://www.idpf.org/2007/opf" version="3.0">
          <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Study Bible Sample</dc:title><dc:creator>Crossway</dc:creator></metadata>
          <manifest>
            <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
            <item id="gen-idx" href="Text/b01.Genesis.main.xhtml" media-type="application/xhtml+xml"/>
            <item id="gen-txt" href="Text/b01.Genesis.text.xhtml" media-type="application/xhtml+xml"/>
            <item id="gen-fn" href="Text/b01.Genesis.footnotes.xhtml" media-type="application/xhtml+xml"/>
            <item id="gen-cr" href="Text/b01.Genesis.crossrefs.xhtml" media-type="application/xhtml+xml"/>
            <item id="gen-sn" href="Text/b01.Genesis.studynotes.xhtml" media-type="application/xhtml+xml"/>
            <item id="ch2" href="Text/ch02.xhtml" media-type="application/xhtml+xml"/>
            <item id="ch3" href="Text/ch03.xhtml" media-type="application/xhtml+xml"/>
            <item id="ch4" href="Text/ch04.xhtml" media-type="application/xhtml+xml"/>
            <item id="ch5" href="Text/ch05.xhtml" media-type="application/xhtml+xml"/>
          </manifest>
          <spine>
            <itemref idref="nav"/>
            <itemref idref="gen-idx"/>
            <itemref idref="gen-txt"/>
            <itemref idref="gen-fn"/>
            <itemref idref="gen-cr"/>
            <itemref idref="gen-sn"/>
            <itemref idref="ch2"/>
            <itemref idref="ch3"/>
            <itemref idref="ch4"/>
            <itemref idref="ch5"/>
          </spine>
        </package>`,
      'OEBPS/nav.xhtml': `<html><body><nav epub:type="toc"><ol>
        <li><a href="Text/b01.Genesis.main.xhtml">Genesis</a></li>
        <li><a href="Text/ch02.xhtml">Exodus</a></li>
        <li><a href="Text/ch03.xhtml">Leviticus</a></li>
        <li><a href="Text/ch04.xhtml">Numbers</a></li>
        <li><a href="Text/ch05.xhtml">Deuteronomy</a></li>
      </ol></nav></body></html>`,
      'OEBPS/Text/b01.Genesis.main.xhtml':
        '<html><body><p class="index"><a href="#1">1</a><a href="#2">2</a><a href="#3">3</a><a href="#4">4</a><a href="#5">5</a></p></body></html>',
      'OEBPS/Text/b01.Genesis.text.xhtml':
        '<html><body><h2>The Creation of the World</h2><p><span class="verse-num">1</span><a href="b01.Genesis.studynotes.xhtml#n1">[†]</a>In the <span class="crossref"><a href="b01.Genesis.crossrefs.xhtml#c1">a</a></span>beginning, the <span class="small-caps">Lord</span> created <em>the heavens</em>.</p><aside epub:type="footnote" id="f1"><p>Popup footnote.</p></aside></body></html>',
      'OEBPS/Text/b01.Genesis.footnotes.xhtml': '<html><body><h1>Footnotes</h1><p>Footnote 1</p></body></html>',
      'OEBPS/Text/b01.Genesis.crossrefs.xhtml': '<html><body><h1>Cross-references</h1><p>John 1:1</p></body></html>',
      'OEBPS/Text/b01.Genesis.studynotes.xhtml': '<html><body><h1>Study Notes</h1><p>Note on Gen 1:1</p></body></html>',
      'OEBPS/Text/ch02.xhtml': '<html><body><p>Now these are the names of the sons of Israel.</p></body></html>',
      'OEBPS/Text/ch03.xhtml': '<html><body><p>The Lord called Moses and spoke to him.</p></body></html>',
      'OEBPS/Text/ch04.xhtml': '<html><body><p>The Lord spoke to Moses in the wilderness of Sinai.</p></body></html>',
      'OEBPS/Text/ch05.xhtml': '<html><body><p>These are the words that Moses spoke to all Israel.</p></body></html>',
    });

    for (const ext of [
      parsers.parseEpubBytes(epubBytes, 'study-bible.epub'),
      await parsers.parseEpubBytesAsync(epubBytes, 'study-bible.epub'),
    ]) {
      assert.ok(ext.warnings.some((w) => w.includes('Separated 4 auxiliary apparatus files')), `Missing aux summary: ${ext.warnings}`);
      assert.ok(ext.detectedToc?.some((t) => t.title === 'Genesis'), 'Pending TOC carry-forward failed for Genesis');
      assert.ok(!ext.rawText.includes('Popup footnote.'), 'Aside footnote was not stripped');
      assert.ok(!ext.rawText.includes('[†]'), 'Study-note badge was not stripped');
      assert.ok(!ext.rawText.includes('Note on Gen 1:1'), 'Study-notes spine file was not separated');
      const genPara = ext.blocks.find((b) => b.kind === 'paragraph' && b.text.includes('Lord created the heavens'));
      assert.ok(genPara, 'Clean Genesis paragraph missing');
      assert.ok(genPara.spans?.some((s) => s.kind === 'smallcaps' && genPara.text.slice(s.start, s.end) === 'Lord'));
      assert.ok(genPara.spans?.some((s) => s.kind === 'italic' && genPara.text.slice(s.start, s.end) === 'the heavens'));
      const pericopeH = ext.blocks.find((b) => b.kind === 'heading' && b.text === 'The Creation of the World');
      assert.equal(pericopeH?.level, 3, 'In-body h2 should be demoted to level 3 when official TOC >= 5');
      const processed = pipeline.processPersonalDocument(ext);
      assert.deepEqual(processed.divisions, ['Genesis', 'Exodus', 'Leviticus', 'Numbers', 'Deuteronomy']);
    }
  });

  await test('End-to-end parsePdfBytes & parsePdfBytesAsync wire /Outlines extraction and dehyphenatePdfText', async () => {
    const contentStream = 'BT\n(God grants forgive-) Tj\nT*\n(ness in pre- and post-exilic times across every page and every chapter of this book.) Tj\nET\n';
    const pdfStr =
      `%PDF-1.7\n` +
      `1 0 obj\n<< /Type /Pages /Count 1 >>\nendobj\n` +
      `2 0 obj\n<< /Type /Outlines /First 3 0 R /Last 3 0 R >>\nendobj\n` +
      `3 0 obj\n<< /Title (Chapter 1 (Grace)) /Parent 2 0 R >>\nendobj\n` +
      `4 0 obj\n<< /Length ${contentStream.length} >>\nstream\n${contentStream}endstream\nendobj\n%%EOF\n`;
    const pdfBytes = new TextEncoder().encode(pdfStr);

    for (const ext of [
      parsers.parsePdfBytes(pdfBytes, 'grace.pdf'),
      await parsers.parsePdfBytesAsync(pdfBytes, 'grace.pdf'),
    ]) {
      assert.deepEqual(ext.detectedToc, [{ title: 'Chapter 1 (Grace)', level: 1 }]);
      assert.ok(ext.rawText.includes('forgiveness in pre- and post-exilic times'), `Got: ${ext.rawText}`);
    }
  });

  console.log(`\nAll ${passed} Phase 1 parser verification checks passed.\n`);
} finally {
  fs.rmSync(tmpBuildDir, { recursive: true, force: true });
}
