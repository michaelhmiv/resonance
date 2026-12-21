#!/usr/bin/env node
/**
 * Resonance User-Owned Cloud Backup & Sync Contract Verification (Q22a)
 *
 * Exercises the exact TypeScript implementation in `packages/core/src/backup-*.ts`
 * plus repo-level Android/privacy contracts:
 *   1. Portable settings allowlist (Q4 — strips cross_references, SAF URIs, secrets)
 *   2. Journal ID-merge, duplicate date_divider/verse_day collapse, contiguous
 *      position_index 0..n-1, same-ID conflict preservation (Q6), and tombstone
 *      semantics for manual restore vs two-way sync + 90-day pruning (Q7)
 *   3. Word-tab durable facts & case-insensitive diary_people ID remapping (Q1, Q2)
 *   4. Personal book file_hash deduplication & OCR passage preservation (Q3)
 *   5. Forward-compatibility hard reject on formatVersion > SUPPORTED (Q19)
 *   6. E2EE envelope encryption (XChaCha20-Poly1305 + PBKDF2-SHA256): passphrase
 *      unlock, Recovery Key unlock, wrong-passphrase rejection, tamper rejection (Q8, Q9)
 *   7. `.resbackup` ZIP archive round-trip (`createZipArchive` -> `openZipArchive`)
 *   8. Locked config/policy checks (Q12=2 snapshots, Q14=app.resonance.journal,
 *      Q18=48h badge threshold, Q20=allowBackup false, Q21=privacy-policy.html)
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resonance-backup-sync-'));
try {
  fs.symlinkSync(path.resolve('node_modules'), path.join(tmpDir, 'node_modules'));
  execFileSync(
    'npx',
    [
      'tsc',
      'packages/core/src/backup-types.ts',
      'packages/core/src/backup-merge.ts',
      'packages/core/src/backup-crypto.ts',
      'packages/core/src/document-parsers.ts',
      'packages/core/src/epub-pdf-enhancements.ts',
      'packages/core/src/types.ts',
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

  const types = await import(path.join(tmpDir, 'backup-types.js'));
  const merge = await import(path.join(tmpDir, 'backup-merge.js'));
  const cryptoMod = await import(path.join(tmpDir, 'backup-crypto.js'));
  const parsers = await import(path.join(tmpDir, 'document-parsers.js'));

  const NOW = 1_796_600_000_000;

  // ── 1. Portable settings allowlist (Q4) ────────────────────────────────────
  const filtered = merge.filterPortableSettings({
    reading_font_size: 'large',
    reading_translation: 'KJV',
    auto_embed_personal_files: 'true',
    cross_references: '[{"from_ref":"Gen 1:1"}]',
    personal_library_folder_uri: 'content://com.android.externalstorage/tree/primary',
    personal_batch_queue_v1: '[]',
    openrouter_reembed_pending_job_v1: '{}',
    or_wallet_meta_json: '{"walletId":"secret"}',
    resonance_openrouter_api_key_v1: 'sk-or-secret',
    backup_device_id: 'dev_123',
  });
  assert.deepEqual(filtered, {
    reading_font_size: 'large',
    reading_translation: 'KJV',
    auto_embed_personal_files: 'true',
  });

  // ── 2. Journal merge: disjoint days, duplicate dividers, conflicts, tombstones
  const localSegs = [
    {
      id: 'div_a_1',
      created_at: NOW - 86_400_000,
      updated_at: NOW - 86_400_000,
      segment_type: 'date_divider',
      text: null,
      position_index: 0,
      parent_date: '2026-12-05',
    },
    {
      id: 'seg_shared',
      created_at: NOW - 86_000_000,
      updated_at: NOW - 10_000,
      segment_type: 'text',
      text: 'Edited on Phone A after evening prayer.',
      position_index: 1,
      parent_date: '2026-12-05',
    },
    {
      id: 'seg_local_only',
      created_at: NOW - 5_000,
      updated_at: NOW - 5_000,
      segment_type: 'text',
      text: 'Morning reflection on Phone A.',
      position_index: 2,
      parent_date: '2026-12-06',
    },
  ];
  const remoteSegs = [
    {
      id: 'div_b_1',
      created_at: NOW - 86_400_000 + 50,
      updated_at: NOW - 86_400_000 + 50,
      segment_type: 'date_divider',
      text: null,
      position_index: 0,
      parent_date: '2026-12-05',
    },
    {
      id: 'seg_shared',
      created_at: NOW - 86_000_000,
      updated_at: NOW - 2_000,
      segment_type: 'text',
      text: 'Edited on Tablet B with a different thought.',
      position_index: 1,
      parent_date: '2026-12-05',
    },
    {
      id: 'seg_deleted_on_a',
      created_at: NOW - 50_000,
      updated_at: NOW - 50_000,
      segment_type: 'text',
      text: 'An entry deleted on Phone A.',
      position_index: 2,
      parent_date: '2026-12-05',
    },
  ];

  // Manual restore: union-merge (honorTombstones: false) + conflict preservation (Q6, Q7)
  const manualRes = merge.mergeJournalSegments(localSegs, remoteSegs, {
    tombstones: [
      { entity_type: 'journal_segment', entity_id: 'seg_deleted_on_a', deleted_at: NOW - 1_000 },
    ],
    honorTombstones: false,
    lastSyncedAt: NOW - 20_000,
  });

  // Duplicate date_divider collapsed to 1 for 2026-12-05
  const dividers = manualRes.segments.filter((s) => s.segment_type === 'date_divider');
  assert.equal(dividers.length, 1, 'duplicate date_divider should collapse to 1');

  // Same-ID conflict preserved: newer text kept in seg_shared + older preserved adjacent
  assert.equal(manualRes.conflicts.length, 1, 'should record 1 conflict');
  const sharedWinner = manualRes.segments.find((s) => s.id === 'seg_shared');
  const conflictCopy = manualRes.segments.find(
    (s) => s.id === manualRes.conflicts[0].conflictCopyId
  );
  assert.equal(sharedWinner?.text, 'Edited on Tablet B with a different thought.');
  assert.equal(conflictCopy?.text, 'Edited on Phone A after evening prayer.');

  // Deleted entry restored under manual union-merge
  assert.ok(
    manualRes.segments.some((s) => s.id === 'seg_deleted_on_a'),
    'manual restore should be non-destructive union-merge'
  );

  // Contiguous position_index 0..n-1
  manualRes.segments.forEach((s, idx) => {
    assert.equal(s.position_index, idx, `position_index must be contiguous (${idx})`);
  });

  // Two-way sync (honorTombstones: true) respects tombstone and prunes > 90 days
  const syncRes = merge.mergeJournalSegments(localSegs, remoteSegs, {
    tombstones: [
      { entity_type: 'journal_segment', entity_id: 'seg_deleted_on_a', deleted_at: NOW - 1_000 },
    ],
    honorTombstones: true,
    lastSyncedAt: NOW - 20_000,
  });
  assert.ok(
    !syncRes.segments.some((s) => s.id === 'seg_deleted_on_a'),
    'two-way sync should honor tombstone'
  );
  const pruned = merge.pruneExpiredTombstones(
    [
      { entity_type: 'journal_segment', entity_id: 'old', deleted_at: NOW - types.TOMBSTONE_TTL_MS - 1 },
      { entity_type: 'journal_segment', entity_id: 'recent', deleted_at: NOW - 1000 },
    ],
    NOW
  );
  assert.deepEqual(pruned.map((t) => t.entity_id), ['recent']);

  // ── 3. Full state merge: Word durable facts + diary people remapping + OCR books
  const emptyState = (deviceId) => ({
    formatVersion: 1,
    schemaVersion: 7,
    exportedAt: NOW,
    deviceId,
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
  });

  const localState = {
    ...emptyState('dev_a'),
    journalSegments: localSegs,
    highlights: [
      {
        id: 'hl_1',
        verse_ref: 'Psalm 23:1',
        color: 'gold',
        created_at: NOW - 5000,
        start_offset: null,
        end_offset: null,
        selected_text: 'The LORD is my shepherd',
        note_text: null,
        note_updated_at: null,
        updated_at: NOW - 5000,
        book_id: 'psalms',
        chapter_id: '23',
        quote_prefix: null,
        quote_suffix: null,
        tags_json: '[]',
        style: 'fill',
      },
    ],
    diaryPeople: [{ id: 'p_local', name: 'Sarah', relationship: null, created_at: NOW - 1000 }],
    personalBooks: [
      {
        book_id: 'pb_local',
        title: 'Confessions',
        author: 'Augustine',
        era: 'Patristic',
        package_id: 'personal:default',
        source_format: 'pdf',
        source_filename: 'confessions.pdf',
        file_size_bytes: 120000,
        file_hash: 'hash_confessions_1',
        collection: 'Personal Library',
        tags_json: '[]',
        notes: '',
        include_in_resonance: 1,
        ocr_required: 1,
        warnings_json: '[]',
        imported_at: NOW - 10000,
        updated_at: NOW - 10000,
      },
    ],
    portableSettings: { reading_font_size: 'medium', cross_references: 'SHOULD_STRIP' },
  };

  const remoteState = {
    ...emptyState('dev_b'),
    journalSegments: remoteSegs,
    diaryPeople: [{ id: 'p_remote', name: 'sarah', relationship: 'Sister', created_at: NOW - 900 }],
    journalSegmentPeople: [{ segment_id: 'seg_shared', person_id: 'p_remote' }],
    personalBooks: [
      {
        book_id: 'pb_remote_dup',
        title: 'Confessions',
        author: 'Augustine',
        era: 'Patristic',
        package_id: 'personal:default',
        source_format: 'pdf',
        source_filename: 'confessions.pdf',
        file_size_bytes: 120000,
        file_hash: 'hash_confessions_1', // same file_hash -> deduplicated
        collection: 'Personal Library',
        tags_json: '[]',
        notes: '',
        include_in_resonance: 1,
        ocr_required: 1,
        warnings_json: '[]',
        imported_at: NOW - 9000,
        updated_at: NOW - 8000,
        ocr_passages: [{ chapter: 1, chunk_id: 0, division: 'Book I', text: 'Thou hast made us for thyself.' }],
      },
    ],
    portableSettings: { reading_font_size: 'large', theme: 'light' },
  };

  const fullMerged = merge.mergeDurableState(
    localState,
    remoteState,
    { applySettings: true, honorTombstones: false, lastSyncedAt: NOW - 20_000 },
    NOW
  );

  // Case-insensitive diary_people dedup & person_id remapping
  assert.equal(fullMerged.merged.diaryPeople.length, 1);
  assert.equal(fullMerged.merged.diaryPeople[0].id, 'p_local');
  assert.equal(fullMerged.merged.diaryPeople[0].relationship, 'Sister');
  assert.equal(fullMerged.merged.journalSegmentPeople[0].person_id, 'p_local');

  // Personal book dedup by file_hash + OCR passages preserved
  assert.equal(fullMerged.merged.personalBooks.length, 1);
  assert.equal(fullMerged.merged.personalBooks[0].book_id, 'pb_local');
  assert.equal(fullMerged.merged.personalBooks[0].ocr_passages?.length, 1);

  // Portable settings applied cleanly with cross_references stripped
  assert.equal(fullMerged.merged.portableSettings.reading_font_size, 'large');
  assert.equal(fullMerged.merged.portableSettings.cross_references, undefined);

  // ── 4. Multiple journals v1->v2->v3 import, round-trip & offline-delete conflict
  assert.equal(types.BACKUP_FORMAT_VERSION, 4, 'BACKUP_FORMAT_VERSION must be 4');
  assert.equal(types.SUPPORTED_BACKUP_FORMAT_VERSION, 4, 'SUPPORTED_BACKUP_FORMAT_VERSION must be 4');

  // 4a. Legacy v1 backup (no `journals`, no `journal_id`) imports cleanly into v2
  const v1Remote = {
    ...emptyState('dev_v1'),
    formatVersion: 1,
    schemaVersion: 7,
    journalSegments: [
      {
        id: 'seg_v1_legacy',
        created_at: NOW - 100_000,
        updated_at: NOW - 100_000,
        segment_type: 'text',
        text: 'Written on v1 app before multiple journals existed.',
        position_index: 0,
        parent_date: '2026-12-01',
      },
    ],
  };
  const v2LocalEmpty = {
    ...emptyState('dev_v2'),
    formatVersion: 2,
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
    ],
  };
  const v1ToV2 = merge.mergeDurableState(
    v2LocalEmpty,
    v1Remote,
    { applySettings: false, honorTombstones: false },
    NOW
  );
  assert.equal(v1ToV2.merged.journals?.length, 1);
  assert.equal(v1ToV2.merged.journals?.[0].id, 'main');
  assert.equal(v1ToV2.merged.journalSegments[0].journal_id, 'main');

  // 4b. v2 round-trip with multiple active + archived journals & per-journal position_index
  const v2Local = {
    ...emptyState('dev_a'),
    formatVersion: 2,
    schemaVersion: 8,
    journals: [
      { id: 'main', name: 'Main Journal', is_main: 1, archived_at: null, sort_order: 0, created_at: 0, updated_at: 0 },
      { id: 'jrn_sermons', name: 'Sermons', is_main: 0, archived_at: null, sort_order: 1, created_at: NOW - 90_000, updated_at: NOW - 90_000 },
      { id: 'jrn_archive', name: 'Lent 2026', is_main: 0, archived_at: NOW - 10_000, sort_order: 2, created_at: NOW - 80_000, updated_at: NOW - 10_000 },
    ],
    journalSegments: [
      { id: 'm_div', journal_id: 'main', created_at: NOW - 60_000, updated_at: NOW - 60_000, segment_type: 'date_divider', text: null, position_index: 0, parent_date: '2026-12-05' },
      { id: 'm_1', journal_id: 'main', created_at: NOW - 59_000, updated_at: NOW - 59_000, segment_type: 'text', text: 'Main entry', position_index: 1, parent_date: '2026-12-05' },
      { id: 's_div', journal_id: 'jrn_sermons', created_at: NOW - 58_000, updated_at: NOW - 58_000, segment_type: 'date_divider', text: null, position_index: 0, parent_date: '2026-12-05' },
      { id: 's_1', journal_id: 'jrn_sermons', created_at: NOW - 57_000, updated_at: NOW - 57_000, segment_type: 'text', text: 'Sermon notes', position_index: 1, parent_date: '2026-12-05' },
    ],
    // Device A deleted jrn_deleted and recorded a tombstone
    tombstones: [
      { entity_type: 'journal', entity_id: 'jrn_deleted', deleted_at: NOW - 5_000 },
    ],
  };

  const v2Remote = {
    ...emptyState('dev_b'),
    formatVersion: 2,
    schemaVersion: 8,
    journals: [
      { id: 'main', name: 'Main Journal', is_main: 1, archived_at: null, sort_order: 0, created_at: 0, updated_at: 0 },
      { id: 'jrn_sermons', name: 'Sunday Sermons', is_main: 0, archived_at: null, sort_order: 1, created_at: NOW - 90_000, updated_at: NOW - 3_000 },
      // Device B still has jrn_deleted offline and wrote a new entry inside it
      { id: 'jrn_deleted', name: 'Temporary Notes', is_main: 0, archived_at: null, sort_order: 3, created_at: NOW - 70_000, updated_at: NOW - 70_000 },
    ],
    journalSegments: [
      { id: 's_2', journal_id: 'jrn_sermons', created_at: NOW - 40_000, updated_at: NOW - 40_000, segment_type: 'text', text: 'Second sermon note', position_index: 0, parent_date: '2026-12-06' },
      { id: 'orphan_offline', journal_id: 'jrn_deleted', created_at: NOW - 2_000, updated_at: NOW - 2_000, segment_type: 'text', text: 'Offline entry in deleted journal must survive in Main.', position_index: 0, parent_date: '2026-12-06' },
    ],
    tombstones: [],
  };

  const v2Synced = merge.mergeDurableState(
    v2Local,
    v2Remote,
    { applySettings: false, honorTombstones: true, lastSyncedAt: NOW - 50_000 },
    NOW
  );

  // jrn_deleted stays deleted; jrn_sermons LWW rename wins; jrn_archive preserved
  const syncedJournalIds = v2Synced.merged.journals?.map((j) => j.id) ?? [];
  assert.ok(syncedJournalIds.includes('main'));
  assert.ok(syncedJournalIds.includes('jrn_sermons'));
  assert.ok(syncedJournalIds.includes('jrn_archive'));
  assert.ok(!syncedJournalIds.includes('jrn_deleted'), 'journal tombstone must win in two-way sync');
  assert.equal(
    v2Synced.merged.journals?.find((j) => j.id === 'jrn_sermons')?.name,
    'Sunday Sermons',
    'LWW journal rename must win'
  );
  assert.equal(
    v2Synced.merged.journals?.find((j) => j.id === 'jrn_archive')?.archived_at,
    NOW - 10_000,
    'archived_at must round-trip'
  );

  // Offline entry in tombstoned journal reassigned to 'main' (Req 14)
  const rescued = v2Synced.merged.journalSegments.find((s) => s.id === 'orphan_offline');
  assert.ok(rescued, 'offline entry from deleted journal must never be lost');
  assert.equal(rescued.journal_id, 'main', 'orphaned entry must be reassigned to main');

  // Both main and jrn_sermons keep their own date_divider for 2026-12-05
  assert.equal(
    v2Synced.merged.journalSegments.filter((s) => s.segment_type === 'date_divider').length,
    2,
    'date_divider deduplication must be scoped per (journal_id, parent_date)'
  );

  // Per-journal contiguous position_index 0..n-1
  for (const jid of ['main', 'jrn_sermons']) {
    const jSegs = v2Synced.merged.journalSegments.filter((s) => s.journal_id === jid);
    jSegs.forEach((s, idx) => {
      assert.equal(s.position_index, idx, `per-journal position_index contiguous for ${jid} (${idx})`);
    });
  }

  // ── 5. Forward-compatibility version gate (Q19) ────────────────────────────
  assert.throws(
    () => merge.assertSupportedBackupFormat(5),
    /newer than this version of Resonance supports/
  );
  assert.throws(
    () => merge.assertSupportedBackupFormat(types.SUPPORTED_BACKUP_FORMAT_VERSION + 1),
    /newer than this version of Resonance supports/
  );

  // ── 5. E2EE crypto envelope + Recovery Key + tamper detection (Q8, Q9) ─────
  const envelope = cryptoMod.createEncryptionEnvelope('my-prayer-passphrase', {
    iterations: 2_000, // fast iterations for contract test
  });
  assert.match(envelope.recoveryKey, /^RESB-[A-Z2-9]{4}(-[A-Z2-9]{4}){5}$/);

  const unlockedByPass = cryptoMod.unlockEncryptionEnvelope(
    envelope.header,
    'my-prayer-passphrase'
  );
  assert.deepEqual(unlockedByPass, envelope.dataKey);

  const unlockedByRecovery = cryptoMod.unlockEncryptionEnvelope(
    envelope.header,
    envelope.recoveryKey.toLowerCase().replace(/-/g, ' ')
  );
  assert.deepEqual(unlockedByRecovery, envelope.dataKey);

  assert.throws(
    () => cryptoMod.unlockEncryptionEnvelope(envelope.header, 'wrong-passphrase'),
    (err) => err?.code === 'WRONG_PASSPHRASE'
  );

  const sampleJson = new TextEncoder().encode(JSON.stringify(fullMerged.merged));
  const encrypted = cryptoMod.encryptBackupBytes(sampleJson, envelope.dataKey, 'state.json');
  const decrypted = cryptoMod.decryptBackupBytes(encrypted, unlockedByRecovery, 'state.json');
  assert.equal(cryptoMod.sha256Hex(decrypted), cryptoMod.sha256Hex(sampleJson));

  // Tamper with 1 byte -> must reject
  const tampered = new Uint8Array(encrypted);
  tampered[tampered.length - 1] ^= 0xff;
  assert.throws(
    () => cryptoMod.decryptBackupBytes(tampered, envelope.dataKey, 'state.json'),
    (err) => err?.code === 'CORRUPTED_DATA'
  );

  // ── 6. `.resbackup` ZIP archive round-trip ─────────────────────────────────
  const zipBytes = cryptoMod.createZipArchive([
    { name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify({ formatVersion: 2 })) },
    { name: 'state.json.enc', data: encrypted },
  ]);
  const openedZip = parsers.openZipArchive(zipBytes);
  assert.equal(JSON.parse(openedZip.readText('manifest.json')).formatVersion, 2);
  const extractedState = openedZip.readEntry('state.json.enc');
  assert.deepEqual(extractedState, encrypted);

  // ── 7. Repo-level locked decisions & policy checks (Q12, Q14, Q18, Q20, Q21)
  assert.equal(types.MAX_PRE_RESTORE_SNAPSHOTS, 2, 'Q12: retain 2 pre-restore snapshots');
  assert.equal(
    types.BACKUP_ERROR_BADGE_THRESHOLD_MS,
    48 * 60 * 60 * 1000,
    'Q18: 48-hour persistent error badge threshold'
  );

  const appJson = JSON.parse(fs.readFileSync('apps/mobile/app.json', 'utf8'));
  assert.equal(appJson.expo.android.package, 'app.resonance.journal', 'Q14: canonical Android package');
  assert.ok(
    appJson.expo.plugins.includes('./plugins/withNoOsAutoBackup'),
    'Q20: withNoOsAutoBackup registered in app.json'
  );

  const keepAlivePlugin = fs.readFileSync('apps/mobile/plugins/withBackgroundKeepAlive.js', 'utf8');
  assert.ok(
    !keepAlivePlugin.includes("'com.resonance.app'"),
    'Q14: withBackgroundKeepAlive must not default to com.resonance.app'
  );

  const privacyHtml = fs.readFileSync('docs/privacy-policy.html', 'utf8');
  assert.ok(privacyHtml.includes('drive.appdata'), 'Q21: privacy policy documents drive.appdata');
  assert.ok(
    privacyHtml.includes('Resonance servers never receive'),
    'Q21: privacy policy states zero Resonance server storage'
  );

  console.log('✓ All Resonance Backup & Sync contract checks passed (Q1–Q22a).');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
