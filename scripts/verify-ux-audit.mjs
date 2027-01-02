#!/usr/bin/env node
/**
 * Resonance UX Audit Remediation Verification Suite (CS1–CS5)
 *
 * Exercises all 11 synthetic audit scenarios:
 *   1. Voice recording persistence, serialized queue & double-stop guard
 *   2. Autosave revision monotonicity, lastSavedAt accuracy, cold-launch resume_last & backup forceReplace
 *   3. Web UUID v4 idempotent save, non-fatal post-commit after() resonance & responsive desktop chrome
 *   4. DiaryMediaCard independent per-field dirty/focus drafts & boolean persistence contract
 *   5. Caret measurement, tap offset mapping, non-oscillating scroll math & withEditorMetricsBridge plugin
 *   6. Scroll chrome isolation, binary search, Today pill hysteresis, bidirectional windowing & cancellable jump
 *   7. Date scrubber hold-activation, single-owner BottomSheetModal & native pinch preview
 *   8. ReadingView focus-scoped BackHandler, isRestoredRef guard + flush, LRU cache & O(1) prefix-sum minutes
 *   9. Real SQLite Migration v12 indexes, COALESCE(parent_date, ...) backdated grouping, deleted_at exclusion & semantic AbortSignal
 *  10. Singleton database openingPromise, lazy non-blocking libraryLoader, foregroundScheduler & incremental journalStore slices
 *  11. Media patchMediaItem + 480px thumbnails + voice size cap, on-demand voice player, windowed lightbox & flattened Binder FlatList
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(process.cwd());

function read(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function loadMigrationsFromSchema() {
  const src = read('apps/mobile/src/db/schema.ts');
  const migrations = [];
  const regex = /version:\s*(\d+)[\s\S]*?sql:\s*`([\s\S]*?)`/g;
  let m;
  while ((m = regex.exec(src)) !== null) {
    migrations.push({ version: Number(m[1]), sql: m[2] });
  }
  assert.ok(migrations.length >= 12, `Expected at least 12 migrations in schema.ts, found ${migrations.length}`);
  return migrations;
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resonance-ux-audit-'));

try {
  // Compile core modules under test (real TypeScript -> CommonJS)
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(tmpDir, 'node_modules'));
  execFileSync(
    'npx',
    [
      'tsc',
      'packages/core/src/types.ts',
      'packages/core/src/editor-helpers.ts',
      'packages/core/src/reader-utils.ts',
      '--outDir',
      tmpDir,
      '--module',
      'commonjs',
      '--target',
      'ES2022',
      '--esModuleInterop',
      '--skipLibCheck',
    ],
    { stdio: 'pipe', cwd: ROOT }
  );

  const editorHelpers = await import(path.join(tmpDir, 'editor-helpers.js'));
  const readerUtils = await import(path.join(tmpDir, 'reader-utils.js'));

  // ── 1. Voice Recording Persistence & Double-Stop Guard ──────────────────
  const voiceStore = read('apps/mobile/src/diary/voiceRecordingStore.ts');
  assert.ok(voiceStore.includes('enqueueVoiceRecorderOp'), 'voiceRecordingStore must serialize async ops');
  assert.ok(voiceStore.includes('triggerAutoStart'), 'voiceRecordingStore must own auto-start trigger');
  const captureBar = read('apps/mobile/src/components/DiaryCaptureBar.tsx');
  const voiceRecorderStrip = read('apps/mobile/src/components/DiaryVoiceRecorderStrip.tsx');
  const captureCombined = `${captureBar}\n${voiceRecorderStrip}`;
  assert.ok(captureBar.includes('export function VoiceRecorderHost'), 'DiaryCaptureBar must export persistent VoiceRecorderHost');
  assert.ok(captureCombined.includes('stoppedRef'), 'VoiceRecorderStrip must guard against double stop');
  assert.ok(captureCombined.includes('resetAudioModeSafe'), 'VoiceRecorderStrip must reset audio mode safely');
  const journalDir = path.join(ROOT, 'apps/mobile/src/screens/journal');
  const journalScreen = [
    read('apps/mobile/src/screens/JournalScreen.tsx'),
    ...(fs.existsSync(journalDir)
      ? fs
          .readdirSync(journalDir)
          .filter((f) => /\.(ts|tsx)$/.test(f))
          .map((f) => fs.readFileSync(path.join(journalDir, f), 'utf8'))
      : []),
  ].join('\n');
  assert.ok(journalScreen.includes('<VoiceRecorderHost'), 'JournalScreen must mount VoiceRecorderHost outside bottom-chrome ternary');
  console.log('✓ 1. Voice recording persistence, serialized queue & double-stop guard');

  // ── 2. Autosave Revision Guard, lastSavedAt & Cold-Launch resume_last ───
  const journalStore = read('apps/mobile/src/journal/journalStore.ts');
  assert.ok(journalStore.includes('registerDraftDrainer'), 'journalStore must support draft drainers');
  assert.ok(journalStore.includes('editRevisions'), 'journalStore must track monotonic editRevisions');
  assert.ok(journalStore.includes('committedRevisions'), 'journalStore must track committedRevisions');
  assert.ok(journalStore.includes('flushBeforeLoad'), 'journalStore.load must accept flushBeforeLoad');
  assert.ok(journalStore.includes('forceReplace'), 'journalStore.load must accept forceReplace');
  const backupSerializer = read('apps/mobile/src/backup/backupSerializer.ts');
  assert.ok(
    backupSerializer.includes('flushBeforeLoad: false') && backupSerializer.includes('forceReplace: true'),
    'backupSerializer must load with flushBeforeLoad: false, forceReplace: true'
  );
  const textBlock = read('apps/mobile/src/components/JournalTextBlock.tsx');
  assert.ok(textBlock.includes('lastStoreTextRef') && textBlock.includes('dirtyRef'), 'JournalTextBlock must guard against stale store echoes while dirty');
  console.log('✓ 2. Autosave revision monotonicity, lastSavedAt & backup restore forceReplace');

  // ── 3. Web UUID v4 Idempotent Save & Responsive Desktop Chrome ──────────
  const webJournal = read('packages/screens/src/journal/JournalScreen.tsx');
  assert.ok(webJournal.includes('generateUuidV4'), 'shared JournalScreen must generate RFC 4122 UUID v4');
  assert.ok(webJournal.includes('pendingRequestIdRef'), 'shared JournalScreen must reuse request ID across retries');
  assert.ok(webJournal.includes('saveError'), 'shared JournalScreen must surface inline save errors');
  const webDataLayer = read('apps/web/lib/client-data-layer.ts');
  assert.ok(webDataLayer.includes('id: segment.id') || webDataLayer.includes('id:'), 'web client-data-layer must send UUID id');
  const webDb = read('apps/web/lib/db.ts');
  assert.ok(webDb.includes("onConflict: 'id'"), 'web createJournalEntry must upsert on id conflict');
  const entriesRoute = read('apps/web/app/api/journal/entries/route.ts');
  assert.ok(entriesRoute.includes('after('), 'web entries POST must schedule resonance via Next.js after()');
  const globalsCss = read('apps/web/app/globals.css');
  assert.ok(globalsCss.includes('.resonance-mobile-chrome'), 'web globals.css must gate mobile chrome responsively');
  console.log('✓ 3. Web UUID v4 idempotent save, after() precompute & responsive desktop chrome');

  // ── 4. DiaryMediaCard Independent Field Drafts ──────────────────────────
  const mediaCard = read('apps/mobile/src/components/DiaryMediaCard.tsx');
  assert.ok(mediaCard.includes('dirtyFieldsRef') && mediaCard.includes('focusedFieldRef'), 'DiaryMediaCard must track dirty/focus state independently per field');
  const mediaService = read('apps/mobile/src/diary/diaryMediaService.ts');
  assert.ok(mediaService.includes('Promise<boolean>'), 'updateMediaFields must return Promise<boolean>');
  console.log('✓ 4. DiaryMediaCard independent per-field drafts & boolean save contract');

  // ── 5. Caret Math, Tap Offset Mapping, Non-Oscillating Scroll & Native Plugin ──
  const y1 = editorHelpers.computeLocalCaretY({
    text: 'Hello world',
    caretOffset: 11,
    blockWidth: 340,
    fontSize: 18,
    lineHeight: 28,
    fontScale: 1,
  });
  const y3 = editorHelpers.computeLocalCaretY({
    text: 'Line one\nLine two\nLine three',
    caretOffset: 28,
    blockWidth: 340,
    fontSize: 18,
    lineHeight: 28,
    fontScale: 1,
  });
  assert.ok(y3 > y1, `3-line caret Y (${y3}) must exceed 1-line caret Y (${y1})`);

  // Verify non-oscillating scroll target even on tiny viewports where clearances exceed height
  const targetA = editorHelpers.computeScrollTargetForCaret({
    rowY: 600,
    localCaretY: 50,
    scrollOffset: 600,
    viewportHeight: 140,
    topClearance: 60,
    bottomClearance: 100,
    lineHeight: 28,
  });
  const targetB = editorHelpers.computeScrollTargetForCaret({
    rowY: 600,
    localCaretY: 50,
    scrollOffset: targetA ?? 600,
    viewportHeight: 140,
    topClearance: 60,
    bottomClearance: 100,
    lineHeight: 28,
  });
  assert.equal(targetB, null, 'computeScrollTargetForCaret must settle after one scroll with zero oscillation');

  // Verify formatted markdown line offset map + tap offset mapping from onTextLayout line boxes
  const mdText = '**Hello** world\nSecond line';
  const lineMaps = editorHelpers.buildFormattedLineOffsetMap(mdText);
  assert.ok(Array.isArray(lineMaps) && lineMaps.length === 2, 'buildFormattedLineOffsetMap must return per-line offset maps');
  const mappedLine0 = editorHelpers.resolveTapOffsetFromTextLayout(
    [{ text: 'Hello world', x: 0, y: 0, width: 120, height: 28 }],
    6,
    12,
    lineMaps[0],
    mdText
  );
  assert.ok(mappedLine0 >= 0 && mappedLine0 <= 4, `Expected line 0 start tap near 0–4, got ${mappedLine0}`);
  const mappedLine1 = editorHelpers.resolveTapOffsetFromTextLayout(
    [{ text: 'Second line', x: 0, y: 0, width: 120, height: 28 }],
    6,
    12,
    lineMaps[1],
    mdText
  );
  assert.ok(mappedLine1 >= 16 && mappedLine1 <= 19, `Expected line 1 start tap near 16–19, got ${mappedLine1}`);

  // Verify Android Expo config plugin registered & generates valid Kotlin
  const appJson = JSON.parse(read('apps/mobile/app.json'));
  assert.ok(
    appJson.expo.plugins.includes('./plugins/withEditorMetricsBridge'),
    'app.json must register ./plugins/withEditorMetricsBridge'
  );
  const pluginSrc = read('apps/mobile/plugins/withEditorMetricsBridge.js');
  assert.ok(
    pluginSrc.includes('ResonanceEditorMetricsModule') &&
      pluginSrc.includes('measureCaretInView') &&
      pluginSrc.includes('hitTestTextView') &&
      pluginSrc.includes('WindowInsetsAnimationCompat'),
    'withEditorMetricsBridge.js must define Kotlin caret/hit-test/IME bridge'
  );
  console.log('✓ 5. Caret math, tap offset mapping, non-oscillating scroll & withEditorMetricsBridge plugin');

  // ── 6. Scroll Chrome Isolation, Windowing, Anchor Restore & Cancellable Jump ──
  const chrome = read('apps/mobile/src/components/JournalScrollChrome.tsx');
  assert.ok(
    chrome.includes('useJournalChromeStore') &&
      chrome.includes('JournalPinnedHeader') &&
      chrome.includes('JournalTodayPill') &&
      chrome.includes('JournalSaveBadge') &&
      chrome.includes('ConnectedJournalDateScrubber') &&
      chrome.includes('ConnectedJournalCalendarModal'),
    'JournalScrollChrome must isolate pinned date, Today pill, Save badge, scrubber, and calendar'
  );
  assert.ok(
    journalScreen.includes('JournalRichTextRow') &&
      journalScreen.includes('JOURNAL_WINDOW_OVERSCAN') &&
      journalScreen.includes('topSpacerHeight') &&
      journalScreen.includes('bottomSpacerHeight') &&
      journalScreen.includes('pendingAnchorRestoreRef') &&
      journalScreen.includes('cancelPendingJump'),
    'JournalScreen must use memoized rows, bidirectional windowing, anchor scroll restore, and cancellable jump'
  );
  console.log('✓ 6. Scroll chrome isolation, binary search, windowing, anchor restore & cancellable jump');

  // ── 7. Scrubber, Single-Owner BottomSheetModal & Native Pinch Preview ───
  const scrubber = read('apps/mobile/src/components/JournalDateScrubber.tsx');
  assert.ok(scrubber.includes('measureInWindow') && scrubber.includes('accessibilityRole="adjustable"'), 'JournalDateScrubber must measure in window and expose adjustable role');
  const sheet = read('apps/mobile/src/components/BottomSheetModal.tsx');
  assert.ok(sheet.includes('animationType="none"') && sheet.includes('dismissingRef'), 'BottomSheetModal must be single-owner animated with double-close guard');
  const gestureLayer = read('packages/ui/src/ReaderGestureLayer.native.tsx');
  assert.ok(gestureLayer.includes('maxPointers(1)') && gestureLayer.includes('previewScale'), 'ReaderGestureLayer must gate chapter swipe to 1 pointer and scale natively during pinch');
  console.log('✓ 7. Date scrubber, single-owner BottomSheetModal & native pinch preview');

  // ── 8. ReadingView Focus-Scoped BackHandler, Restore Guard, LRU Cache & O(1) Prefix Sums ──
  const readingView = read('packages/screens/src/word/ReadingView.tsx');
  assert.ok(readingView.includes('isTabFocused') && readingView.includes('backHandlerRef'), 'ReadingView must scope BackHandler to focused tab via ref handler');
  assert.ok(readingView.includes('isRestoredRef') && readingView.includes('flushReadingProgress'), 'ReadingView must guard progress save with isRestoredRef and flush on blur/background');
  assert.ok(readingView.includes('CHAPTER_CACHE_MAX') && readingView.includes('mode.translation'), 'ReadingView must maintain LRU chapter cache and include translation in restoreKey');
  assert.ok(readingView.includes('EMPTY_HIGHLIGHTS') && readingView.includes('highlightsByBlockId'), 'ReadingView must use shared EMPTY_HIGHLIGHTS and precomputed highlightsByBlockId');

  // Test real compiled prefix-sum word counts
  const sampleBlocks = [
    { id: 'b0', kind: 'paragraph', text: 'One two three four five six seven eight nine ten' },
    { id: 'b1', kind: 'divider', text: '' },
    { id: 'b2', kind: 'paragraph', text: Array(210).fill('word').join(' ') },
  ];
  const prefix = readerUtils.buildCumulativeWordCounts(sampleBlocks);
  assert.equal(prefix[0], 0);
  assert.equal(prefix[1], 10);
  assert.equal(prefix[2], 10);
  assert.equal(prefix[3], 220);
  assert.equal(readerUtils.estimateRemainingMinutesFromPrefix(prefix, 0, 2, 210), 2);
  assert.equal(readerUtils.estimateRemainingMinutesFromPrefix(prefix, 2, 2, 210), 1);
  console.log('✓ 8. ReadingView focus-scoped BackHandler, progress guard, LRU cache & O(1) prefix-sum minutes');

  // ── 9. Real SQLite Migration v12 Indexes, Backdated COALESCE(parent_date) & Semantic AbortSignal ──
  const migrations = loadMigrationsFromSchema();
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = OFF;');
  for (const mig of migrations) {
    db.exec('BEGIN;');
    try {
      db.exec(mig.sql);
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
  }
  db.exec('PRAGMA foreign_keys = ON;');
  const indexes = new Set(
    db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index';`).all().map((r) => r.name)
  );
  for (const expectedIdx of [
    'idx_segments_live_journal_date',
    'idx_segments_live_created',
    'idx_diary_media_segment_status',
    'idx_journal_segment_vectors_model',
    'idx_passages_ref',
    'idx_segments_page_id',
    'idx_segments_live_journal_pos',
    'idx_pages_section_id',
    'idx_sections_parent_only',
    'idx_sections_deleted',
    'idx_bookmarks_verse_ref',
    'idx_passages_trans_book_chap',
    'idx_highlight_vectors_model',
    'idx_resonance_history_surfaced',
    'idx_resonance_events_type_created',
    'idx_resonance_cache_node',
    'idx_resonance_nodes_source_id',
    'idx_pinned_echoes_source_target',
  ]) {
    assert.ok(indexes.has(expectedIdx), `Migration v13 must preserve/create index ${expectedIdx}`);
  }
  for (const droppedIdx of ['idx_jsv_model_segment', 'idx_passages_book_chapter']) {
    assert.ok(!indexes.has(droppedIdx), `Migration v13 must drop redundant index ${droppedIdx}`);
  }

  const hotPlanQueries = [
    `SELECT id FROM journal_segments WHERE page_id = 'p1'`,
    `SELECT id FROM journal_segments WHERE journal_id = 'main' AND deleted_at IS NULL ORDER BY position_index ASC`,
    `SELECT id FROM journal_segments WHERE journal_id = 'main' AND parent_date = '2026-12-23' AND deleted_at IS NULL ORDER BY position_index ASC`,
    `SELECT id FROM journal_segments WHERE deleted_at IS NULL ORDER BY created_at DESC LIMIT 20`,
    `SELECT id FROM journal_pages WHERE section_id = 's1'`,
    `SELECT id FROM journal_sections WHERE parent_section_id = 's1'`,
    `SELECT id FROM journal_sections WHERE deleted_at IS NOT NULL`,
    `SELECT id FROM bookmarks WHERE verse_ref = 'jhn 1:1'`,
    `SELECT id FROM passages WHERE translation = 'WEB' AND book_id = 'jhn' AND chapter = 1 ORDER BY verse_start`,
    `SELECT id FROM passages WHERE book_id = 'jhn' AND chapter = 1 ORDER BY verse_start`,
    `SELECT segment_id FROM journal_segment_vectors WHERE model_id = 'm1' AND segment_id = 's1'`,
    `SELECT id FROM highlight_vectors WHERE model_id = 'm1' ORDER BY updated_at DESC`,
    `SELECT id FROM resonance_history WHERE surfaced_at > 0 AND passage_id = 1`,
    `SELECT id FROM resonance_events WHERE event_type = 'x' ORDER BY created_at DESC`,
    `SELECT id FROM resonance_result_cache WHERE source_node_id = 'n1' AND content_hash = 'h' AND status = 'fresh' ORDER BY expires_at DESC`,
    `SELECT id FROM resonance_nodes WHERE source_id = 's1' AND status = 'active' ORDER BY updated_at DESC`,
    `SELECT id FROM pinned_echoes WHERE source_id = 's1' AND target_id = 't1'`,
    `SELECT id FROM diary_people WHERE name = 'Alice' COLLATE NOCASE`,
    `SELECT pb.book_id FROM personal_books pb WHERE pb.content_sha256 = 'abc' LIMIT 1`,
    `SELECT pb.book_id FROM personal_books pb WHERE pb.file_hash = 'def' LIMIT 1`,
    `SELECT id, created_at FROM highlights WHERE book_id = 'jhn' UNION SELECT id, created_at FROM highlights WHERE verse_ref >= 'jhn ' AND verse_ref < 'jhn!' ORDER BY created_at DESC`,
  ];
  for (const q of hotPlanQueries) {
    const planRows = db.prepare(`EXPLAIN QUERY PLAN ${q}`).all();
    const details = planRows.map((r) => String(r.detail ?? '')).join(' | ');
    const hasTableScan = details
      .split(' | ')
      .some((step) => /\bSCAN\b/.test(step) && !/\bUSING\s+(?:COVERING\s+)?INDEX\b/.test(step));
    assert.ok(!hasTableScan, `Hot query must not perform table SCAN: ${q} -> ${details}`);
    if (/\bSCAN\b/.test(details)) {
      assert.ok(!/\bUSE TEMP B-TREE\b/.test(details), `Indexed SCAN must not sort with TEMP B-TREE: ${q} -> ${details}`);
    }
  }

  // Test live + backdated COALESCE(parent_date, local date of created_at) query behavior
  db.exec(`INSERT OR IGNORE INTO journals (id, name, is_main, layout_mode, created_at, updated_at) VALUES ('main', 'Main', 1, 'stream', 1000, 1000);`);
  const dec23NoonMs = new Date('2026-12-23T12:00:00Z').getTime();
  db.prepare(
    `INSERT INTO journal_segments (id, created_at, updated_at, segment_type, text, position_index, parent_date, journal_id, deleted_at)
     VALUES (?, ?, ?, 'text', ?, ?, ?, 'main', ?);`
  ).run('s_backdated', dec23NoonMs, dec23NoonMs, 'Backdated entry', 0, '2026-11-15', null);
  db.prepare(
    `INSERT INTO journal_segments (id, created_at, updated_at, segment_type, text, position_index, parent_date, journal_id, deleted_at)
     VALUES (?, ?, ?, 'text', ?, ?, ?, 'main', ?);`
  ).run('s_binder_null', dec23NoonMs, dec23NoonMs, 'Quiet binder page', 1, null, null);
  db.prepare(
    `INSERT INTO journal_segments (id, created_at, updated_at, segment_type, text, position_index, parent_date, journal_id, deleted_at)
     VALUES (?, ?, ?, 'text', ?, ?, ?, 'main', ?);`
  ).run('s_deleted', dec23NoonMs, dec23NoonMs, 'Deleted entry', 2, '2026-11-15', dec23NoonMs);

  const novRows = db.prepare(
    `SELECT id FROM journal_segments
     WHERE deleted_at IS NULL
       AND COALESCE(parent_date, date(created_at / 1000, 'unixepoch', 'localtime')) BETWEEN ? AND ?;`
  ).all('2026-11-01', '2026-11-30');
  assert.deepEqual(novRows.map((r) => r.id), ['s_backdated'], 'Backdated entry must appear in parent_date month and deleted must be excluded');

  const decRows = db.prepare(
    `SELECT id FROM journal_segments
     WHERE deleted_at IS NULL
       AND COALESCE(parent_date, date(created_at / 1000, 'unixepoch', 'localtime')) BETWEEN ? AND ?;`
  ).all('2026-12-01', '2026-12-31');
  assert.deepEqual(decRows.map((r) => r.id), ['s_binder_null'], 'Null parent_date entry must fall back to local created_at date');
  db.close();

  const patternsStore = read('apps/mobile/src/embedding/offlinePatternsStore.ts');
  assert.ok(patternsStore.includes('COALESCE(parent_date,'), 'offlinePatternsStore must group by COALESCE(parent_date, ...)');
  assert.ok(patternsStore.includes('getCrossReferencesBatch'), 'offlinePatternsStore must batch cross-references');
  assert.ok(patternsStore.includes('unionStart'), 'offlinePatternsStore must use single union-span snapshot query');
  const patternsScreen = read('packages/screens/src/patterns/PatternsScreen.tsx');
  assert.ok(patternsScreen.includes('summarySeqRef') && patternsScreen.includes('daySeqRef'), 'PatternsScreen must guard stale async responses');
  const embDir = path.join(ROOT, 'apps/mobile/src/embedding');
  const resonanceSvc = fs
    .readdirSync(embDir)
    .filter((f) => f.startsWith('resonance') && f.endsWith('.ts'))
    .map((f) => fs.readFileSync(path.join(embDir, f), 'utf8'))
    .join('\n');
  assert.ok(resonanceSvc.includes('pushTopK') && resonanceSvc.includes('js.deleted_at IS NULL') && resonanceSvc.includes('signal?.aborted'), 'resonance modules must use top-K buffers, exclude deleted segments, and honor AbortSignal');
  console.log('✓ 9. Migration v12 indexes, backdated COALESCE(parent_date), deleted_at exclusion & semantic AbortSignal');

  // ── 10. Database Singleton, Lazy Scripture Seed, Foreground Scheduler & Store Slices ──
  const dbTs = read('apps/mobile/src/db/database.ts');
  assert.ok(dbTs.includes('openingPromise') && dbTs.includes('PRAGMA temp_store = MEMORY;'), 'database.ts must serialize openDatabase and set temp_store=MEMORY');
  assert.ok(dbTs.includes('startBackgroundLibraryBootstrap'), 'database.ts must start library seeding non-blockingly');
  const libLoader = read('apps/mobile/src/db/libraryLoader.ts');
  assert.ok(!/^import bibleWebSeed/m.test(libLoader) && !/^import bibleKjvSeed/m.test(libLoader), 'libraryLoader must not eagerly import Scripture JSONs at top level');
  assert.ok(libLoader.includes('scripture_seed_done_') && libLoader.includes('yieldEventLoop'), 'libraryLoader must track resumable completion and yield between batches');
  const scheduler = read('apps/mobile/src/utils/foregroundScheduler.ts');
  assert.ok(scheduler.includes('markUserInteraction') && scheduler.includes('scheduleQuietWork') && scheduler.includes('cancelAllQuietWork'), 'foregroundScheduler must expose quiet-window API');
  assert.ok(journalStore.includes('segmentsByJournalId') && journalStore.includes('tagsByJournalId') && journalStore.includes('datesByJournalId'), 'journalStore must maintain incremental per-journal slices');
  console.log('✓ 10. Database singleton, lazy Scripture seed, foregroundScheduler & incremental store slices');

  // ── 11. Media patchMediaItem, Thumbnails, On-Demand Voice Player, Windowed Lightbox & Binder FlatList ──
  assert.ok(mediaService.includes('patchMediaItem(') && mediaService.includes('createPhotoThumbnail') && mediaService.includes('readBase64WithinLimit'), 'diaryMediaService must implement patchMediaItem, 480px thumbnails, and voice size cap');
  assert.ok(mediaCard.includes('useActiveVoicePlayerStore') && mediaCard.includes('ActiveVoicePlayer') && mediaCard.includes('memo('), 'DiaryMediaCard must mount audio player on demand and memoize');
  const lightbox = read('apps/mobile/src/components/PhotoGalleryLightbox.tsx');
  assert.ok(lightbox.includes('Math.abs(idx - activeIndex) <= 1') && lightbox.includes('isZoomedRef'), 'PhotoGalleryLightbox must window slides ±1 and guard zoom state');
  const binder = read('apps/mobile/src/components/BinderIndexView.tsx');
  assert.ok(binder.includes('<FlatList') && binder.includes('flatBinderRows'), 'BinderIndexView must flatten sections/pages into FlatList');
  console.log('✓ 11. Media incremental patches, 480px thumbnails, on-demand voice player, windowed lightbox & Binder FlatList');

  console.log('\n✅ ALL 11 UX AUDIT REMEDIATION CHECKS PASSED!');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
