#!/usr/bin/env node
/**
 * Resonance Persistence, Unbreakable Highlights, Native SAF Sync & Everlasting Markdown Verification
 *
 * Exercises the exact TypeScript implementations in `packages/core/src/*`,
 * real SQLite migrations (`apps/mobile/src/db/schema.ts`), native Android SAF
 * Kotlin generator (`apps/mobile/plugins/withSafBridge.js`), and persistence
 * invariants across mobile stores:
 *   1. Deterministic content anchors (`${bookId}#c<chunk>:p<para>`) across re-imports
 *   2. Unbreakable highlights (`bindHighlightsToBlocks`): direct, legacy upgrade,
 *      W3C TextQuoteSelector cross-chapter rescue (exact + whitespace-normalized),
 *      and ambiguous short-quote safety
 *   3. Deterministic & legacy bookmark resolution (`resolveBookmarkBlockIndex`)
 *   4. Personal book cross-matching (`mergePersonalBooks`) across file_hash,
 *      content_sha256, legacy SHA-256-in-file_hash, and source_origin preservation
 *   5. Everlasting Markdown Vault builder (`buildMarkdownVaultFiles`): multi-journal,
 *      voice/photo/video captions+transcripts+OCR, people tags, highlights+notes+
 *      legacy annotations, bookmarks, library catalog, and SHA-256 incremental diffing
 *   6. Real SQLite Migration v9 + stub book hydration with preserved highlights/FKs
 *   7. Journal autosave concurrent-flush race protection & AppState background flush
 *   8. Native Android SAF bridge Kotlin generation, ProGuard rules, app.json & privacy policy
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resonance-persist-port-'));

try {
  fs.symlinkSync(path.resolve('node_modules'), path.join(tmpDir, 'node_modules'));
  execFileSync(
    'npx',
    [
      'tsc',
      'packages/core/src/types.ts',
      'packages/core/src/bible-canon.ts',
      'packages/core/src/reader-utils.ts',
      'packages/core/src/backup-types.ts',
      'packages/core/src/backup-crypto.ts',
      'packages/core/src/backup-merge.ts',
      'packages/core/src/markdown-export.ts',
      '--outDir',
      tmpDir,
      '--module',
      'commonjs',
      '--target',
      'ES2022',
      '--esModuleInterop',
      '--skipLibCheck',
    ],
    { stdio: 'pipe' }
  );

  const readerUtils = await import(path.join(tmpDir, 'reader-utils.js'));
  const backupTypes = await import(path.join(tmpDir, 'backup-types.js'));
  const backupMerge = await import(path.join(tmpDir, 'backup-merge.js'));
  const mdExport = await import(path.join(tmpDir, 'markdown-export.js'));

  const NOW = 1_797_400_000_000; // 2026-12-16

  // ── 1. Deterministic content anchors across re-imports with new SQLite IDs ──
  const makePassages = (idOffset) => [
    {
      id: idOffset + 1,
      book_id: 'pb_confessions',
      chapter: 1,
      verse_start: null,
      verse_end: null,
      translation: null,
      chunk_id: 0,
      division: 'Book I — Opening Prayer',
      text: 'Great art Thou, O Lord, and greatly to be praised; great is Thy power, and Thy wisdom infinite.',
    },
    {
      id: idOffset + 2,
      book_id: 'pb_confessions',
      chapter: 1,
      verse_start: null,
      verse_end: null,
      translation: null,
      chunk_id: 1,
      division: 'Book I — Opening Prayer',
      text: 'Thou awakest us to delight in Thy praise; for Thou madest us for Thyself, and our heart is restless, until it repose in Thee.\n\nGrant me, Lord, to know and understand which is first, to call on Thee or to praise Thee.',
    },
    {
      id: idOffset + 3,
      book_id: 'pb_confessions',
      chapter: 2,
      verse_start: null,
      verse_end: null,
      translation: null,
      chunk_id: 2,
      division: 'Book II — Youth',
      text: 'I will now call to mind my past foulness, and the carnal corruptions of my soul; not because I love them, but that I may love Thee, O my God.',
    },
  ];

  const docInstallA = readerUtils.reconstructBookDocument('pb_confessions', makePassages(100));
  const docInstallB = readerUtils.reconstructBookDocument('pb_confessions', makePassages(9000));

  const allAnchorsA = docInstallA.blocks.map((b) => b.anchorRef);
  const allAnchorsB = docInstallB.blocks.map((b) => b.anchorRef);
  assert.deepEqual(
    allAnchorsA,
    allAnchorsB,
    'Re-importing the same book with different SQLite row IDs must emit identical deterministic anchorRefs for every block'
  );
  const proseAnchorsA = docInstallA.blocks
    .filter((b) => !b.anchorRef.includes('#h:'))
    .map((b) => b.anchorRef);
  assert.deepEqual(proseAnchorsA, [
    'pb_confessions#c0:p0',
    'pb_confessions#c1:p0',
    'pb_confessions#c1:p1',
    'pb_confessions#c2:p0',
  ]);
  assert.equal(docInstallA.blocks.find((b) => b.anchorRef === 'pb_confessions#c0:p0')?.legacyRef, '101');
  console.log('✓ 1. Deterministic content anchors survive re-imports with new SQLite IDs');

  // ── 2. Unbreakable highlights: direct, legacy upgrade, W3C quote rescue ─────
  const targetPara =
    'Thou awakest us to delight in Thy praise; for Thou madest us for Thyself, and our heart is restless, until it repose in Thee.';
  const quoteStart = targetPara.indexOf('our heart is restless');
  const quoteEnd = quoteStart + 'our heart is restless, until it repose in Thee.'.length;
  const affixes = readerUtils.extractQuoteAffixes(targetPara, quoteStart, quoteEnd);

  const highlights = [
    // (a) Modern deterministic anchor
    {
      id: 'hl_modern',
      verse_ref: 'pb_confessions#c2:p0',
      book_id: 'pb_confessions',
      chapter_id: '2',
      color: 'gold',
      start_offset: 0,
      end_offset: 36,
      selected_text: 'I will now call to mind my past foul',
      quote_prefix: '',
      quote_suffix: 'ness, and the carnal',
      note_text: 'Honest memory leads back to grace.',
      note_updated_at: null,
      created_at: '2026-12-10T00:00:00Z',
      updated_at: '2026-12-10T00:00:00Z',
    },
    // (b) Legacy SQLite numeric row ID on Install A (101)
    {
      id: 'hl_legacy_rowid',
      verse_ref: '101',
      book_id: 'pb_confessions',
      chapter_id: '1',
      color: 'blue',
      start_offset: 0,
      end_offset: 23,
      selected_text: 'Great art Thou, O Lord,',
      quote_prefix: '',
      quote_suffix: ' and greatly to be praised',
      note_text: null,
      note_updated_at: null,
      created_at: '2026-12-10T00:00:00Z',
      updated_at: '2026-12-10T00:00:00Z',
    },
    // (c) Orphaned after reinstall/chunk shift + whitespace differences -> rescued via W3C TextQuoteSelector
    {
      id: 'hl_rescued_quote',
      verse_ref: '555', // dead old rowid from uninstalled device
      book_id: 'pb_confessions',
      chapter_id: '99',
      color: 'green',
      start_offset: 0,
      end_offset: 10,
      selected_text: 'our heart   is restless,\nuntil it repose in Thee.',
      quote_prefix: affixes.quotePrefix,
      quote_suffix: affixes.quoteSuffix,
      note_text: 'Core thesis of Confessions.',
      note_updated_at: null,
      created_at: '2026-12-10T00:00:00Z',
      updated_at: '2026-12-10T00:00:00Z',
    },
    // (d) Short ambiguous unconfirmed orphan (< 16 chars, no affixes) -> must NOT falsely bind
    {
      id: 'hl_short_ambiguous',
      verse_ref: '7777',
      book_id: 'pb_confessions',
      chapter_id: null,
      color: 'rose',
      start_offset: null,
      end_offset: null,
      selected_text: 'Lord',
      quote_prefix: null,
      quote_suffix: null,
      note_text: null,
      note_updated_at: null,
      created_at: '2026-12-10T00:00:00Z',
      updated_at: '2026-12-10T00:00:00Z',
    },
  ];

  // Bind on Install A (where legacy rowid 101 exists)
  const boundA = readerUtils.bindHighlightsToBlocks(docInstallA.blocks, highlights, {
    bookId: 'pb_confessions',
  });
  assert.equal(boundA.byAnchorRef.get('pb_confessions#c2:p0')?.[0]?.id, 'hl_modern');
  assert.equal(boundA.byAnchorRef.get('pb_confessions#c0:p0')?.[0]?.id, 'hl_legacy_rowid');
  assert.equal(boundA.byAnchorRef.get('pb_confessions#c1:p0')?.[0]?.id, 'hl_rescued_quote');
  const allBoundIdsA = new Set(Array.from(boundA.byAnchorRef.values()).flat().map((h) => h.id));
  assert.ok(!allBoundIdsA.has('hl_short_ambiguous'), 'Short ambiguous quote without affixes must not falsely bind');

  const healedByIdA = new Map(boundA.healed.map((h) => [h.highlightId, h]));
  assert.equal(healedByIdA.get('hl_legacy_rowid')?.verseRef, 'pb_confessions#c0:p0');
  assert.equal(healedByIdA.get('hl_rescued_quote')?.verseRef, 'pb_confessions#c1:p0');
  assert.equal(healedByIdA.get('hl_modern'), undefined, 'Already deterministic highlight should not emit heal');

  // Bind on Install B (completely fresh SQLite row IDs 9001..9003 — even legacy 101 is gone!)
  // hl_legacy_rowid has 23-char quote + suffix, so W3C quote rescue saves it too!
  const boundB = readerUtils.bindHighlightsToBlocks(docInstallB.blocks, highlights, {
    bookId: 'pb_confessions',
  });
  assert.equal(boundB.byAnchorRef.get('pb_confessions#c0:p0')?.[0]?.id, 'hl_legacy_rowid');
  assert.equal(boundB.byAnchorRef.get('pb_confessions#c1:p0')?.[0]?.id, 'hl_rescued_quote');
  assert.equal(boundB.byAnchorRef.get('pb_confessions#c2:p0')?.[0]?.id, 'hl_modern');
  console.log('✓ 2. Unbreakable highlights bind, self-heal legacy row IDs, and rescue shifted anchors via W3C quotes');

  // ── 3. Deterministic & legacy bookmark resolution ───────────────────────────
  const detIdxA = readerUtils.resolveBookmarkBlockIndex(docInstallA.blocks, 'pb_confessions#c1:p1');
  const detIdxB = readerUtils.resolveBookmarkBlockIndex(docInstallB.blocks, 'pb_confessions#c1:p1');
  assert.ok(detIdxA >= 0 && detIdxA === detIdxB, 'Deterministic bookmark resolves identically across installs');
  const legacyBmIdx = readerUtils.resolveBookmarkBlockIndex(docInstallA.blocks, 'pb_confessions#p103');
  assert.equal(docInstallA.blocks[legacyBmIdx]?.anchorRef, 'pb_confessions#c2:p0');
  console.log('✓ 3. Deterministic and legacy #p<id> bookmarks resolve cleanly');

  // ── 4. Personal book cross-matching & portable settings allowlist ───────────
  const filteredSettings = backupMerge.filterPortableSettings({
    reading_font_size: 'large',
    reduce_motion: 'true', // retired -> must be stripped
    personal_auto_scan_frequency: 'on_open',
    personal_auto_import_enabled: 'true',
    personal_library_folder_uri: 'content://secret',
  });
  assert.deepEqual(filteredSettings, {
    reading_font_size: 'large',
    personal_auto_scan_frequency: 'on_open',
    personal_auto_import_enabled: 'true',
  });
  assert.ok(!backupTypes.PORTABLE_SETTINGS_ALLOWLIST.includes('reduce_motion'));

  const shaConfessions = 'a'.repeat(64);
  const shaLegacy = 'b'.repeat(64);
  const { books: mergedBooks } = backupMerge.mergePersonalBooks(
    [
      {
        book_id: 'pb_local_1',
        title: 'Confessions',
        author: 'Augustine',
        era: 'Patristic',
        package_id: 'personal:default',
        source_format: 'epub',
        source_filename: 'Confessions.epub',
        file_size_bytes: 500_000,
        file_hash: 'fnv64_00112233',
        content_sha256: shaConfessions,
        source_origin: 'google_drive_saf',
        collection: 'Personal Library',
        tags_json: '["patristic"]',
        notes: 'Local note',
        include_in_resonance: 1,
        ocr_required: 0,
        warnings_json: '[]',
        imported_at: NOW - 50_000,
        updated_at: NOW - 10_000,
      },
      {
        book_id: 'pb_local_2',
        title: 'Mere Christianity',
        author: 'C.S. Lewis',
        era: 'Modern',
        package_id: 'personal:default',
        source_format: 'epub',
        source_filename: 'Mere.epub',
        file_size_bytes: 400_000,
        file_hash: 'fnv64_deadbeef',
        content_sha256: shaLegacy,
        source_origin: 'local',
        collection: 'Personal Library',
        tags_json: '[]',
        notes: '',
        include_in_resonance: 1,
        ocr_required: 0,
        warnings_json: '[]',
        imported_at: NOW - 40_000,
        updated_at: NOW - 40_000,
      },
    ],
    [
      // Moved & renamed on another device -> matches via content_sha256!
      {
        book_id: 'pb_other_device_1',
        title: 'Confessions (Revised Title)',
        author: 'Augustine',
        era: 'Patristic',
        package_id: 'personal:default',
        source_format: 'epub',
        source_filename: 'Augustine - Confessions.epub',
        file_size_bytes: 500_000,
        file_hash: 'fnv64_different_or_old',
        content_sha256: shaConfessions,
        source_origin: 'google_drive_saf',
        collection: 'Personal Library',
        tags_json: '["patristic","prayer"]',
        notes: 'Updated note',
        include_in_resonance: 1,
        ocr_required: 0,
        warnings_json: '[]',
        imported_at: NOW - 45_000,
        updated_at: NOW - 1_000,
      },
      // Legacy backup stored 64-char SHA-256 directly in file_hash (no content_sha256 field)
      {
        book_id: 'pb_legacy_backup_2',
        title: 'Mere Christianity',
        author: 'C.S. Lewis',
        era: 'Modern',
        package_id: 'personal:default',
        source_format: 'epub',
        source_filename: 'Mere.epub',
        file_size_bytes: 400_000,
        file_hash: shaLegacy,
        collection: 'Personal Library',
        tags_json: '[]',
        notes: 'From legacy backup',
        include_in_resonance: 1,
        ocr_required: 0,
        warnings_json: '[]',
        imported_at: NOW - 35_000,
        updated_at: NOW - 5_000,
      },
    ]
  );

  assert.equal(mergedBooks.length, 2, 'Both cross-matched books must deduplicate cleanly');
  const m1 = mergedBooks.find((b) => b.book_id === 'pb_local_1');
  const m2 = mergedBooks.find((b) => b.book_id === 'pb_local_2');
  assert.equal(m1?.content_sha256, shaConfessions);
  assert.equal(m1?.source_origin, 'google_drive_saf');
  assert.equal(m1?.title, 'Confessions (Revised Title)', 'Newer metadata wins on match');
  assert.equal(m2?.content_sha256, shaLegacy, 'Legacy SHA-256 in file_hash cross-matches and preserves content_sha256');
  assert.equal(m2?.notes, 'From legacy backup');
  console.log('✓ 4. Personal book cross-matching preserves file_hash, content_sha256, and source_origin');

  // ── 5. Everlasting Markdown Vault builder & SHA-256 incremental diffing ─────
  assert.equal(mdExport.sanitizeVaultPathSegment('Prayers: 2026 / Lent?'), 'Prayers 2026 Lent');

  const sampleState = {
    formatVersion: 2,
    schemaVersion: 9,
    exportedAt: NOW,
    deviceId: 'dev_test',
    journals: [
      { id: 'main', name: 'Main Journal', is_main: 1, archived_at: null, sort_order: 0, created_at: 0, updated_at: 0 },
      { id: 'jrn_sermons', name: 'Sunday Sermons', is_main: 0, archived_at: null, sort_order: 1, created_at: NOW - 500_000, updated_at: NOW - 500_000 },
    ],
    journalSegments: [
      {
        id: 'seg_nov',
        journal_id: 'main',
        created_at: Date.UTC(2026, 10, 14, 14, 30),
        updated_at: Date.UTC(2026, 10, 14, 14, 30),
        segment_type: 'text',
        text: 'Grateful for quiet autumn light this morning.',
        position_index: 0,
        parent_date: '2026-11-14',
      },
      {
        id: 'seg_dec_txt',
        journal_id: 'main',
        created_at: Date.UTC(2026, 11, 16, 15, 0),
        updated_at: Date.UTC(2026, 11, 16, 15, 0),
        segment_type: 'text',
        text: 'Reading Augustine and praying for patience.',
        position_index: 1,
        parent_date: '2026-12-16',
      },
      {
        id: 'seg_dec_voice',
        journal_id: 'main',
        created_at: Date.UTC(2026, 11, 16, 16, 0),
        updated_at: Date.UTC(2026, 11, 16, 16, 0),
        segment_type: 'voice',
        text: null,
        position_index: 2,
        parent_date: '2026-12-16',
      },
      {
        id: 'seg_dec_photo',
        journal_id: 'jrn_sermons',
        created_at: Date.UTC(2026, 11, 16, 17, 0),
        updated_at: Date.UTC(2026, 11, 16, 17, 0),
        segment_type: 'photo',
        text: null,
        position_index: 0,
        parent_date: '2026-12-16',
      },
    ],
    diaryPeople: [{ id: 'p_1', name: 'Hannah', relationship: 'Wife', created_at: NOW }],
    journalSegmentPeople: [{ segment_id: 'seg_dec_txt', person_id: 'p_1' }],
    diaryMedia: [
      {
        id: 'm_voice_1',
        segment_id: 'seg_dec_voice',
        kind: 'voice',
        mime_type: 'audio/m4a',
        relative_path: 'diary_media/voice/evening_walk.m4a',
        duration_ms: 83_000,
        caption: 'Evening walk prayer',
        transcript: 'Lord, teach us to number our days.',
        ai_summary: null,
        ocr_text: null,
        location_label: 'Park Trail',
        captured_at: Date.UTC(2026, 11, 16, 16, 0),
        created_at: Date.UTC(2026, 11, 16, 16, 0),
        updated_at: Date.UTC(2026, 11, 16, 16, 0),
      },
      {
        id: 'm_photo_1',
        segment_id: 'seg_dec_photo',
        kind: 'photo',
        mime_type: 'image/jpeg',
        relative_path: 'diary_media/photos/bulletin_2026.jpg',
        duration_ms: null,
        caption: 'Church bulletin notes',
        transcript: null,
        ai_summary: 'Handwritten notes next to an open Bible.',
        ocr_text: 'Romans 8:28 - All things work together',
        location_label: null,
        captured_at: Date.UTC(2026, 11, 16, 17, 0),
        created_at: Date.UTC(2026, 11, 16, 17, 0),
        updated_at: Date.UTC(2026, 11, 16, 17, 0),
      },
    ],
    diaryMediaPeople: [{ media_id: 'm_photo_1', person_id: 'p_1' }],
    highlights: [
      {
        id: 'hl_ps23',
        verse_ref: 'Psalm 23:1',
        color: 'gold',
        created_at: NOW - 10_000,
        start_offset: 0,
        end_offset: 23,
        selected_text: 'The LORD is my shepherd',
        note_text: 'Rest in His care.',
        note_updated_at: NOW - 5_000,
        updated_at: NOW - 5_000,
        book_id: 'psalms',
        chapter_id: '23',
        quote_prefix: null,
        quote_suffix: null,
        tags_json: '["peace","trust"]',
        style: 'fill',
      },
      {
        id: 'hl_aug',
        verse_ref: 'pb_local_1#c1:p0',
        color: 'blue',
        created_at: NOW - 8_000,
        start_offset: 0,
        end_offset: 21,
        selected_text: 'Our heart is restless',
        note_text: 'Return to this often.',
        note_updated_at: NOW - 4_000,
        updated_at: NOW - 4_000,
        book_id: 'pb_local_1',
        chapter_id: '1',
        quote_prefix: null,
        quote_suffix: null,
        tags_json: '["longing"]',
        style: 'underline',
      },
    ],
    annotations: [
      {
        id: 'ann_1',
        verse_ref: 'Romans 8:1',
        translation: 'WEB',
        text: 'No condemnation.',
        created_at: NOW - 20_000,
        updated_at: NOW - 20_000,
      },
    ],
    bookmarks: [
      {
        id: 'bm_1',
        verse_ref: 'pb_local_1#c1:p1',
        label: 'Book I Opening',
        created_at: NOW - 3_000,
        book_id: 'pb_local_1',
        chapter_id: '1',
        passage_id: null,
      },
    ],
    readingProgress: [],
    readingEvents: [],
    resonanceEvents: [],
    personalBooks: mergedBooks,
    portableSettings: {},
    tombstones: [],
  };

  const vault1 = mdExport.buildMarkdownVaultFiles(sampleState, {
    includeMediaLinks: true,
    bookLookup: {
      pb_local_1: { title: 'Confessions', author: 'Augustine' },
      psalms: { title: 'Psalms', author: null },
    },
  });

  const fileMap1 = new Map(vault1.files.map((f) => [f.relativePath, f]));
  assert.ok(fileMap1.has('README.md'), 'Vault must include README.md');
  assert.ok(fileMap1.has('Journals/Main Journal/2026-11.md'));
  assert.ok(fileMap1.has('Journals/Main Journal/2026-12.md'));
  assert.ok(fileMap1.has('Journals/Sunday Sermons/2026-12.md'));
  assert.ok(fileMap1.has('Highlights & Notes/Scripture/Psalms.md'));
  assert.ok(fileMap1.has('Highlights & Notes/Library/Confessions (Revised Title).md'));
  assert.ok(fileMap1.has('Highlights & Notes/Scripture/Romans.md'), 'Legacy annotations must be exported');
  assert.ok(fileMap1.has('Bookmarks.md'));
  assert.ok(fileMap1.has('Library-Catalog.md'));

  const decMain = fileMap1.get('Journals/Main Journal/2026-12.md').content;
  assert.ok(decMain.includes('Reading Augustine and praying for patience.'));
  assert.ok(decMain.includes('Hannah'));
  assert.ok(decMain.includes('Lord, teach us to number our days.'));
  assert.ok(decMain.includes('1m 23s'));
  assert.ok(decMain.includes('../../Media/voice/evening_walk.m4a'));

  const decSermons = fileMap1.get('Journals/Sunday Sermons/2026-12.md').content;
  assert.ok(decSermons.includes('Handwritten notes next to an open Bible.'));
  assert.ok(decSermons.includes('Romans 8:28 - All things work together'));
  assert.ok(decSermons.includes('../../Media/photos/bulletin_2026.jpg'));

  const augMd = fileMap1.get('Highlights & Notes/Library/Confessions (Revised Title).md').content;
  assert.ok(augMd.includes('Our heart is restless') && augMd.includes('Return to this often.') && augMd.includes('#longing'));

  const catalogMd = fileMap1.get('Library-Catalog.md').content;
  assert.ok(catalogMd.includes('Google Drive') && catalogMd.includes('Local device'));

  // Incremental diff check: advance state.exportedAt by +1 hour AND modify ONLY 2026-12 entry in Main Journal ->
  // ONLY Journals/Main Journal/2026-12.md changes hash (not Nov, Sermons, Highlights, Bookmarks, Catalog, or README)!
  const mutatedState = {
    ...sampleState,
    exportedAt: NOW + 3_600_000,
    journalSegments: sampleState.journalSegments.map((s) =>
      s.id === 'seg_dec_txt' ? { ...s, text: `${s.text} Added an evening thanksgiving.` } : s
    ),
  };
  const vault2 = mdExport.buildMarkdownVaultFiles(mutatedState, {
    includeMediaLinks: true,
    bookLookup: {
      pb_local_1: { title: 'Confessions', author: 'Augustine' },
      psalms: { title: 'Psalms', author: null },
    },
  });
  const changedPaths = vault2.files
    .filter((f) => fileMap1.get(f.relativePath)?.sha256 !== f.sha256)
    .map((f) => f.relativePath);
  assert.deepEqual(
    changedPaths,
    ['Journals/Main Journal/2026-12.md'],
    'Incremental Markdown vault hash diff must mark ONLY the edited month file as changed even at a later timestamp'
  );
  console.log('✓ 5. Everlasting Markdown Vault exports all user data with deterministic SHA-256 diffing');

  // ── 6. Real SQLite Migration v10 + stub book hydration with preserved highlights
  const schemaSrc = fs.readFileSync('apps/mobile/src/db/schema.ts', 'utf8');
  const migs = [];
  const migRegex = /version:\s*(\d+),[\s\S]*?sql:\s*`([\s\S]*?)`,/g;
  let match;
  while ((match = migRegex.exec(schemaSrc)) !== null) {
    migs.push({ version: Number(match[1]), sql: match[2] });
  }
  assert.ok(migs[migs.length - 1].version >= 11, 'Schema latest migration must be at least v11');

  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = OFF;');
  for (const mig of migs) {
    db.exec('BEGIN;');
    db.exec(mig.sql);
    db.exec('COMMIT;');
  }
  db.exec('PRAGMA foreign_keys = ON;');

  // Restore a Drive-synced book as a metadata stub (zero passages yet) + its highlight & bookmark
  db.prepare(
    `INSERT INTO books (id, title, author, era, type, source, package_id)
     VALUES ('pb_stub_1', 'Confessions', 'Augustine', 'Patristic', 'voice', 'personal', 'personal:default');`
  ).run();
  db.prepare(
    `INSERT INTO personal_books (
       book_id, source_format, source_filename, local_file_path, file_size_bytes,
       file_hash, content_sha256, source_origin, source_uri, sync_status, imported_at, updated_at
     ) VALUES (
       'pb_stub_1', 'epub', 'Confessions.epub', '', 500000,
       'fnv64_abc', ?, 'google_drive_saf', NULL, 'needs_source_file', ?, ?
     );`
  ).run(shaConfessions, NOW, NOW);
  db.prepare(
    `INSERT INTO highlights (id, verse_ref, color, created_at, selected_text, note_text, book_id, chapter_id)
     VALUES ('hl_stub_1', 'pb_stub_1#c0:p0', 'gold', ?, 'Great art Thou, O Lord', 'Saved before restore', 'pb_stub_1', '1');`
  ).run(NOW);
  db.prepare(
    `INSERT INTO bookmarks (id, verse_ref, label, created_at, book_id, chapter_id)
     VALUES ('bm_stub_1', 'pb_stub_1#c0:p0', 'Opening Prayer', ?, 'pb_stub_1', '1');`
  ).run(NOW);

  // When folder scan discovers the EPUB at a NEW Drive URI, match by content_sha256 & hydrate in place!
  const foundStub = db
    .prepare(`SELECT book_id, sync_status FROM personal_books WHERE content_sha256 = ?`)
    .get(shaConfessions);
  assert.equal(foundStub.book_id, 'pb_stub_1');
  assert.equal(foundStub.sync_status, 'needs_source_file');

  db.prepare(
    `INSERT INTO passages (book_id, chapter, chunk_id, division, text)
     VALUES ('pb_stub_1', 1, 0, 'Book I', 'Great art Thou, O Lord, and greatly to be praised.');`
  ).run();
  db.prepare(
    `UPDATE personal_books SET sync_status = 'ready', source_uri = 'content://com.google.android.apps.docs.storage/document/new123', updated_at = ?
     WHERE book_id = 'pb_stub_1';`
  ).run(NOW + 1000);

  assert.equal(
    db.prepare(`SELECT COUNT(*) AS c FROM highlights WHERE book_id = 'pb_stub_1'`).get().c,
    1,
    'Highlights remain attached to hydrated stub book_id'
  );
  assert.equal(
    db.prepare(`SELECT COUNT(*) AS c FROM bookmarks WHERE book_id = 'pb_stub_1'`).get().c,
    1,
    'Bookmarks remain attached to hydrated stub book_id'
  );
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check;').all(), []);
  db.close();

  const databaseSrc = fs.readFileSync('apps/mobile/src/db/database.ts', 'utf8');
  assert.ok(databaseSrc.includes('PRAGMA journal_mode = WAL;'), 'SQLite WAL mode must be enabled');
  assert.ok(databaseSrc.includes('PRAGMA synchronous = NORMAL;'), 'SQLite synchronous=NORMAL must be enabled');
  assert.ok(databaseSrc.includes('PRAGMA busy_timeout = 5000;'), 'SQLite busy_timeout=5000 must be enabled');
  console.log('✓ 6. Real SQLite Migration v10, WAL pragmas, and in-place stub book hydration verified');

  // ── 7. Journal autosave concurrent-flush race protection & AppState flush ───
  const journalStoreSrc = fs.readFileSync('apps/mobile/src/journal/journalStore.ts', 'utf8');
  assert.ok(journalStoreSrc.includes('activeFlushPromise'), 'journalStore must serialize concurrent flushes');
  assert.ok(
    journalStoreSrc.includes('pendingUpserts.get(id) === committedSeg'),
    'journalStore must only clear the exact committed object reference from pendingUpserts'
  );
  assert.ok(journalStoreSrc.includes("notifyDurableDataChanged('journal')"), 'journalStore must notify backup/mirror on flush');

  const appSrc = fs.readFileSync('apps/mobile/App.tsx', 'utf8');
  assert.ok(
    /useJournalStore\s*\.getState\(\)\s*\.flush\(\)/.test(appSrc),
    'App.tsx must flush pending journal edits immediately when backgrounded'
  );
  assert.ok(
    appSrc.includes('useMarkdownMirrorStore'),
    'App.tsx must wire live Markdown mirror coordinator'
  );
  assert.ok(
    appSrc.includes('runAutoScanIfDue'),
    'App.tsx must run scheduled personal library folder auto-scan'
  );

  // Live concurrency drain test matching journalStore's exact algorithm
  const pending = new Map();
  const committed = [];
  let inFlight = null;
  async function simulatedFlush() {
    if (inFlight) return inFlight;
    const loop = (async () => {
      while (pending.size > 0) {
        const batch = Array.from(pending.values());
        await new Promise((r) => setTimeout(r, 10)); // simulate async SQLite tx
        for (const seg of batch) {
          committed.push(seg.text);
          if (pending.get(seg.id) === seg) {
            pending.delete(seg.id);
          }
        }
      }
    })();
    inFlight = loop;
    try {
      await loop;
    } finally {
      inFlight = null;
    }
  }
  pending.set('s1', { id: 's1', text: 'first draft' });
  const pFlush1 = simulatedFlush();
  // User keeps typing mid-transaction!
  await new Promise((r) => setTimeout(r, 3));
  pending.set('s1', { id: 's1', text: 'first draft + mid-tx keystrokes' });
  const pFlush2 = simulatedFlush();
  await Promise.all([pFlush1, pFlush2]);
  assert.deepEqual(
    committed,
    ['first draft', 'first draft + mid-tx keystrokes'],
    'Mid-transaction edits must NEVER be lost and must drain cleanly in the serialized loop'
  );
  assert.equal(pending.size, 0);
  console.log('✓ 7. Serialized journal flush preserves mid-transaction keystrokes & background flush is wired');

  // ── 8. Native Android SAF Bridge plugin + app.json + privacy policy ─────────
  const withSafBridge = require(path.resolve('apps/mobile/plugins/withSafBridge.js'));
  const ktModule = withSafBridge._internals.buildModuleKotlin('app.resonance.journal');
  const ktPkg = withSafBridge._internals.buildPackageKotlin('app.resonance.journal');
  const proguard = withSafBridge._internals.buildProguardRules('app.resonance.journal');

  assert.ok(ktModule.includes('package app.resonance.journal'));
  assert.ok(ktModule.includes('DocumentsContract.EXTRA_LOADING'));
  assert.ok(ktModule.includes('ContentObserver'));
  assert.ok(ktModule.includes('fun getTreeDisplayName('));
  assert.ok(ktModule.includes('fun listDirectoryTree('));
  assert.ok(ktModule.includes('fun writeTextFilesToTree('));
  assert.ok(ktModule.includes('openOutputStream(uri, "wt")'));
  assert.ok(ktModule.includes('permissionLost'));
  // Ensure no illegal local data classes exist inside method bodies
  const methodBodyStart = ktModule.indexOf('fun listDirectoryTree(');
  assert.ok(
    !ktModule.slice(methodBodyStart).includes('data class '),
    'Kotlin disallows local data classes inside methods'
  );
  assert.ok(ktPkg.includes('ResonanceSafBridgeModule'));
  assert.ok(proguard.includes('-keep class app.resonance.journal.ResonanceSafBridgeModule'));

  const appJson = JSON.parse(fs.readFileSync('apps/mobile/app.json', 'utf8'));
  assert.ok(appJson.expo.plugins.includes('./plugins/withSafBridge'), 'withSafBridge must be registered in app.json');

  const privacyHtml = fs.readFileSync('docs/privacy-policy.html', 'utf8');
  assert.ok(privacyHtml.includes('drive.appdata') && privacyHtml.includes('drive.file'), 'privacy policy must document both drive.appdata and drive.file');
  console.log('✓ 8. Native Android SAF Bridge Kotlin, ProGuard rules, app.json & privacy policy verified');

  console.log('\nALL PERSISTENCE, SYNC & EVERLASTING PORTABILITY CHECKS PASSED ✓');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
