#!/usr/bin/env node
/**
 * Automated CI responsiveness & code-health guardrails (PR 4).
 *
 * Enforces 7 regression locks across `apps/mobile/src`, `packages/`, `.maestro/`,
 * and SQLite schema migrations:
 *   1. Store selector precision (zero unselectorized `use*Store()` calls)
 *   2. Closed-modal lazy-mount lock (`JournalScreen.tsx` & `DiaryMediaCard.tsx`)
 *   3. SQLite schema column, soft-delete, and Migration v13 index integrity
 *   4. Bounded vector caches, `api.setState` slice sync, and cooperative yields
 *   5. Dead legacy v1 UI component removal & `JournalScreen.tsx` size ceiling
 *   6. Lifecycle listener cleanup (`.remove()`) across mobile & shared packages
 *   7. Maestro flow coverage lock (`01`–`05`)
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function read(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function walkFiles(relDir, exts = ['.ts', '.tsx']) {
  const fullDir = path.join(ROOT, relDir);
  if (!fs.existsSync(fullDir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(fullDir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) {
      continue;
    }
    const rel = path.join(relDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(rel, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(rel);
    }
  }
  return results;
}

const sourceFiles = [
  ...walkFiles('apps/mobile/src'),
  ...walkFiles('packages'),
];

// ── 1. Store selector precision ──────────────────────────────────────────────
const unselectorizedHits = [];
for (const file of sourceFiles) {
  const lines = read(file).split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim().startsWith('//') || line.trim().startsWith('*')) continue;
    if (/\buse[A-Z][A-Za-z0-9]*Store\(\)/.test(line)) {
      unselectorizedHits.push(`${file}:${i + 1}: ${line.trim()}`);
    }
  }
}
assert.equal(
  unselectorizedHits.length,
  0,
  `Found unselectorized store hook(s):\n${unselectorizedHits.join('\n')}`
);
console.log('✓ 1. Store selector precision (0 unselectorized use*Store() hooks)');

function readDirCombined(relDir, filterFn = () => true) {
  const absDir = path.join(ROOT, relDir);
  if (!fs.existsSync(absDir)) return '';
  return fs
    .readdirSync(absDir)
    .filter((f) => filterFn(f) && /\.(ts|tsx)$/.test(f))
    .sort()
    .map((f) => fs.readFileSync(path.join(absDir, f), 'utf8'))
    .join('\n');
}

// ── 2. Closed-modal lazy-mount lock ──────────────────────────────────────────
const journalSrc = read('apps/mobile/src/screens/JournalScreen.tsx');
const modalsHostPath = fs.existsSync(path.join(ROOT, 'apps/mobile/src/screens/journal/JournalModalsHost.tsx'))
  ? 'apps/mobile/src/screens/journal/JournalModalsHost.tsx'
  : 'apps/mobile/src/screens/JournalScreen.tsx';
const modalsHostSrc = read(modalsHostPath);
const gatedJournalModals = [
  'PhotoGalleryLightbox',
  'MoveToJournalSheet',
  'JournalSwitcherSheet',
  'ConnectedJournalCalendarModal',
  'JournalTemplatesSheet',
  'TrashRecoverySheet',
  'EntryExportSheet',
  'ScripturePreviewPopover',
  'SegmentActionSheet',
  'MemoriesAndPeopleSheet',
  'JournalEchoesModal',
];
const journalLines = journalSrc.split('\n');
const modalsHostLines = modalsHostSrc.split('\n');
for (const name of gatedJournalModals) {
  const idx = modalsHostLines.findIndex((l) => l.includes(`<${name}`));
  assert.ok(idx >= 0, `${modalsHostPath} must render <${name} conditionally`);
  const context = modalsHostLines.slice(Math.max(0, idx - 3), idx).join('\n');
  assert.ok(
    context.includes('?'),
    `${modalsHostPath} must gate <${name} behind a conditional ternary (line ${idx + 1})`
  );
}
assert.equal(
  /<Modal\b/.test(journalSrc) || /<Modal\b/.test(modalsHostSrc),
  false,
  'JournalScreen / JournalModalsHost must not render unconditional <Modal> trees directly'
);

const cardSrc = read('apps/mobile/src/components/DiaryMediaCard.tsx');
const mainCardIdx = cardSrc.indexOf('export const DiaryMediaCard = memo(');
assert.ok(mainCardIdx > 0, 'DiaryMediaCard must stay memoized');
const mainCardBody = cardSrc.slice(mainCardIdx, cardSrc.indexOf('function createStyles('));
assert.equal(
  /useDiaryMediaStore\([^)]*\.people\b/.test(mainCardBody),
  false,
  'DiaryMediaCard must not subscribe directly to s.people'
);
assert.equal(mainCardBody.includes('useKeyboardHeight'), false, 'DiaryMediaCard must not call useKeyboardHeight');
assert.equal(mainCardBody.includes('useSafeAreaInsets'), false, 'DiaryMediaCard must not call useSafeAreaInsets');
assert.equal(mainCardBody.includes('<Modal'), false, 'DiaryMediaCard must not render unconditional <Modal');
assert.ok(mainCardBody.includes('{lightboxOpen ?'), 'MediaLightboxModal must be gated behind lightboxOpen');
assert.ok(mainCardBody.includes('{personModalOpen ?'), 'PersonTagModal must be gated behind personModalOpen');
const modalHelpers = cardSrc.slice(0, mainCardIdx);
assert.ok(
  (modalHelpers.match(/useReducedMotion\(\)/g) ?? []).length >= 2,
  'Both extracted modals in DiaryMediaCard.tsx must respect useReducedMotion()'
);
console.log('✓ 2. Closed-modal lazy-mount lock (JournalScreen 11 sheets + DiaryMediaCard)');

// ── 3. SQLite schema, soft-delete, and Migration v13 index integrity ─────────
const schemaSql = read('apps/mobile/src/db/schema.ts');
const tableMatch = schemaSql.match(/CREATE TABLE IF NOT EXISTS diary_media \(([\s\S]*?)\);/);
assert.ok(tableMatch, 'diary_media table must exist in schema.ts');
const validCols = new Set();
for (const line of tableMatch[1].split('\n')) {
  const m = line.match(/^\s{8}([a-z_]+)\s+[A-Z]/);
  if (m && m[1] !== 'FOREIGN' && m[1] !== 'PRIMARY') validCols.add(m[1]);
}

const resonanceSrc = readDirCombined('apps/mobile/src/embedding', (f) => f.startsWith('resonance'));
assert.equal(resonanceSrc.includes('thumbnail_uri'), false, 'resonance modules must not reference thumbnail_uri');
assert.equal(resonanceSrc.includes('ai_ocr_text'), false, 'resonance modules must not reference ai_ocr_text');
const dmSelectMatch = resonanceSrc.match(/`SELECT\s+([^;`]+?)\s+FROM diary_media\s+WHERE segment_id = \?/);
assert.ok(dmSelectMatch, 'diary_media SELECT query must exist in resonance modules');
for (const col of dmSelectMatch[1].split(',').map((c) => c.trim()).filter(Boolean)) {
  assert.ok(validCols.has(col), `Invalid diary_media column '${col}' in resonance modules`);
}

const pastEntriesSlice = resonanceSrc.slice(
  resonanceSrc.indexOf('async function findResonantPastEntries'),
  resonanceSrc.indexOf('export async function searchDiarySemantic')
);
assert.ok(pastEntriesSlice.includes('js.deleted_at IS NULL'), 'findResonantPastEntries must filter js.deleted_at IS NULL');

const backupSrc = read('apps/mobile/src/backup/backupSerializer.ts');
const backfillSlice = backupSrc.slice(backupSrc.indexOf('async function backfillRestoredJournalVectors'));
assert.ok(backfillSlice.includes('js.deleted_at IS NULL'), 'backfillRestoredJournalVectors must filter js.deleted_at IS NULL');

const requiredV13Indexes = [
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
];
for (const idxName of requiredV13Indexes) {
  assert.ok(schemaSql.includes(idxName), `Missing Migration v13 index '${idxName}' in schema.ts`);
}
console.log('✓ 3. SQLite schema, soft-delete, and Migration v13 index integrity');

// ── 4. Bounded caches, api.setState slice sync, and cooperative yields ───────
assert.ok(resonanceSrc.includes('MAX_CACHED_VECTOR_SPACES'), 'resonance modules must bound vector caches');
assert.ok(
  resonanceSrc.includes('setBoundedVectorSpaceCache(loadedMatricesBySpace, spaceId, matrices)'),
  'loadedMatricesBySpace must use setBoundedVectorSpaceCache'
);
assert.ok(
  resonanceSrc.includes('setBoundedVectorSpaceCache(loadedHighlightsBySpace, spaceId, mat)'),
  'loadedHighlightsBySpace must use setBoundedVectorSpaceCache'
);
assert.ok(
  resonanceSrc.includes('scriptureBookChapIndexCache'),
  'resolveCanonicalBibleRefs must cache matrix index in WeakMap'
);
assert.equal(
  /if\s*\(!db\)\s*\{\s*loadedMatricesBySpace\.set/.test(resonanceSrc),
  false,
  'loadLibraryVectors must not poison cache when !db'
);
assert.equal(
  /if\s*\(!db\)\s*\{\s*loadedHighlightsBySpace\.set/.test(resonanceSrc),
  false,
  'loadHighlightVectors must not poison cache when !db'
);

const journalStoreSrc = read('apps/mobile/src/journal/journalStore.ts');
assert.ok(journalStoreSrc.includes('api.setState = set;'), 'journalStore.ts must intercept direct setState via api.setState');

assert.ok(backupSrc.includes('scheduleQuietWork('), 'backupSerializer.ts must serialize post-restore work via scheduleQuietWork');
assert.ok(
  /computeFileSha256AndSize\([^)]*\);\s*\n\s*await yieldToUi\(\);/.test(backupSrc),
  'backupSerializer.ts must yield after every computeFileSha256AndSize call'
);

const hlEmbedSrc = read('apps/mobile/src/embedding/highlightEmbeddingService.ts');
assert.ok(hlEmbedSrc.includes('getQuietWindowRemainingMs()'), 'highlightEmbeddingService.ts must respect quiet windows');

const personalLibSrc = read('apps/mobile/src/personal/personalLibraryService.ts');
assert.ok(personalLibSrc.includes('getQuietWindowRemainingMs()'), 'personalLibraryService.ts must respect quiet windows');
console.log('✓ 4. Bounded caches, api.setState slice sync, and cooperative background yields');

// ── 5. Dead-code & monolith ceiling guardrails ───────────────────────────────
const deletedV1Files = [
  'packages/ui/src/HighlightToolbar.tsx',
  'packages/ui/src/HighlightPill.tsx',
  'packages/ui/src/HighlightedVerseText.tsx',
  'packages/ui/src/HighlightContextMenu.tsx',
  'packages/ui/src/FloatingHighlightToolbar.tsx',
  'packages/ui/src/CrossReferenceLinks.tsx',
  'packages/ui/src/CollapsibleCrossRefs.tsx',
  'packages/ui/src/ChapterPicker.tsx',
  'packages/ui/src/SendToJournalButton.tsx',
];
for (const rel of deletedV1Files) {
  assert.equal(fs.existsSync(path.join(ROOT, rel)), false, `Dead legacy file reappeared: ${rel}`);
}
assert.ok(
  journalLines.length < 5000,
  `JournalScreen.tsx exceeded 5000-line ceiling (${journalLines.length} lines)`
);
console.log(`✓ 5. Dead-code lock (9 legacy files absent) & JournalScreen ceiling (${journalLines.length}/5000 lines)`);

// ── 6. Lifecycle listener cleanup lock ───────────────────────────────────────
const listenerPattern = /\b(AppState\.addEventListener|Keyboard\.addListener|BackHandler\.addEventListener|Linking\.addEventListener)\b/;
const uncleanedFiles = [];
for (const file of sourceFiles) {
  const src = read(file);
  if (listenerPattern.test(src) && !src.includes('.remove()')) {
    uncleanedFiles.push(file);
  }
}
assert.equal(
  uncleanedFiles.length,
  0,
  `Found listener registration without .remove() cleanup:\n${uncleanedFiles.join('\n')}`
);
console.log('✓ 6. Lifecycle listener cleanup lock (all registered listeners call .remove())');

// ── 7. Maestro flow coverage lock ────────────────────────────────────────────
const requiredFlows = [
  '.maestro/01-journal-multiline-scroll.yaml',
  '.maestro/02-journal-keyboard-bar.yaml',
  '.maestro/03-journals-and-binder.yaml',
  '.maestro/04-word-and-patterns-smoke.yaml',
  '.maestro/05-sheets-and-tabs-responsiveness.yaml',
];
for (const rel of requiredFlows) {
  assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing Maestro flow: ${rel}`);
  const flow = read(rel);
  assert.ok(flow.includes('appId: app.resonance.journal'), `${rel} must specify appId: app.resonance.journal`);
  assert.ok(
    flow.includes('assertVisible') || flow.includes('extendedWaitUntil'),
    `${rel} must contain at least one assertVisible or extendedWaitUntil check`
  );
}
console.log('✓ 7. Maestro flow coverage lock (5/5 flows verified)');

console.log('\n✅ ALL 7 RESPONSIVENESS & CODE-HEALTH GUARDRAILS PASSED!');
