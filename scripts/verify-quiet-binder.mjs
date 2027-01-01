/**
 * Contract verification for Quiet Binder layout mode (Issue #176) and
 * Journal Sheet / Startup Responsiveness hardening:
 *  - Core types & segmentModel (`getJournalLayoutMode`, `getSegmentPageId`,
 *    `insertChronologically` page_id handling)
 *  - SQLite Migration v10 schema definitions
 *  - Backup Format v3 deterministic merge (`mergeJournals`,
 *    `mergeJournalSections`, `mergeJournalPages`, `mergeJournalSegments`,
 *    v1/v2 backward-compatibility, section/journal tombstone orphan guards,
 *    and hard-reject on formatVersion >= 4)
 *  - FocusManager page_id boundary isolation & Markdown Vault binder paths
 *  - BottomSheetModal Android keyboard handling, closed-sheet unmount guards,
 *    error reporting, optimistic store writes, persisted Binder page recency,
 *    empty stub pruning, and staggered startup/foreground sync
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = process.cwd();

function compileCoreSubset(outDir) {
  const files = [
    'packages/core/src/types.ts',
    'packages/core/src/segmentModel.ts',
    'packages/core/src/backup-types.ts',
    'packages/core/src/backup-merge.ts',
  ];
  const tscBin = path.join(ROOT, 'node_modules', '.bin', 'tsc');
  execFileSync(
    tscBin,
    [
      ...files.map((f) => path.join(ROOT, f)),
      '--outDir',
      outDir,
      '--module',
      'commonjs',
      '--target',
      'ES2020',
      '--esModuleInterop',
      '--skipLibCheck',
    ],
    { stdio: 'inherit' }
  );
}

function emptyState(deviceId, formatVersion = 3) {
  return {
    formatVersion,
    schemaVersion: 10,
    exportedAt: 1_700_000_000_000,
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
    portableSettings: {},
    tombstones: [],
  };
}

function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resonance-quiet-binder-'));
  try {
    compileCoreSubset(tmpDir);
    const segModel = require(path.join(tmpDir, 'segmentModel.js'));
    const backupTypes = require(path.join(tmpDir, 'backup-types.js'));
    const backupMerge = require(path.join(tmpDir, 'backup-merge.js'));

    // 1. Segment model & layout_mode helpers
    assert.equal(
      segModel.getJournalLayoutMode({ is_main: true, layout_mode: 'binder' }),
      'stream',
      'Main Journal must always resolve to stream mode'
    );
    assert.equal(
      segModel.getJournalLayoutMode({ is_main: false, layout_mode: 'binder' }),
      'binder'
    );
    assert.equal(
      segModel.getJournalLayoutMode({ is_main: false }),
      'stream',
      'Missing layout_mode defaults to stream'
    );

    const movedToStream = segModel.insertChronologically(
      [],
      [
        {
          id: 's1',
          journal_id: 'j_binder',
          page_id: 'pg_1',
          created_at: 100,
          updated_at: 100,
          segment_type: 'text',
          text: 'From binder page',
          position_index: 0,
          parent_date: '2026-12-18',
        },
      ],
      'main',
      200,
      null
    );
    assert.equal(movedToStream[0].journal_id, 'main');
    assert.equal(movedToStream[0].page_id, null, 'Moving into stream clears page_id');

    const movedToBinder = segModel.insertChronologically(
      [],
      movedToStream,
      'j_binder',
      300,
      'pg_new'
    );
    assert.equal(movedToBinder[0].journal_id, 'j_binder');
    assert.equal(movedToBinder[0].page_id, 'pg_new', 'Moving into binder stamps target page_id');

    // 2. Backup Format v4 constants & version guard
    assert.equal(backupTypes.BACKUP_FORMAT_VERSION, 4);
    assert.equal(backupTypes.SUPPORTED_BACKUP_FORMAT_VERSION, 4);
    assert.throws(
      () => backupMerge.assertSupportedBackupFormat(5),
      /format v5/,
      'Must hard-reject formatVersion > 4'
    );

    // 3. v2 -> v3 backward-compatible import
    const NOW = 1_766_000_000_000;
    const localV3 = emptyState('dev_v3', 3);
    const remoteV2 = {
      ...emptyState('dev_v2', 2),
      schemaVersion: 8,
      journals: [
        {
          id: 'main',
          name: 'Main Journal',
          is_main: 1,
          archived_at: null,
          sort_order: 0,
          created_at: 0,
          updated_at: 0,
        },
        {
          id: 'j_legacy_side',
          name: 'Prayers',
          is_main: 0,
          archived_at: null,
          sort_order: 1,
          created_at: 1000,
          updated_at: 1000,
        },
      ],
      journalSections: undefined,
      journalPages: undefined,
    };
    const mergedV2 = backupMerge.mergeDurableState(
      localV3,
      remoteV2,
      { applySettings: false, honorTombstones: false },
      NOW
    );
    const importedSide = mergedV2.merged.journals.find((j) => j.id === 'j_legacy_side');
    assert.ok(importedSide, 'Legacy v2 side journal should import');
    assert.equal(importedSide.layout_mode, 'stream', 'Legacy v2 side journal defaults to stream');

    // 4. Binder section deletion -> child pages move to Unfiled; journal deletion -> entries rescued to Main
    const localBinder = emptyState('dev_a', 3);
    localBinder.journals.push({
      id: 'j_study',
      name: 'Studies',
      is_main: 0,
      layout_mode: 'binder',
      archived_at: null,
      sort_order: 1,
      created_at: 1000,
      updated_at: 1000,
    });
    localBinder.journalSections.push({
      id: 'sec_1',
      journal_id: 'j_study',
      name: 'Romans',
      sort_order: 0,
      created_at: 1100,
      updated_at: 1100,
    });
    localBinder.journalPages.push({
      id: 'pg_1',
      journal_id: 'j_study',
      section_id: 'sec_1',
      title: 'Chapter 8 Notes',
      sort_order: 0,
      created_at: 1200,
      updated_at: 1200,
    });
    localBinder.journalSegments.push({
      id: 'seg_pg_1',
      journal_id: 'j_study',
      page_id: 'pg_1',
      created_at: 1300,
      updated_at: 1300,
      segment_type: 'text',
      text: 'No condemnation.',
      position_index: 0,
      parent_date: '2026-12-18',
    });

    // Remote tombstones section `sec_1`
    const remoteDeleteSec = emptyState('dev_b', 3);
    remoteDeleteSec.tombstones.push({
      entity_type: 'journal_section',
      entity_id: 'sec_1',
      deleted_at: NOW - 1000,
    });

    const afterSecDelete = backupMerge.mergeDurableState(
      localBinder,
      remoteDeleteSec,
      { applySettings: false, honorTombstones: true },
      NOW
    );
    assert.equal(afterSecDelete.merged.journalSections.length, 0, 'Tombstoned section removed');
    assert.equal(afterSecDelete.merged.journalPages.length, 1, 'Child page preserved');
    assert.equal(
      afterSecDelete.merged.journalPages[0].section_id,
      null,
      'Child page falls back to Unfiled (section_id = null)'
    );
    assert.equal(
      afterSecDelete.merged.journalSegments[0].page_id,
      'pg_1',
      'Segment stays attached to its preserved page'
    );

    // Remote tombstones the entire binder journal `j_study`
    const remoteDeleteJournal = emptyState('dev_c', 3);
    remoteDeleteJournal.tombstones.push({
      entity_type: 'journal',
      entity_id: 'j_study',
      deleted_at: NOW - 500,
    });

    const afterJournalDelete = backupMerge.mergeDurableState(
      localBinder,
      remoteDeleteJournal,
      { applySettings: false, honorTombstones: true },
      NOW
    );
    assert.equal(afterJournalDelete.merged.journals.length, 1, 'Only Main Journal remains');
    assert.equal(afterJournalDelete.merged.journalSections.length, 0, 'Orphan sections dropped');
    assert.equal(afterJournalDelete.merged.journalPages.length, 0, 'Orphan pages dropped');
    assert.equal(afterJournalDelete.merged.journalSegments.length, 1, 'Writing preserved!');
    assert.equal(afterJournalDelete.merged.journalSegments[0].journal_id, 'main');
    assert.equal(afterJournalDelete.merged.journalSegments[0].page_id, null);

    // 5. Static contract checks on SQLite Migration v10, focusManager, and markdown-export
    const schemaSrc = fs.readFileSync(
      path.join(ROOT, 'apps/mobile/src/db/schema.ts'),
      'utf8'
    );
    assert.match(schemaSrc, /version:\s*10\b/, 'Migration v10 must exist');
    assert.match(schemaSrc, /layout_mode TEXT NOT NULL DEFAULT 'stream'/);
    assert.match(schemaSrc, /CREATE TABLE IF NOT EXISTS journal_sections/);
    assert.match(schemaSrc, /CREATE TABLE IF NOT EXISTS journal_pages/);
    assert.match(schemaSrc, /ADD COLUMN page_id TEXT/);

    const focusSrc = fs.readFileSync(
      path.join(ROOT, 'apps/mobile/src/journal/focusManager.ts'),
      'utf8'
    );
    assert.match(
      focusSrc,
      /getSegmentPageId\(segs\[i\]\)\s*!==\s*pid/,
      'focusManager segmentContext must scope by page_id'
    );

    const mdSrc = fs.readFileSync(
      path.join(ROOT, 'packages/core/src/markdown-export.ts'),
      'utf8'
    );
    assert.match(mdSrc, /layout: binder/, 'Markdown export must tag binder pages');
    assert.match(
      mdSrc,
      /Journals\/\$\{folderName\}\/\$\{secFolder\}\$\{safeTitle\}\.md/,
      'Markdown export must emit section subfolder paths for binder pages'
    );

    // 6. Responsiveness & reliability contract checks (sheets, keyboard, deferred boot sync)
    const sheetSrc = fs.readFileSync(
      path.join(ROOT, 'apps/mobile/src/components/BottomSheetModal.tsx'),
      'utf8'
    );
    assert.ok(
      sheetSrc.includes("Keyboard.addListener('keyboardDidShow'") &&
        !sheetSrc.includes("behavior={Platform.OS === 'ios' ? 'padding' : 'height'}"),
      'BottomSheetModal must track Android keyboard height explicitly instead of behavior="height"'
    );

    const switcherSrc = fs.readFileSync(
      path.join(ROOT, 'apps/mobile/src/components/JournalSwitcherSheet.tsx'),
      'utf8'
    );
    assert.ok(
      switcherSrc.includes('if (!props.visible) return null;'),
      'JournalSwitcherSheet must unmount completely when closed'
    );
    assert.ok(
      switcherSrc.includes('InteractionManager.runAfterInteractions') &&
        switcherSrc.includes('setErrorText('),
      'JournalSwitcherSheet must surface creation errors and defer post-create focus'
    );

    const moveSheetSrc = fs.readFileSync(
      path.join(ROOT, 'apps/mobile/src/components/MoveToJournalSheet.tsx'),
      'utf8'
    );
    assert.ok(
      moveSheetSrc.includes('if (!props.visible) return null;'),
      'MoveToJournalSheet must unmount completely when closed'
    );

    const binderViewSrc = fs.readFileSync(
      path.join(ROOT, 'apps/mobile/src/components/BinderIndexView.tsx'),
      'utf8'
    );
    assert.ok(
      binderViewSrc.includes('handleCreatePageGuarded') &&
        binderViewSrc.includes('setErrorText('),
      'BinderIndexView must guard against double-tap duplicate creation and surface errors'
    );

    const backupStoreSrc = fs.readFileSync(
      path.join(ROOT, 'apps/mobile/src/backup/backupStore.ts'),
      'utf8'
    );
    assert.ok(
      backupStoreSrc.includes('InteractionManager.runAfterInteractions'),
      'backupStore must defer startup catch-up sync after interactions'
    );

    const mirrorSrc = fs.readFileSync(
      path.join(ROOT, 'apps/mobile/src/export/markdownMirrorService.ts'),
      'utf8'
    );
    assert.ok(
      mirrorSrc.includes('InteractionManager.runAfterInteractions') &&
        mirrorSrc.includes('yieldToUi'),
      'markdownMirrorService must defer startup catch-up and yield during sync'
    );

    // 7. Pass 2+3 contract checks (App foreground stagger, optimistic store & page persistence, sheet/settings caching)
    const appSrc = fs.readFileSync(path.join(ROOT, 'apps/mobile/App.tsx'), 'utf8');
    assert.ok(
      appSrc.includes('InteractionManager.runAfterInteractions') &&
        appSrc.includes('clearForegroundTimers'),
      'App.tsx must stagger foreground tasks and cancel pending timers on background/unmount'
    );

    const storeSrc = fs.readFileSync(
      path.join(ROOT, 'apps/mobile/src/journal/journalStore.ts'),
      'utf8'
    );
    assert.ok(
      storeSrc.includes('pendingPageTouches') &&
        storeSrc.includes('UPDATE journal_pages SET updated_at = MAX(updated_at, ?)'),
      'journalStore must persist journal_pages.updated_at in flushPending()'
    );
    assert.ok(
      storeSrc.includes('pruneEmptyBinderPageStub'),
      'journalStore must prune untouched empty Quiet Binder page stubs when navigating away'
    );

    const memoriesSrc = fs.readFileSync(
      path.join(ROOT, 'apps/mobile/src/components/MemoriesAndPeopleSheet.tsx'),
      'utf8'
    );
    assert.ok(
      memoriesSrc.includes('if (!props.visible) return null;'),
      'MemoriesAndPeopleSheet must unmount completely when closed'
    );

    const settingsCompSrc = fs.readFileSync(
      path.join(ROOT, 'apps/mobile/src/screens/settings/components.tsx'),
      'utf8'
    );
    assert.ok(
      settingsCompSrc.includes('new WeakMap<ThemeColors'),
      'settings/components.tsx must cache StyleSheets per theme via WeakMap'
    );

    // 8. Issue #181 contract checks (JournalScreen memoized extraData & rollover decoupling,
    //    Settings WeakMap caching & granular selectors, Resonance media size guard, backup yields)
    const journalDir = path.join(ROOT, 'apps/mobile/src/screens/journal');
    const journalScreenSrc = [
      fs.readFileSync(path.join(ROOT, 'apps/mobile/src/screens/JournalScreen.tsx'), 'utf8'),
      ...(fs.existsSync(journalDir)
        ? fs
            .readdirSync(journalDir)
            .filter((f) => /\.(ts|tsx)$/.test(f))
            .map((f) => fs.readFileSync(path.join(journalDir, f), 'utf8'))
        : []),
    ].join('\n');
    assert.ok(
      journalScreenSrc.includes('new WeakMap<ThemeColors') &&
        journalScreenSrc.includes('<JournalTextBlock') &&
        journalScreenSrc.includes('useKeyboardHeight'),
      'JournalScreen module group must cache styles with WeakMap and use JournalTextBlock + useKeyboardHeight'
    );
    assert.ok(
      !journalScreenSrc.includes('} = useJournalStore();') &&
        !journalScreenSrc.includes('} = useFocusStore();'),
      'JournalScreen module group must use granular Zustand selectors instead of broad destructuring'
    );
    assert.ok(
      journalScreenSrc.includes('useJournalStore.getState().segments'),
      'JournalScreen.tsx daily-rollover effect must read segments via getState() instead of depending on activeJournalSegments'
    );

    const settingsScreenSrc = fs.readFileSync(
      path.join(ROOT, 'apps/mobile/src/screens/SettingsScreen.tsx'),
      'utf8'
    );
    assert.ok(
      settingsScreenSrc.includes('new WeakMap<ThemeColors') &&
        !settingsScreenSrc.includes('} = usePersonalLibraryStore();') &&
        !settingsScreenSrc.includes('} = useOfflineEngineStore();'),
      'SettingsScreen.tsx must use WeakMap style cache and granular store selectors'
    );

    const backupSectionSrc = fs.readFileSync(
      path.join(ROOT, 'apps/mobile/src/components/BackupSettingsSection.tsx'),
      'utf8'
    );
    assert.ok(
      backupSectionSrc.includes('new WeakMap<ThemeColors') &&
        !backupSectionSrc.includes('} = useBackupStore();') &&
        !backupSectionSrc.includes('} = useMarkdownMirrorStore();'),
      'BackupSettingsSection.tsx must use WeakMap style cache and granular store selectors'
    );

    const embDir = path.join(ROOT, 'apps/mobile/src/embedding');
    const resonanceSrc = fs
      .readdirSync(embDir)
      .filter((f) => f.startsWith('resonance') && f.endsWith('.ts'))
      .map((f) => fs.readFileSync(path.join(embDir, f), 'utf8'))
      .join('\n');
    assert.ok(
      resonanceSrc.includes('MAX_DECISION2_IMAGE_BYTES') &&
        resonanceSrc.includes('MAX_DECISION2_AUDIO_BYTES') &&
        resonanceSrc.includes('readBase64WithinLimit'),
      'resonance modules must enforce a byte-size guard before Base64-encoding Decision 2 media'
    );

    const backupSerializerSrc = fs.readFileSync(
      path.join(ROOT, 'apps/mobile/src/backup/backupSerializer.ts'),
      'utf8'
    );
    assert.ok(
      backupSerializerSrc.includes('function yieldToUi') &&
        backupSerializerSrc.includes('await yieldToUi()'),
      'backupSerializer.ts must yield cooperatively to the UI thread in heavy loops'
    );

    // 9. Quiet Binder default for new side journals & existing journal layout conversion
    let genCounter = 0;
    const nextPageId = () => `page_conv_${++genCounter}`;

    const streamToBinderPlan = segModel.planJournalLayoutConversion({
      journalId: 'j_sermons',
      targetMode: 'binder',
      now: 9000,
      generatePageId: nextPageId,
      pages: [],
      sections: [],
      segments: [
        {
          id: 's_main',
          journal_id: 'main',
          page_id: null,
          created_at: 1000,
          updated_at: 1000,
          segment_type: 'text',
          text: 'Main journal untouched',
          position_index: 0,
          parent_date: '2026-12-18',
        },
        {
          id: 's_day1_a',
          journal_id: 'j_sermons',
          page_id: null,
          created_at: 2000,
          updated_at: 2000,
          segment_type: 'text',
          text: 'Romans 8 Sermon Notes\nNo condemnation in Christ.',
          position_index: 0,
          parent_date: '2026-12-18',
        },
        {
          id: 's_day1_b',
          journal_id: 'j_sermons',
          page_id: null,
          created_at: 2500,
          updated_at: 2500,
          segment_type: 'photo',
          text: null,
          position_index: 1,
          parent_date: '2026-12-18',
        },
        {
          id: 's_day2_media',
          journal_id: 'j_sermons',
          page_id: null,
          created_at: 3000,
          updated_at: 3000,
          segment_type: 'voice',
          text: null,
          position_index: 2,
          parent_date: '2026-12-20',
        },
        {
          id: 's_empty_stub',
          journal_id: 'j_sermons',
          page_id: null,
          created_at: 4000,
          updated_at: 4000,
          segment_type: 'text',
          text: '   ',
          position_index: 3,
          parent_date: '2026-12-23',
        },
      ],
    });
    assert.equal(streamToBinderPlan.createdPages.length, 2, 'Groups countable stream days into 2 Loose Pages');
    assert.equal(streamToBinderPlan.createdPages[0].title, 'Romans 8 Sermon Notes');
    assert.equal(streamToBinderPlan.createdPages[0].section_id, null);
    assert.equal(streamToBinderPlan.createdPages[1].title, '2026-12-20', 'Media-only day falls back to YYYY-MM-DD');
    assert.equal(streamToBinderPlan.updatedSegments.length, 3, 'Keeps all 3 countable segments');
    assert.equal(streamToBinderPlan.updatedSegments[0].page_id, streamToBinderPlan.createdPages[0].id);
    assert.equal(streamToBinderPlan.updatedSegments[1].page_id, streamToBinderPlan.createdPages[0].id);
    assert.equal(streamToBinderPlan.updatedSegments[2].page_id, streamToBinderPlan.createdPages[1].id);
    assert.deepEqual(streamToBinderPlan.droppedEmptyStubIds, ['s_empty_stub']);

    const binderToStreamPlan = segModel.planJournalLayoutConversion({
      journalId: 'j_sermons',
      targetMode: 'stream',
      now: 10000,
      generatePageId: nextPageId,
      pages: streamToBinderPlan.createdPages,
      sections: [
        {
          id: 'sec_1',
          journal_id: 'j_sermons',
          name: 'Sunday',
          sort_order: 0,
          created_at: 1000,
          updated_at: 1000,
        },
      ],
      segments: streamToBinderPlan.updatedSegments,
    });
    assert.equal(binderToStreamPlan.createdPages.length, 0);
    assert.equal(binderToStreamPlan.updatedSegments.length, 3);
    assert.ok(
      binderToStreamPlan.updatedSegments.every((s) => s.page_id === null),
      'Flattening binder -> stream clears page_id on all segments'
    );
    assert.equal(binderToStreamPlan.deletedPageIds.length, 2);
    assert.deepEqual(binderToStreamPlan.deletedSectionIds, ['sec_1']);

    assert.throws(
      () =>
        segModel.planJournalLayoutConversion({
          journalId: 'main',
          targetMode: 'binder',
          segments: [],
          pages: [],
          sections: [],
          generatePageId: nextPageId,
        }),
      /Main Journal/,
      'Main Journal must never be converted to binder'
    );

    assert.ok(
      switcherSrc.includes("useState<JournalLayoutMode>('binder')") &&
        switcherSrc.includes('onChangeLayoutMode') &&
        switcherSrc.includes('Use Binder') &&
        switcherSrc.includes('Use Stream'),
      'JournalSwitcherSheet must default new side journals to Quiet Binder and expose layout conversion'
    );
    assert.ok(
      storeSrc.includes("createJournal: async (rawName, layoutMode = 'binder'") &&
        storeSrc.includes('setJournalLayoutMode: async (journalId, targetMode)'),
      'journalStore must default createJournal to binder and implement setJournalLayoutMode'
    );
    assert.ok(
      switcherSrc.includes('useJournalStore((s) => s.setJournalLayoutMode)'),
      'JournalSwitcherSheet must wire setJournalLayoutMode via granular store selector'
    );

    console.log('✓ All Quiet Binder & Responsiveness contract checks passed.');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
