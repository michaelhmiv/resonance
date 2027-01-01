/**
 * Automated contract & unit verification suite for the Resonance UX Roadmap
 * (Milestone 1: Waves 1 & 2).
 *
 * Tests:
 *  1. Real SQLite Migration v1 -> v11 (`node:sqlite` `:memory:`) with FK check
 *  2. Backup Format v4 constants, v3 -> v4 merge, `pinnedEchoes` merge/tombstone,
 *     `parent_section_id` orphan/cycle guard, and Trash exclusion + nested paths
 *     in `buildMarkdownVaultFiles`
 *  3. Pure `@resonance/core` `editor-helpers.ts`, `segmentModel.ts`, and
 *     `patterns-engine.ts` (`7d` / `1y` windows)
 *  4. Static web-safety guard ensuring zero native-only imports in non-`.native`
 *     files under `packages/ui/src/` and `packages/screens/src/`
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(process.cwd());

function loadMigrationsFromSchema() {
  const src = fs.readFileSync(
    path.join(ROOT, 'apps/mobile/src/db/schema.ts'),
    'utf8'
  );
  const migrations = [];
  const regex = /version:\s*(\d+),[\s\S]*?sql:\s*`([\s\S]*?)`,/g;
  let m;
  while ((m = regex.exec(src)) !== null) {
    migrations.push({ version: Number(m[1]), sql: m[2] });
  }
  assert.ok(migrations.length >= 11, `Expected >= 11 migrations, got ${migrations.length}`);
  assert.ok(migrations[migrations.length - 1].version >= 11, 'Latest migration must be at least v11');
  return migrations;
}

function getColumnNames(db, table) {
  return new Set(
    db
      .prepare(`PRAGMA table_info(${table});`)
      .all()
      .map((r) => r.name)
  );
}

function walkFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

let tmpDir = null;

try {
  // ── 1. Real SQLite Migration v11 ──────────────────────────────────────────
  console.log('1) Testing SQLite Migration v1 -> v11…');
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

  const segCols = getColumnNames(db, 'journal_segments');
  assert.ok(segCols.has('starred'), 'journal_segments must have starred');
  assert.ok(segCols.has('deleted_at'), 'journal_segments must have deleted_at');

  const pageCols = getColumnNames(db, 'journal_pages');
  assert.ok(pageCols.has('pinned'), 'journal_pages must have pinned');
  assert.ok(pageCols.has('deleted_at'), 'journal_pages must have deleted_at');

  const secCols = getColumnNames(db, 'journal_sections');
  assert.ok(secCols.has('parent_section_id'), 'journal_sections must have parent_section_id');
  assert.ok(secCols.has('deleted_at'), 'journal_sections must have deleted_at');

  const journalCols = getColumnNames(db, 'journals');
  assert.ok(journalCols.has('accent_color'), 'journals must have accent_color');
  assert.ok(journalCols.has('icon'), 'journals must have icon');

  const pbCols = getColumnNames(db, 'personal_books');
  assert.ok(pbCols.has('cover_uri'), 'personal_books must have cover_uri');
  assert.ok(pbCols.has('cover_color'), 'personal_books must have cover_color');

  const dmCols = getColumnNames(db, 'diary_media');
  assert.ok(dmCols.has('waveform_json'), 'diary_media must have waveform_json');

  const tables = new Set(
    db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table';`)
      .all()
      .map((r) => r.name)
  );
  assert.ok(tables.has('pinned_echoes'), 'pinned_echoes table must exist');

  // Exercise real CRUD across v11 columns and nested FK
  const now = Date.now();
  db.prepare(
    `INSERT INTO journals (id, name, is_main, layout_mode, sort_order, accent_color, icon, created_at, updated_at)
     VALUES ('j_binder', 'Field Notes', 0, 'binder', 1, '#8b7355', 'feather', ?, ?);`
  ).run(now, now);
  db.prepare(
    `INSERT INTO journal_sections (id, journal_id, name, sort_order, parent_section_id, deleted_at, created_at, updated_at)
     VALUES ('sec_root', 'j_binder', 'Theology', 0, NULL, NULL, ?, ?);`
  ).run(now, now);
  db.prepare(
    `INSERT INTO journal_sections (id, journal_id, name, sort_order, parent_section_id, deleted_at, created_at, updated_at)
     VALUES ('sec_child', 'j_binder', 'Psalms', 1, 'sec_root', NULL, ?, ?);`
  ).run(now, now);
  db.prepare(
    `INSERT INTO journal_pages (id, journal_id, section_id, title, sort_order, pinned, deleted_at, created_at, updated_at)
     VALUES ('pg_1', 'j_binder', 'sec_child', 'Lament Studies', 0, 1, NULL, ?, ?);`
  ).run(now, now);
  db.prepare(
    `INSERT INTO journal_segments (id, journal_id, page_id, created_at, updated_at, segment_type, text, position_index, parent_date, starred, deleted_at)
     VALUES ('seg_1', 'j_binder', 'pg_1', ?, ?, 'text', 'Psalm 23:1 notes', 0, '2026-12-21', 1, NULL);`
  ).run(now, now);
  db.prepare(
    `INSERT INTO pinned_echoes (id, source_kind, source_id, source_excerpt, target_kind, target_id, target_ref, target_book_id, target_chapter, target_verse, target_passage_id, target_text, why_summary, created_at, updated_at)
     VALUES ('pe_1', 'text', 'seg_1', 'restless heart', 'scripture', 'ps23_1', 'Psalms 23:1', 'Psalms', 23, 1, 100, 'The Lord is my shepherd', 'Shared concept: shepherd', ?, ?);`
  ).run(now, now);

  assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM pinned_echoes;`).get().c, 1);
  assert.deepEqual(db.prepare(`PRAGMA foreign_key_check;`).all(), [], 'No FK violations allowed');
  db.close();
  console.log('   ✓ SQLite Migration v11 schema, CRUD & foreign_key_check passed');

  // ── 2. Compile core TS modules to tmpDir ──────────────────────────────────
  console.log('2) Compiling @resonance/core modules for live tests…');
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resonance-ux-roadmap-'));
  fs.symlinkSync(
    path.join(ROOT, 'node_modules'),
    path.join(tmpDir, 'node_modules'),
    'junction'
  );

  const coreFiles = [
    'packages/core/src/types.ts',
    'packages/core/src/backup-types.ts',
    'packages/core/src/backup-crypto.ts',
    'packages/core/src/backup-merge.ts',
    'packages/core/src/markdown-export.ts',
    'packages/core/src/bible-canon.ts',
    'packages/core/src/reader-utils.ts',
    'packages/core/src/epub-pdf-enhancements.ts',
    'packages/core/src/document-parsers.ts',
    'packages/core/src/editor-helpers.ts',
    'packages/core/src/segmentModel.ts',
    'packages/core/src/tfidf.ts',
    'packages/core/src/patterns-engine.ts',
  ].map((p) => path.join(ROOT, p));

  execFileSync(
    'npx',
    [
      'tsc',
      ...coreFiles,
      '--outDir',
      tmpDir,
      '--module',
      'commonjs',
      '--target',
      'ES2022',
      '--moduleResolution',
      'node',
      '--ignoreDeprecations',
      '6.0',
      '--esModuleInterop',
      '--skipLibCheck',
    ],
    { cwd: ROOT, stdio: 'pipe' }
  );

  const backupTypes = require(path.join(tmpDir, 'backup-types.js'));
  const backupMerge = require(path.join(tmpDir, 'backup-merge.js'));
  const mdExport = require(path.join(tmpDir, 'markdown-export.js'));
  const editorHelpers = require(path.join(tmpDir, 'editor-helpers.js'));
  const segModel = require(path.join(tmpDir, 'segmentModel.js'));
  const patternsEngine = require(path.join(tmpDir, 'patterns-engine.js'));
  const readerUtils = require(path.join(tmpDir, 'reader-utils.js'));
  const docParsers = require(path.join(tmpDir, 'document-parsers.js'));

  // ── 3. Backup Format v4, Cycle Guard & Markdown Export ────────────────────
  console.log('3) Testing Backup Format v4 merge, cycle guard & Trash exclusion…');
  assert.equal(backupTypes.BACKUP_FORMAT_VERSION, 4);
  assert.equal(backupTypes.SUPPORTED_BACKUP_FORMAT_VERSION, 4);
  assert.throws(
    () => backupMerge.assertSupportedBackupFormat(5),
    /newer than this version of Resonance supports/
  );

  const baseState = (deviceId, formatVersion = 4) => ({
    formatVersion,
    schemaVersion: 11,
    exportedAt: now,
    deviceId,
    journals: [
      {
        id: 'main',
        name: 'Main Journal',
        is_main: 1,
        layout_mode: 'stream',
        archived_at: null,
        sort_order: 0,
        created_at: 0,
        updated_at: 0,
      },
      {
        id: 'j_binder',
        name: 'Study Binder',
        is_main: 0,
        layout_mode: 'binder',
        archived_at: null,
        sort_order: 1,
        accent_color: '#8b7355',
        icon: 'book',
        created_at: now - 1000,
        updated_at: now,
      },
    ],
    journalSections: [],
    journalPages: [],
    journalSegments: [],
    highlights: [],
    annotations: [],
    bookmarks: [],
    readingProgress: [],
    readingEvents: [],
    resonanceEvents: [],
    diaryPeople: [],
    diaryMedia: [],
    diaryMediaPeople: [],
    journalSegmentPeople: [],
    personalBooks: [],
    pinnedEchoes: [],
    portableSettings: { smart_typography: 'true', privacy_screen_enabled: 'true' },
    tombstones: [],
  });

  const local = baseState('dev_a', 3);
  local.journalSections = [
    {
      id: 'sec_a',
      journal_id: 'j_binder',
      name: 'Alpha',
      sort_order: 0,
      parent_section_id: 'sec_b', // forms cycle with remote sec_b
      deleted_at: null,
      created_at: now,
      updated_at: now,
    },
    {
      id: 'sec_cross',
      journal_id: 'j_binder',
      name: 'Cross',
      sort_order: 2,
      parent_section_id: 'sec_other_journal',
      deleted_at: null,
      created_at: now,
      updated_at: now,
    },
  ];
  local.pinnedEchoes = [
    {
      id: 'pe_keep',
      source_kind: 'text',
      source_id: 'seg_1',
      source_excerpt: 'peace',
      target_kind: 'scripture',
      target_id: 'jn14',
      target_ref: 'John 14:27',
      target_book_id: 'John',
      target_chapter: 14,
      target_verse: 27,
      target_passage_id: 1,
      target_text: 'Peace I leave with you',
      why_summary: 'Shared: peace',
      created_at: now,
      updated_at: now,
    },
    {
      id: 'pe_del',
      source_kind: 'text',
      source_id: 'seg_1',
      source_excerpt: 'old',
      target_kind: 'scripture',
      target_id: 'gen1',
      target_ref: 'Genesis 1:1',
      target_book_id: 'Genesis',
      target_chapter: 1,
      target_verse: 1,
      target_passage_id: 2,
      target_text: 'In the beginning',
      why_summary: null,
      created_at: now - 5000,
      updated_at: now - 5000,
    },
  ];

  const remote = baseState('dev_b', 4);
  remote.journalSections = [
    {
      id: 'sec_b',
      journal_id: 'j_binder',
      name: 'Beta',
      sort_order: 1,
      parent_section_id: 'sec_a', // 2-node cycle
      deleted_at: null,
      created_at: now,
      updated_at: now,
    },
  ];
  remote.tombstones = [
    { entity_type: 'pinned_echo', entity_id: 'pe_del', deleted_at: now },
  ];

  const mergedRes = backupMerge.mergeDurableState(
    local,
    remote,
    { honorTombstones: true, applySettings: true },
    now + 100
  );
  assert.equal(mergedRes.merged.formatVersion, 4);
  assert.equal(mergedRes.merged.portableSettings.smart_typography, 'true');
  assert.equal(mergedRes.merged.portableSettings.privacy_screen_enabled, undefined, 'Device-local privacy setting must not leak');
  const secA = mergedRes.merged.journalSections.find((s) => s.id === 'sec_a');
  const secB = mergedRes.merged.journalSections.find((s) => s.id === 'sec_b');
  const secCross = mergedRes.merged.journalSections.find((s) => s.id === 'sec_cross');
  assert.equal(secA.parent_section_id, null, 'Cycle must clear sec_a.parent_section_id');
  assert.equal(secB.parent_section_id, null, 'Cycle must clear sec_b.parent_section_id');
  assert.equal(secCross.parent_section_id, null, 'Orphan cross-journal parent must clear');
  assert.deepEqual(mergedRes.merged.pinnedEchoes.map((e) => e.id), ['pe_keep'], 'Tombstoned pinned echo must be pruned');

  // Markdown vault: exclude soft-deleted items & emit nested folder path with accurate media prefix
  const exportState = baseState('dev_exp', 4);
  exportState.journalSections = [
    { id: 'sec_p', journal_id: 'j_binder', name: 'Old Testament', sort_order: 0, parent_section_id: null, deleted_at: null, created_at: now, updated_at: now },
    { id: 'sec_c', journal_id: 'j_binder', name: 'Psalms', sort_order: 1, parent_section_id: 'sec_p', deleted_at: null, created_at: now, updated_at: now },
    { id: 'sec_trash', journal_id: 'j_binder', name: 'Deleted Folder', sort_order: 2, parent_section_id: null, deleted_at: now, created_at: now, updated_at: now },
  ];
  exportState.journalPages = [
    { id: 'pg_active', journal_id: 'j_binder', section_id: 'sec_c', title: 'Psalm 23', sort_order: 0, pinned: 1, deleted_at: null, created_at: now, updated_at: now },
    { id: 'pg_trashed', journal_id: 'j_binder', section_id: null, title: 'Ghost Page', sort_order: 1, pinned: 0, deleted_at: now, created_at: now, updated_at: now },
  ];
  exportState.journalSegments = [
    { id: 's_photo', journal_id: 'j_binder', page_id: 'pg_active', created_at: now, updated_at: now, segment_type: 'photo', text: 'Sunrise', position_index: 0, parent_date: '2026-12-21', starred: 1, deleted_at: null },
    { id: 's_trash', journal_id: 'main', page_id: null, created_at: now, updated_at: now, segment_type: 'text', text: 'Do not export trashed entry', position_index: 0, parent_date: '2026-12-21', starred: 0, deleted_at: now },
  ];
  exportState.diaryMedia = [
    {
      id: 'dm_1',
      segment_id: 's_photo',
      kind: 'photo',
      relative_path: 'photos/sunrise.jpg',
      thumb_relative_path: null,
      file_sha256: null,
      thumb_sha256: null,
      mime_type: 'image/jpeg',
      byte_size: 1024,
      duration_ms: null,
      width: 100,
      height: 100,
      caption: 'Morning light',
      transcript: null,
      ai_summary: null,
      ocr_text: null,
      moment_type: null,
      location_label: null,
      captured_at: now,
      processing_status: 'ready',
      ai_model_used: null,
      created_at: now,
      updated_at: now,
    },
  ];
  const vault = mdExport.buildMarkdownVaultFiles(exportState, { includeMediaLinks: true, exportedAt: now });
  const nestedFile = vault.files.find((f) => f.relativePath === 'Journals/Study Binder/Old Testament/Psalms/Psalm 23.md');
  assert.ok(nestedFile, 'Nested section Binder page must export at Journals/Study Binder/Old Testament/Psalms/Psalm 23.md');
  assert.ok(nestedFile.content.includes('../../../../Media/photos/sunrise.jpg'), 'Nested depth-2 page must use 4 ../ levels for Media links');
  assert.ok(!vault.files.some((f) => f.content.includes('Do not export trashed entry')), 'Soft-deleted segments must be excluded from Markdown export');
  assert.ok(!vault.files.some((f) => f.relativePath.includes('Ghost Page')), 'Soft-deleted pages must be excluded from Markdown export');
  console.log('   ✓ Backup Format v4 merge, cycle guard & Trash exclusion passed');

  // ── 4. Pure editor-helpers, segmentModel & patterns-engine ───────────────
  console.log('4) Testing editor-helpers, segmentModel & patterns-engine…');
  assert.deepEqual(
    editorHelpers.computeSmartListEnter('- item', 6),
    { nextText: '- item\n- ', nextCursor: 9 }
  );
  assert.deepEqual(
    editorHelpers.computeSmartListEnter('* item', 6),
    { nextText: '* item\n* ', nextCursor: 9 }
  );
  assert.deepEqual(
    editorHelpers.computeSmartListEnter('• item', 6),
    { nextText: '• item\n• ', nextCursor: 9 }
  );
  assert.deepEqual(
    editorHelpers.computeSmartListEnter('[ ] task', 8),
    { nextText: '[ ] task\n[ ] ', nextCursor: 13 }
  );
  assert.deepEqual(
    editorHelpers.computeSmartListEnter('- [ ] task', 10),
    { nextText: '- [ ] task\n- [ ] ', nextCursor: 17 }
  );
  assert.deepEqual(
    editorHelpers.computeSmartListEnter('1. first', 8),
    { nextText: '1. first\n2. ', nextCursor: 12 }
  );
  assert.deepEqual(
    editorHelpers.computeSmartListEnter('- ', 2),
    { nextText: '', nextCursor: 0 },
    'Empty list item should exit list'
  );

  // Smart typography
  assert.deepEqual(
    editorHelpers.applySmartTypography('word -', 'word --', 7),
    { nextText: 'word —', nextCursor: 6 }
  );
  assert.equal(
    editorHelpers.applySmartTypography('--', '---', 3),
    null,
    'Horizontal rule --- must not convert'
  );
  assert.deepEqual(
    editorHelpers.applySmartTypography('', '"', 1),
    { nextText: '“', nextCursor: 1 }
  );
  assert.deepEqual(
    editorHelpers.applySmartTypography('Hi', 'Hi"', 3),
    { nextText: 'Hi”', nextCursor: 3 }
  );
  assert.deepEqual(
    editorHelpers.applySmartTypography('it', "it'", 3),
    { nextText: 'it’', nextCursor: 3 }
  );

  // Checkboxes
  assert.equal(editorHelpers.toggleCheckboxAtLine('- [ ] buy bread', 0), '- [x] buy bread');
  assert.equal(editorHelpers.toggleCheckboxAtLine('- [x] buy bread', 0), '- [ ] buy bread');

  // Rich token parsing
  const parsedLines = editorHelpers.parseRichSegmentTokens(
    '- [ ] Read Psalm 23:1 at https://example.com or hi@test.com or 555-123-4567 #prayer @Sarah'
  );
  assert.equal(parsedLines.length, 1);
  assert.equal(parsedLines[0].checkbox?.checked, false);
  const kinds = new Set(parsedLines[0].tokens.map((t) => t.kind));
  assert.ok(kinds.has('scripture_ref'), 'Must detect inline scripture_ref');
  assert.ok(kinds.has('url'), 'Must detect url');
  assert.ok(kinds.has('email'), 'Must detect email');
  assert.ok(kinds.has('phone'), 'Must detect phone');
  assert.ok(kinds.has('tag'), 'Must detect #tag');
  assert.ok(kinds.has('mention'), 'Must detect @mention');

  assert.deepEqual(
    editorHelpers.extractHashtags('Morning #Prayer #grace #123 #ff00aa'),
    ['prayer', 'grace']
  );
  assert.deepEqual(
    editorHelpers.getActiveAutocompleteToken('Thinking about #pr', 18),
    { trigger: '#', query: 'pr', start: 15, end: 18 }
  );
  assert.deepEqual(
    editorHelpers.getActiveAutocompleteToken('Met with @Sa', 12),
    { trigger: '@', query: 'Sa', start: 9, end: 12 }
  );

  // Streaks & heatmap
  const stats = editorHelpers.computeWritingStreaksAndHeatmap(
    ['2026-12-21', '2026-12-20', '2026-12-19', '2026-12-19', '2026-12-10'],
    '2026-12-21',
    12
  );
  assert.equal(stats.currentStreak, 3);
  assert.equal(stats.longestStreak, 3);
  assert.equal(stats.totalDays, 4);
  assert.equal(stats.cells.length, 84);
  assert.equal(stats.cells[stats.cells.length - 3].level, 2, '2 entries on Dec 19 -> level 2');

  // Echo explain-why
  const why = editorHelpers.extractEchoWhyExplanation(
    'Praying for quiet peace amid heavy sorrow',
    'Peace I leave with you, do not let your sorrow overwhelm your prayers.',
    'From Scripture'
  );
  assert.ok(why.sharedTerms.length >= 2, `Expected >=2 shared terms, got ${why.sharedTerms}`);
  assert.ok(why.summary.startsWith('From Scripture · Shared concepts:'));

  // Patterns timeframes
  const refNow = new Date('2026-12-21T12:00:00Z');
  assert.deepEqual(patternsEngine.resolveTimeframeWindow('7d', refNow), {
    start: '2026-12-15',
    end: '2026-12-21',
  });
  assert.deepEqual(patternsEngine.resolveTimeframeWindow('1y', refNow), {
    start: '2025-12-22',
    end: '2026-12-21',
  });

  // sortJournalsForSwitcher: custom order when opted in, recency by default
  const switcherSample = [
    { id: 'j_old_custom', name: 'Pinned First', is_main: false, archived_at: null, sort_order: 1, created_at: 100, updated_at: 100 },
    { id: 'j_recent_auto', name: 'Auto Recent', is_main: false, archived_at: null, sort_order: 2, created_at: 9999, updated_at: 9999 },
    { id: 'main', name: 'Main Journal', is_main: true, archived_at: null, sort_order: 0, created_at: 0, updated_at: 0 },
  ];
  assert.deepEqual(
    segModel.sortJournalsForSwitcher(switcherSample, [], true).map((j) => j.id),
    ['main', 'j_old_custom', 'j_recent_auto']
  );
  assert.deepEqual(
    segModel.sortJournalsForSwitcher(switcherSample, []).map((j) => j.id),
    ['main', 'j_recent_auto', 'j_old_custom']
  );
  console.log('   ✓ editor-helpers, segmentModel & patterns-engine passed');

  // ── 5. Web-Safety Static Guard ────────────────────────────────────────────
  console.log('5) Running web-safety import guard on packages/ui & packages/screens…');
  const forbiddenNativeRe =
    /(?:from\s+['"]|require\(['"])(expo-haptics|expo-clipboard|expo-keep-awake|expo-print|react-native-gesture-handler)['"]/;
  const checkedDirs = [
    path.join(ROOT, 'packages/ui/src'),
    path.join(ROOT, 'packages/screens/src'),
  ];
  const violations = [];
  for (const dir of checkedDirs) {
    for (const file of walkFiles(dir)) {
      if (!/\.tsx?$/.test(file)) continue;
      if (/\.native\.tsx?$/.test(file)) continue;
      const content = fs.readFileSync(file, 'utf8');
      const m = forbiddenNativeRe.exec(content);
      if (m) {
        violations.push(`${path.relative(ROOT, file)} imports ${m[1]}`);
      }
    }
  }
  assert.deepEqual(violations, [], `Web-unsafe native imports found:\n${violations.join('\n')}`);
  console.log('   ✓ Zero forbidden native imports in shared web-compiled files');

  // ── 6. Milestone 2 Contract Checks (Waves 3–5) ────────────────────────────
  console.log('6) Testing Milestone 2 UX Roadmap contracts (Waves 3–5)…');
  const expectedM2Files = [
    'apps/mobile/src/db/queries/uiPrefsQueries.ts',
    'apps/mobile/src/components/JournalCalendarModal.tsx',
    'apps/mobile/src/components/JournalDateScrubber.tsx',
    'apps/mobile/src/components/ScripturePreviewPopover.tsx',
    'apps/mobile/src/components/JournalKeyboardBar.tsx',
    'apps/mobile/src/components/RichJournalSegmentView.tsx',
    'apps/mobile/src/components/JournalTemplatesSheet.tsx',
    'apps/mobile/src/export/singleExportService.ts',
    'apps/mobile/src/components/EntryExportSheet.tsx',
    'apps/mobile/src/components/TrashRecoverySheet.tsx',
    'apps/mobile/src/components/SegmentActionSheet.tsx',
    'apps/mobile/src/components/SwipeableRow.tsx',
    'apps/mobile/src/components/journalAppearance.ts',
  ];
  for (const rel of expectedM2Files) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing Milestone 2 file: ${rel}`);
  }

  const journalDir = path.join(ROOT, 'apps/mobile/src/screens/journal');
  const journalSrc = [
    fs.readFileSync(path.join(ROOT, 'apps/mobile/src/screens/JournalScreen.tsx'), 'utf8'),
    ...(fs.existsSync(journalDir)
      ? fs
          .readdirSync(journalDir)
          .filter((f) => /\.(ts|tsx)$/.test(f))
          .map((f) => fs.readFileSync(path.join(journalDir, f), 'utf8'))
      : []),
  ].join('\n');
  for (const token of [
    'BackHandler',
    'RefreshControl',
    'tabPress',
    'pinnedDate',
    'zenMode',
    'JournalKeyboardBar',
    'RichJournalSegmentView',
    'SwipeableRow',
    'JournalCalendarModal',
    'JournalDateScrubber',
    'TrashRecoverySheet',
    'EntryExportSheet',
    'JournalTemplatesSheet',
    'ScripturePreviewPopover',
    'showToast',
    'JournalSkeleton',
    'EmptyState',
  ]) {
    assert.ok(journalSrc.includes(token), `JournalScreen module group must wire ${token}`);
  }

  const textBlockSrc = fs.readFileSync(
    path.join(ROOT, 'apps/mobile/src/components/JournalTextBlock.tsx'),
    'utf8'
  );
  for (const token of [
    'computeSmartListEnter',
    'applySmartTypography',
    'getActiveAutocompleteToken',
    'setNativeProps',
    'undo:',
    'redo:',
    'defaultValue={localTextRef.current}',
  ]) {
    assert.ok(textBlockSrc.includes(token), `JournalTextBlock.tsx must include ${token}`);
  }
  assert.ok(!textBlockSrc.includes('value={segment.text'), 'JournalTextBlock must remain uncontrolled');

  const captureSrc = fs.readFileSync(
    path.join(ROOT, 'apps/mobile/src/components/DiaryCaptureBar.tsx'),
    'utf8'
  );
  assert.ok(
    !captureSrc.includes('if (!voiceAllowed && !visualAllowed) return null;'),
    'DiaryCaptureBar must unlock local capture for all users'
  );

  const diarySvcSrc = fs.readFileSync(
    path.join(ROOT, 'apps/mobile/src/diary/diaryMediaService.ts'),
    'utf8'
  );
  assert.ok(
    !diarySvcSrc.includes("'local',") && diarySvcSrc.includes('linkPersonToSegment'),
    'diaryMediaService must avoid illegal local status and export linkPersonToSegment'
  );

  const binderSrc = fs.readFileSync(
    path.join(ROOT, 'apps/mobile/src/components/BinderIndexView.tsx'),
    'utf8'
  );
  for (const token of [
    'handleCreatePageGuarded',
    'setErrorText(',
    'PREF_BINDER_SORT',
    'PREF_BINDER_VIEW_MODE',
    'parent_section_id',
    'SwipeableRow',
    'selectedPageIds',
  ]) {
    assert.ok(binderSrc.includes(token), `BinderIndexView.tsx must include ${token}`);
  }

  const switcherSrc = fs.readFileSync(
    path.join(ROOT, 'apps/mobile/src/components/JournalSwitcherSheet.tsx'),
    'utf8'
  );
  for (const token of [
    'if (!props.visible) return null;',
    'useCustomOrder',
    'JOURNAL_ACCENT_PALETTE',
    'JOURNAL_ICON_OPTIONS',
    'Recently Deleted',
  ]) {
    assert.ok(switcherSrc.includes(token), `JournalSwitcherSheet.tsx must include ${token}`);
  }
  console.log('   ✓ All Milestone 2 contract assertions passed');

  // ── 7. Milestone 3 Contract Checks (Waves 6–7) ────────────────────────────
  console.log('7) Testing Milestone 3 UX Roadmap contracts (Waves 6–7)…');

  // Reader v2.5 preferences defaults & round-trip parsing
  const defaultPrefs = readerUtils.parseReaderPreferences(null);
  assert.equal(defaultPrefs.edgeTapNavigation, false, 'edgeTapNavigation must default false');
  assert.equal(defaultPrefs.keepAwake, true, 'keepAwake must default true');
  assert.equal(defaultPrefs.lastHighlightColor, undefined, 'lastHighlightColor must default undefined');

  const roundTripPrefs = readerUtils.parseReaderPreferences(
    JSON.stringify({
      lastHighlightColor: '#c9a25a',
      lastHighlightStyle: 'underline',
      edgeTapNavigation: true,
      keepAwake: false,
      fontSize: 20,
    })
  );
  assert.equal(roundTripPrefs.lastHighlightColor, '#c9a25a');
  assert.equal(roundTripPrefs.lastHighlightStyle, 'underline');
  assert.equal(roundTripPrefs.edgeTapNavigation, true);
  assert.equal(roundTripPrefs.keepAwake, false);
  assert.equal(roundTripPrefs.fontSize, 20);

  // Reading time left estimator
  const mkWords = (n) => Array.from({ length: n }, () => 'word').join(' ');
  const sampleBlocks = [
    { id: 'b0', kind: 'paragraph', text: mkWords(420), chapterIndex: 0, blockIndex: 0 },
    { id: 'b1', kind: 'paragraph', text: mkWords(420), chapterIndex: 0, blockIndex: 1 },
    { id: 'b2', kind: 'paragraph', text: mkWords(210), chapterIndex: 0, blockIndex: 2 },
  ];
  const sampleChapters = [{ index: 0, title: 'Ch 1', startBlockIndex: 0, endBlockIndex: 2 }];
  const remStart = readerUtils.estimateChapterRemainingMinutes(sampleBlocks, sampleChapters, 0, 0, false, 210);
  const remMid = readerUtils.estimateChapterRemainingMinutes(sampleBlocks, sampleChapters, 1, 0, false, 210);
  const remEnd = readerUtils.estimateChapterRemainingMinutes(sampleBlocks, sampleChapters, 2, 0, false, 210);
  assert.ok(remStart > remMid && remMid > remEnd && remEnd >= 1, 'Remaining reading time must decrease monotonically across blocks');
  assert.equal(readerUtils.estimateChapterRemainingMinutes([], [], 0, 0, false), 1);

  // Timeframe window resolver across 7d / 30d / 1y / all
  const m3RefNow = new Date('2026-12-21T12:00:00Z');
  const win7 = patternsEngine.resolveTimeframeWindow('7d', m3RefNow);
  const win30 = patternsEngine.resolveTimeframeWindow('30d', m3RefNow);
  const win1y = patternsEngine.resolveTimeframeWindow('1y', m3RefNow);
  const winAll = patternsEngine.resolveTimeframeWindow('all', m3RefNow);
  assert.ok(win7.start > win30.start && win30.start > win1y.start && win1y.start > winAll.start, 'Timeframe windows must widen monotonically: 7d < 30d < 1y < all');

  // Minimal stored-mode EPUB with cover-image manifest item + aside footnote
  const buildMiniZip = (files) => {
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
      lh.writeUInt16LE(0, 8);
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
  };

  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
  const miniEpub = buildMiniZip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml':
      '<?xml version="1.0"?><container version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    'OEBPS/content.opf': `<?xml version="1.0"?>
      <package xmlns="http://www.idpf.org/2007/opf" version="3.0">
        <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
          <dc:title>Cover &amp; Footnote Book</dc:title>
          <dc:creator>Test Author</dc:creator>
        </metadata>
        <manifest>
          <item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/>
          <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
        </manifest>
        <spine><itemref idref="ch1"/></spine>
      </package>`,
    'OEBPS/cover.png': tinyPng,
    'OEBPS/ch1.xhtml': `<?xml version="1.0"?>
      <html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
        <body>
          <h1>Chapter One</h1>
          <p>Grace abounds here<a epub:type="noteref" href="#fn1">1</a> in quiet faith.</p>
          <aside epub:type="footnote" id="fn1"><p>1. Drawn from the opening reflection.</p></aside>
        </body>
      </html>`,
  });

  const parsedEpub = docParsers.parseEpubBytes(miniEpub, 'cover-note.epub');
  assert.ok(parsedEpub.rawText.includes('Grace abounds here'), 'EPUB rawText must remain intact');
  assert.equal(parsedEpub.warnings.length, 0, `Expected 0 EPUB warnings, got ${parsedEpub.warnings.join('; ')}`);
  assert.ok(parsedEpub.coverImage && parsedEpub.coverImage.ext === 'png', 'EPUB coverImage must extract as png');
  assert.ok(parsedEpub.footnotes && parsedEpub.footnotes.fn1?.includes('opening reflection'), 'EPUB aside footnote must extract');

  console.log('   ✓ All Milestone 3 contract assertions passed');

  // ── 8. Milestone 4 Contract Checks (Waves 8–9) ────────────────────────────
  console.log('8) Testing Milestone 4 UX Roadmap contracts (Waves 8–9)…');

  // Pure core waveform metering & downsampling helpers (#82)
  assert.equal(editorHelpers.normalizeMeteringDb(null), 0.15);
  assert.equal(editorHelpers.normalizeMeteringDb(undefined), 0.15);
  assert.equal(editorHelpers.normalizeMeteringDb(Number.NaN), 0.15);
  assert.equal(editorHelpers.normalizeMeteringDb(-60), 0.08);
  assert.equal(editorHelpers.normalizeMeteringDb(-90), 0.08);
  assert.equal(editorHelpers.normalizeMeteringDb(0), 1);
  const midDb = editorHelpers.normalizeMeteringDb(-30);
  assert.ok(midDb >= 0.53 && midDb <= 0.55, `Expected -30dB ~ 0.54, got ${midDb}`);

  assert.deepEqual(editorHelpers.downsampleWaveformPeaks([], 36), []);
  const rawSamples = Array.from({ length: 120 }, (_, i) => (i % 10 === 0 ? 1.4 : i / 150));
  const peaks = editorHelpers.downsampleWaveformPeaks(rawSamples, 36);
  assert.equal(peaks.length, 36);
  for (const p of peaks) {
    assert.ok(p >= 0.08 && p <= 1.0, `Waveform peak out of bounds: ${p}`);
  }

  // Scheduled theme resolution (#95)
  const nightSched = { enabled: true, start: '21:00', end: '06:30', target: 'warm_night' };
  const atLocal = (hh, mm) => new Date(2026, 11, 21, hh, mm, 0);
  assert.equal(editorHelpers.resolveScheduledTheme('auto', 'light', nightSched, atLocal(22, 15)), 'warm_night');
  assert.equal(editorHelpers.resolveScheduledTheme('auto', 'light', nightSched, atLocal(2, 30)), 'warm_night');
  assert.equal(editorHelpers.resolveScheduledTheme('auto', 'light', nightSched, atLocal(14, 0)), 'light');
  assert.equal(editorHelpers.resolveScheduledTheme('auto', 'dark', nightSched, atLocal(14, 0)), 'dark');
  assert.equal(editorHelpers.resolveScheduledTheme('auto', 'unspecified', nightSched, atLocal(14, 0)), 'light');

  const daySched = { enabled: true, start: '12:00', end: '15:00', target: 'dark' };
  assert.equal(editorHelpers.resolveScheduledTheme('light', 'light', daySched, atLocal(13, 30)), 'dark');
  assert.equal(editorHelpers.resolveScheduledTheme('light', 'dark', daySched, atLocal(16, 0)), 'light');

  const offSched = { enabled: false, start: '21:00', end: '06:30', target: 'dark' };
  assert.equal(editorHelpers.resolveScheduledTheme('warm_night', 'light', offSched, atLocal(23, 0)), 'warm_night');

  // Android Expo config plugins & app.json registration (#22, #91, #92)
  const shortcutsPlugin = require(path.join(ROOT, 'apps/mobile/plugins/withAndroidShortcuts.js'));
  assert.equal(shortcutsPlugin._internals.SHORTCUTS.length, 4);
  const shortcutsXml = shortcutsPlugin._internals.buildShortcutsXml('app.resonance.journal');
  for (const uri of [
    'resonance://today',
    'resonance://record',
    'resonance://search',
    'resonance://continue-reading',
  ]) {
    assert.ok(shortcutsXml.includes(uri), `shortcuts.xml must include ${uri}`);
  }

  const sharePlugin = require(path.join(ROOT, 'apps/mobile/plugins/withAndroidShareTarget.js'));
  const shareKt = sharePlugin._internals.buildModuleKotlin('app.resonance.journal');
  for (const tok of [
    'ResonanceShareModule',
    'consumeInitialShare',
    'ResonanceShareReceived',
    'shared_imports',
    'UUID.randomUUID()',
  ]) {
    assert.ok(shareKt.includes(tok), `ResonanceShareModule.kt must include ${tok}`);
  }

  const privacyPlugin = require(path.join(ROOT, 'apps/mobile/plugins/withPrivacyScreen.js'));
  const privacyKt = privacyPlugin._internals.buildModuleKotlin('app.resonance.journal');
  for (const tok of ['ResonancePrivacyModule', 'setSecureFlag', 'FLAG_SECURE']) {
    assert.ok(privacyKt.includes(tok), `ResonancePrivacyModule.kt must include ${tok}`);
  }

  const appJson = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'apps/mobile/app.json'), 'utf8')
  );
  const registeredPlugins = appJson?.expo?.plugins ?? [];
  for (const p of [
    './plugins/withAndroidShortcuts',
    './plugins/withAndroidShareTarget',
    './plugins/withPrivacyScreen',
  ]) {
    assert.ok(registeredPlugins.includes(p), `app.json expo.plugins must include ${p}`);
  }

  // Static contract token checks across Milestone 4 files
  const assertTokens = (relPath, tokens) => {
    const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    for (const tok of tokens) {
      assert.ok(src.includes(tok), `${relPath} must include ${tok}`);
    }
  };

  const assertCombinedTokens = (relPaths, tokens) => {
    const src = relPaths
      .map((p) => fs.readFileSync(path.join(ROOT, p), 'utf8'))
      .join('\n');
    for (const tok of tokens) {
      assert.ok(src.includes(tok), `${relPaths.join(' + ')} must include ${tok}`);
    }
  };

  assertCombinedTokens(
    [
      'apps/mobile/src/components/DiaryCaptureBar.tsx',
      'apps/mobile/src/components/DiaryVoiceRecorderStrip.tsx',
    ],
    [
      'useKeepScreenAwake',
      'isMeteringEnabled',
      'recorderRef.current.pause',
      'downsampleWaveformPeaks',
      'autoStartVoiceNonce',
    ]
  );
  assertCombinedTokens(
    [
      'apps/mobile/src/components/DiaryMediaCard.tsx',
      'apps/mobile/src/components/DiaryMediaPlayers.tsx',
    ],
    [
      'setPlaybackRate',
      'waveformPeaks',
      'Copy OCR',
      'Insert transcript as text',
      'timeUpdateEventInterval',
      'player.muted',
    ]
  );
  assertTokens('apps/mobile/src/components/PhotoGalleryLightbox.tsx', [
    'GestureHandlerRootView',
    'Gesture.Pinch',
    'DOUBLE_TAP_SCALE',
    'pagingEnabled',
  ]);
  assertTokens('apps/mobile/src/components/AppLockGate.tsx', [
    'appLockGraceMs',
    'privacyScreenEnabled',
  ]);
  assertTokens('apps/mobile/src/screens/SettingsScreen.tsx', [
    'SETTINGS_SEARCH_ITEMS',
    'Backup Now',
    'warm_night',
    'Night theme schedule',
    'Hide content in app switcher',
    'clearDiaryCaches',
    'Media & Local Models',
  ]);
  assertTokens('apps/mobile/src/navigation/RootNavigator.tsx', [
    'resonance://continue-reading',
    'consumeInitialShare',
    'subscribeIncomingShares',
  ]);
  assertTokens('apps/mobile/App.tsx', [
    'resolveScheduledTheme',
    'setPrivacyScreenNative',
  ]);
  assertTokens('apps/mobile/src/db/queries/settingsQueries.ts', [
    'mediaBreakdown',
    'getDiaryStorageStats',
  ]);
  assertTokens('apps/mobile/src/diary/diaryMediaService.ts', [
    'clearDiaryCaches',
    'waveform_json',
  ]);

  // Multi-day caret & scroll viewport math regression (PR #184 jitter fix)
  assert.equal(
    editorHelpers.computeLocalCaretY({
      text: 'Today entry',
      caretOffset: 11,
      blockWidth: 320,
      fontSize: 18,
      lineHeight: 28,
    }),
    36,
    'computeLocalCaretY must return block-local baseline Y (36 for line 1)'
  );
  assert.equal(
    editorHelpers.computeScrollTargetForCaret({
      rowY: 600,
      localCaretY: 36,
      scrollOffset: 450,
      viewportHeight: 400,
      topClearance: 28,
      bottomClearance: 112,
    }),
    null,
    'Visible multi-day caret (636 in [478, 738]) must return null (no scrollTo)'
  );
  assert.notEqual(
    editorHelpers.computeScrollTargetForCaret({
      rowY: 0,
      localCaretY: 36,
      scrollOffset: 450,
      viewportHeight: 400,
      topClearance: 28,
      bottomClearance: 112,
    }),
    null,
    'Omitting rowY (passing block-local 36 directly) must fail the visible-window check'
  );

  console.log('   ✓ All Milestone 4 contract assertions passed');
  console.log('\n✅ ALL UX ROADMAP MILESTONE 1, 2, 3 & 4 CHECKS PASSED!\n');
} finally {
  if (tmpDir && fs.existsSync(tmpDir)) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
