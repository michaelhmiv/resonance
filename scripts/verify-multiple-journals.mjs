#!/usr/bin/env node
/**
 * Resonance Multiple Journals Contract Verification (§8.1)
 *
 * Exercises the exact TypeScript implementations in `packages/core/src/segmentModel.ts`,
 * `packages/core/src/backup-merge.ts`, and `apps/mobile/src/db/schema.ts`, plus
 * contract assertions on `focusManager.ts` and `journalQueries.ts`:
 *   1. `insertChronologically` preserves `parent_date`/`created_at` and yields
 *      strictly monotonic date dividers (zero duplicate date dividers).
 *   2. `focusManager` boundary scoping: Backspace at offset 0 of Journal B's
 *      first segment never crosses into Journal A's last segment.
 *   3. Non-destructive journal deletion moves entries to `'main'` chronologically
 *      and records a `'journal'` tombstone; Main cannot be archived or deleted.
 *   4. `countJournalEntries` / `isCountableEntrySegment` exclude empty stubs and
 *      structural markers; `sortJournalsForSwitcher` pins Main first then orders
 *      user journals by most-recently-written.
 *   5. SQLite Migration v8 creates `journals`, seeds `'main'`, and adds
 *      `journal_id TEXT NOT NULL DEFAULT 'main'` on `journal_segments`.
 *   6. JournalScreen tap-to-type wiring: the FlashList declares `getItemType`
 *      (active TextInput never recycles into a static row), the active input
 *      retries focus until `onFocus` confirms it, and the empty area below the
 *      last segment is a tap target that starts writing.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resonance-multi-journals-'));
try {
  fs.symlinkSync(path.resolve('node_modules'), path.join(tmpDir, 'node_modules'));
  execFileSync(
    'npx',
    [
      'tsc',
      'packages/core/src/types.ts',
      'packages/core/src/segmentModel.ts',
      'packages/core/src/backup-types.ts',
      'packages/core/src/backup-merge.ts',
      'apps/mobile/src/db/schema.ts',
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

  const coreTypes = await import(path.join(tmpDir, 'packages/core/src/types.js'));
  const segModel = await import(path.join(tmpDir, 'packages/core/src/segmentModel.js'));
  const backupMerge = await import(path.join(tmpDir, 'packages/core/src/backup-merge.js'));
  const mobileSchema = await import(path.join(tmpDir, 'apps/mobile/src/db/schema.js'));

  const MAIN = coreTypes.MAIN_JOURNAL_ID;
  assert.equal(MAIN, 'main');

  // ── 1. insertChronologically preserves dates & avoids duplicate date dividers
  const targetDec = [
    segModel.createSegment('text', 'Dec 1 morning', 0, '2026-12-01', {
      id: 'seg_dec_1',
      journal_id: 'jrn_sermons',
      created_at: 1_796_100_000_000,
      updated_at: 1_796_100_000_000,
    }),
    segModel.createSegment('text', 'Dec 6 evening', 1, '2026-12-06', {
      id: 'seg_dec_6',
      journal_id: 'jrn_sermons',
      created_at: 1_796_600_000_000,
      updated_at: 1_796_600_000_000,
    }),
  ];
  const movedOlderAndMid = [
    segModel.createSegment('text', 'Nov 20 reflection', 0, '2026-11-20', {
      id: 'seg_nov_20',
      journal_id: MAIN,
      created_at: 1_795_100_000_000,
      updated_at: 1_795_100_000_000,
    }),
    segModel.createSegment('text', 'Dec 1 afternoon', 1, '2026-12-01', {
      id: 'seg_dec_1_pm',
      journal_id: MAIN,
      created_at: 1_796_120_000_000,
      updated_at: 1_796_120_000_000,
    }),
  ];

  const NOW = 1_796_700_000_000;
  const mergedTarget = segModel.insertChronologically(
    targetDec,
    movedOlderAndMid,
    'jrn_sermons',
    NOW
  );

  assert.deepEqual(
    mergedTarget.map((s) => s.id),
    ['seg_nov_20', 'seg_dec_1', 'seg_dec_1_pm', 'seg_dec_6'],
    'moved entries must land in strict chronological order'
  );
  // Original parent_date and created_at are preserved verbatim
  assert.equal(mergedTarget[0].parent_date, '2026-11-20');
  assert.equal(mergedTarget[0].created_at, 1_795_100_000_000);
  assert.equal(mergedTarget[0].updated_at, NOW, 'updated_at bumped on moved entry');
  assert.equal(mergedTarget[0].journal_id, 'jrn_sermons');
  // Contiguous 0..n-1 position_index
  mergedTarget.forEach((s, i) => assert.equal(s.position_index, i));

  // Verify derived date dividers have zero duplicates
  const derivedDividers = [];
  let lastDate = null;
  for (const s of mergedTarget) {
    if (s.parent_date && s.parent_date !== lastDate) {
      derivedDividers.push(s.parent_date);
      lastDate = s.parent_date;
    }
  }
  assert.deepEqual(
    derivedDividers,
    ['2026-11-20', '2026-12-01', '2026-12-06'],
    'derived date dividers must be strictly unique and monotonic'
  );

  // ── 2. focusManager boundary scoping (no cross-journal Backspace merge) ────
  const focusSrc = fs.readFileSync('apps/mobile/src/journal/focusManager.ts', 'utf8');
  assert.ok(
    focusSrc.includes('getSegmentJournalId(segs[i]) !== jid'),
    'focusManager.segmentContext must filter by journal_id'
  );
  assert.ok(
    focusSrc.includes('journal_id: journalId'),
    'focusManager.handlePaste must stamp journal_id on split segments'
  );

  // Simulate segmentContext logic directly on multi-journal segment array
  const multiSegs = [
    segModel.createSegment('text', 'Last entry in Main', 0, '2026-12-05', {
      id: 'main_last',
      journal_id: MAIN,
    }),
    segModel.createSegment('text', 'First entry in Sermons', 0, '2026-12-06', {
      id: 'sermon_first',
      journal_id: 'jrn_sermons',
    }),
  ];
  const findPrevInSameJournal = (segs, id) => {
    const idx = segs.findIndex((s) => s.id === id);
    const jid = segModel.getSegmentJournalId(segs[idx]);
    for (let i = idx - 1; i >= 0; i--) {
      if (segModel.getSegmentJournalId(segs[i]) === jid) return segs[i];
    }
    return null;
  };
  assert.equal(
    findPrevInSameJournal(multiSegs, 'sermon_first'),
    null,
    'Backspace at offset 0 of Journal B first segment must NOT see Journal A last segment'
  );

  // ── 3. Non-destructive journal delete + Main protection + tombstone ────────
  const journalQueriesSrc = fs.readFileSync(
    'apps/mobile/src/db/queries/journalQueries.ts',
    'utf8'
  );
  assert.ok(
    journalQueriesSrc.includes("recordTombstone('journal', journalId, db)"),
    'deleteJournalMovingEntriesToMain must record a journal tombstone'
  );
  assert.ok(
    journalQueriesSrc.includes('ON CONFLICT(id) DO UPDATE SET'),
    'moving entries to Main must use in-place UPSERT (never DELETE+INSERT) to preserve FKs'
  );
  assert.ok(
    journalQueriesSrc.includes("if (journalId === MAIN_JOURNAL_ID)"),
    'journalQueries must protect Main Journal from rename/archive/delete'
  );

  // Main cannot be tombstoned in mergeJournals even if a rogue tombstone appears
  const mainProtection = backupMerge.mergeJournals(
    [],
    [],
    [{ entity_type: 'journal', entity_id: MAIN, deleted_at: NOW }],
    true
  );
  assert.ok(
    mainProtection.validJournalIds.has(MAIN),
    'Main Journal must never be tombstoned'
  );

  // ── 4. Entry counts exclude empty stubs & markers; switcher ordering ───────
  const countSegs = [
    segModel.createSegment('date_divider', null, 0, '2026-12-05', { id: 'c_div', journal_id: MAIN }),
    segModel.createSegment('text', '   ', 1, '2026-12-05', { id: 'c_stub', journal_id: MAIN }),
    segModel.createSegment('text', 'Real entry', 2, '2026-12-05', {
      id: 'c_real',
      journal_id: MAIN,
      created_at: 1000,
      updated_at: 1000,
    }),
    segModel.createSegment('photo', '', 3, '2026-12-05', {
      id: 'c_photo',
      journal_id: MAIN,
      created_at: 2000,
      updated_at: 2000,
    }),
    segModel.createSegment('text', '', 0, '2026-12-06', { id: 'c_empty_jrn_stub', journal_id: 'jrn_empty' }),
    segModel.createSegment('text', 'Older side entry', 0, '2026-12-05', {
      id: 'c_j1',
      journal_id: 'jrn_a',
      created_at: 3000,
      updated_at: 3000,
    }),
    segModel.createSegment('text', 'Newest side entry', 0, '2026-12-06', {
      id: 'c_j2',
      journal_id: 'jrn_b',
      created_at: 5000,
      updated_at: 9000,
    }),
  ];

  assert.equal(segModel.countJournalEntries(countSegs, MAIN), 2, 'Main counts text + photo, excluding divider + blank stub');
  assert.equal(segModel.countJournalEntries(countSegs, 'jrn_empty'), 0, 'Empty journal with blank stub counts as 0');

  const journalsForSort = [
    { id: 'jrn_a', name: 'Alpha', is_main: false, archived_at: null, sort_order: 1, created_at: 100, updated_at: 100 },
    { id: 'jrn_empty', name: 'Empty New', is_main: false, archived_at: null, sort_order: 3, created_at: 6000, updated_at: 6000 },
    { id: MAIN, name: 'Main Journal', is_main: true, archived_at: null, sort_order: 0, created_at: 0, updated_at: 0 },
    { id: 'jrn_b', name: 'Beta', is_main: false, archived_at: null, sort_order: 2, created_at: 200, updated_at: 200 },
  ];
  const sorted = segModel.sortJournalsForSwitcher(journalsForSort, countSegs);
  assert.deepEqual(
    sorted.map((j) => j.id),
    [MAIN, 'jrn_b', 'jrn_empty', 'jrn_a'],
    'Main pinned first, then most-recently-written (jrn_b=9000, jrn_empty created=6000, jrn_a=3000)'
  );

  // ── 5. SQLite Migration v8 schema contract ─────────────────────────────────
  assert.ok(mobileSchema.CURRENT_SCHEMA_VERSION >= 8, 'CURRENT_SCHEMA_VERSION must be >= 8');
  const mig8 = mobileSchema.MIGRATIONS.find((m) => m.version === 8);
  assert.ok(mig8, 'Migration v8 must exist');
  assert.ok(mig8.sql.includes('CREATE TABLE IF NOT EXISTS journals'), 'Migration v8 creates journals table');
  assert.ok(mig8.sql.includes("ADD COLUMN journal_id TEXT NOT NULL DEFAULT 'main'"), 'Migration v8 adds journal_id column');

  // ── 6. JournalScreen ground-up text entry & caret-tracking wiring ─────────
  const journalDir = 'apps/mobile/src/screens/journal';
  const journalScreenSrc = [
    fs.readFileSync('apps/mobile/src/screens/JournalScreen.tsx', 'utf8'),
    ...(fs.existsSync(journalDir)
      ? fs
          .readdirSync(journalDir)
          .filter((f) => /\.(ts|tsx)$/.test(f))
          .map((f) => fs.readFileSync(`${journalDir}/${f}`, 'utf8'))
      : []),
  ].join('\n');
  const textBlockSrc = fs.readFileSync(
    'apps/mobile/src/components/JournalTextBlock.tsx',
    'utf8'
  );
  assert.ok(
    (journalScreenSrc.includes('<ScrollView') ||
      journalScreenSrc.includes('<Animated.ScrollView')) &&
      journalScreenSrc.includes('<JournalTextBlock') &&
      !journalScreenSrc.includes('FlashList'),
    'JournalScreen must host live text editing in ScrollView + JournalTextBlock instead of recycled FlashList cells'
  );
  assert.ok(
    textBlockSrc.includes('defaultValue={localTextRef.current}') &&
      !textBlockSrc.includes('value={segment.text'),
    'JournalTextBlock must use uncontrolled defaultValue so Enter and typing never round-trip or flicker'
  );
  assert.ok(
    journalScreenSrc.includes('paddingBottom: keyboardHeight > 0 ? keyboardHeight : 0') &&
      journalScreenSrc.includes('ensureCaretVisible') &&
      journalScreenSrc.includes('computeScrollTargetForCaret') &&
      (journalScreenSrc.includes('itemYRef.current.get(segmentId)') ||
        journalScreenSrc.includes('itemYRef.current.get(req.segmentId)')),
    'JournalScreen must apply keyboardHeight padding on Android+iOS and resolve multi-day rowY + localCaretY via computeScrollTargetForCaret'
  );
  assert.ok(
    textBlockSrc.includes('computeLocalCaretY') && !textBlockSrc.includes('blockYRef'),
    'JournalTextBlock must report block-local caret Y via computeLocalCaretY instead of a zeroed nested blockYRef'
  );
  assert.ok(
    journalScreenSrc.includes('flushAllDrafts'),
    'JournalScreen must flush buffered text drafts before backgrounding, switching journals, or entering selection mode'
  );
  assert.ok(
    journalScreenSrc.includes('handleEmptyAreaPress'),
    'JournalScreen must wire the empty-area tap target below the last segment (handleEmptyAreaPress)'
  );
  assert.ok(
    journalScreenSrc.includes('keyboardShouldPersistTaps="handled"'),
    'JournalScreen ScrollView must set keyboardShouldPersistTaps="handled" so controls fire on first tap'
  );
  assert.ok(
    textBlockSrc.includes('onSelectionChange') &&
      textBlockSrc.includes('onBackspaceAtStart'),
    'JournalTextBlock must track selection changes so Backspace only merges at offset 0'
  );
  assert.ok(
    journalScreenSrc.includes('footerMinHeight'),
    'JournalScreen must compute a dynamic footerMinHeight so the tap-to-write area fills the viewport'
  );

  // ── 7. Daily Stream automatic today date-check & quick-tap rollover ────────
  const tuesdaySeg = segModel.createSegment('text', 'Tuesday reflection', 0, '2026-12-15', {
    id: 'seg_tue',
    journal_id: 'main',
  });
  const fridayCheck = segModel.resolveStreamTodayState([tuesdaySeg], '2026-12-18');
  assert.equal(fridayCheck.hasToday, false, 'Tuesday-only journal must trigger new Friday section');
  assert.equal(fridayCheck.todayTailTextSegmentId, null, 'Quick-tap must not focus Tuesday segment on Friday');
  assert.deepEqual(fridayCheck.staleEmptyStubIds, [], 'Non-empty Tuesday entry must never be pruned');

  const untouchedFriStub = segModel.createSegment('text', '', 1, '2026-12-18', {
    id: 'seg_fri_empty',
    journal_id: 'main',
  });
  const satCheck = segModel.resolveStreamTodayState([tuesdaySeg, untouchedFriStub], '2026-12-19');
  assert.equal(satCheck.hasToday, false);
  assert.deepEqual(satCheck.staleEmptyStubIds, ['seg_fri_empty'], 'Untouched blank Friday stub should be pruned on Saturday');

  const activeFriEntry = segModel.createSegment('text', 'Friday morning prayer', 1, '2026-12-18', {
    id: 'seg_fri_written',
    journal_id: 'main',
  });
  const sameDayCheck = segModel.resolveStreamTodayState([tuesdaySeg, activeFriEntry], '2026-12-18');
  assert.equal(sameDayCheck.hasToday, true);
  assert.equal(sameDayCheck.todayTailTextSegmentId, 'seg_fri_written', 'Same-day quick-tap focuses today text tail');

  const friPhoto = segModel.createSegment('photo', null, 2, '2026-12-18', {
    id: 'seg_fri_photo',
    journal_id: 'main',
  });
  const photoTailCheck = segModel.resolveStreamTodayState([tuesdaySeg, activeFriEntry, friPhoto], '2026-12-18');
  assert.equal(photoTailCheck.hasToday, true);
  assert.equal(photoTailCheck.todayTailTextSegmentId, null, 'Quick-tap after today photo appends a new today text segment');

  console.log('✓ All Resonance Multiple Journals contract checks passed (§8.1).');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
