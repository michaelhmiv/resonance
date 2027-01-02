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
const requiredV14Indexes = [
  'idx_segments_live_type_parent_created',
  'idx_segments_updated',
  'idx_journals_updated',
  'idx_sections_updated',
  'idx_pages_updated',
  'idx_highlights_created',
  'idx_highlights_note_updated',
  'idx_highlights_updated',
  'idx_highlights_effective_updated',
  'idx_annotations_created',
  'idx_bookmarks_created',
  'idx_diary_people_created',
  'idx_diary_media_updated',
  'idx_sync_tombstones_deleted',
  'idx_resonance_events_created',
  'idx_resonance_nodes_active_updated',
  'idx_resonance_edges_state_seen',
  'idx_theme_snapshots_status_created',
  'idx_jsv_model_updated',
  'idx_books_type',
  'idx_personal_books_updated',
  'idx_passage_vectors_book_model_pid',
  'idx_passages_book_chunk',
];
for (const idxName of requiredV14Indexes) {
  assert.ok(schemaSql.includes(idxName), `Missing Migration v14 index '${idxName}' in schema.ts`);
}
assert.ok(
  schemaSql.includes('CREATE TABLE IF NOT EXISTS backup_file_hash_cache'),
  'Missing Migration v14 table backup_file_hash_cache in schema.ts'
);
console.log('✓ 3. SQLite schema, soft-delete, and Migration v13/v14 index + hash cache integrity');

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
const journalBytes = fs.statSync(path.join(ROOT, 'apps/mobile/src/screens/JournalScreen.tsx')).size;
assert.ok(
  journalLines.length < 1200,
  `JournalScreen.tsx exceeded 1200-line ceiling (${journalLines.length} lines)`
);
assert.ok(
  journalBytes < 48 * 1024,
  `JournalScreen.tsx exceeded 48 KB ceiling (${(journalBytes / 1024).toFixed(1)} KB)`
);
const resServicePath = path.join(ROOT, 'apps/mobile/src/embedding/resonanceService.ts');
const resServiceLines = fs.readFileSync(resServicePath, 'utf8').split('\n').length;
const resServiceBytes = fs.statSync(resServicePath).size;
assert.ok(
  resServiceLines < 500,
  `resonanceService.ts exceeded 500-line ceiling (${resServiceLines} lines)`
);
assert.ok(
  resServiceBytes < 22 * 1024,
  `resonanceService.ts exceeded 22 KB ceiling (${(resServiceBytes / 1024).toFixed(1)} KB)`
);
console.log(
  `✓ 5. Dead-code lock (9 legacy files absent) & monolith ceilings ` +
  `(JournalScreen ${journalLines.length}/1200 lines, ${(journalBytes / 1024).toFixed(1)}/48 KB; ` +
  `resonanceService ${resServiceLines}/500 lines, ${(resServiceBytes / 1024).toFixed(1)}/22 KB)`
);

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

// ── 8. Cold-start boot graph & eager modal-import lock ───────────────────────
const { createRequire } = await import('node:module');
const ts = createRequire(import.meta.url)(path.join(ROOT, 'node_modules/typescript'));

const RESOLVE_EXTS = [
  '.native.tsx', '.native.ts', '.tsx', '.ts', '.native.js', '.js', '.mjs', '.cjs',
  '/index.native.tsx', '/index.native.ts', '/index.tsx', '/index.ts', '/index.js',
];

function resolveWorkspaceSpec(spec, fromFile) {
  const wsMatch = spec.match(/^@resonance\/(core|theme|ui|screens)(?:\/(.*))?$/);
  if (wsMatch) {
    const pkgDir = path.join(ROOT, 'packages', wsMatch[1]);
    const sub = wsMatch[2] || '';
    let pkgJson = null;
    try { pkgJson = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')); } catch {}
    if (!sub) {
      const abs = path.join(pkgDir, pkgJson?.main || 'src/index.ts');
      if (fs.existsSync(abs)) return abs;
    } else if (pkgJson?.exports) {
      const pick = (e) => (!e ? null : typeof e === 'string' ? e : e['react-native'] || e.import || e.default || e.require || null);
      const exact = pick(pkgJson.exports[`./${sub}`]);
      if (exact && fs.existsSync(path.join(pkgDir, exact))) return path.join(pkgDir, exact);
      const wild = pick(pkgJson.exports['./*']);
      if (wild) {
        const cand = path.join(pkgDir, wild.replace('*', sub));
        if (fs.existsSync(cand)) return cand;
      }
    }
    const base = path.join(pkgDir, 'src', sub);
    for (const ext of RESOLVE_EXTS) {
      const cand = base + ext;
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
    }
    return null;
  }
  if (!spec.startsWith('.') && !spec.startsWith('/')) return null;
  const base = path.resolve(path.dirname(fromFile), spec);
  if (fs.existsSync(base) && fs.statSync(base).isFile()) return base;
  for (const ext of RESOLVE_EXTS) {
    const cand = base + ext;
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
  }
  return null;
}

function extractStaticValueImports(absFile) {
  const src = fs.readFileSync(absFile, 'utf8');
  const sf = ts.createSourceFile(
    absFile, src, ts.ScriptTarget.Latest, true,
    absFile.endsWith('.tsx') || absFile.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const specs = [];
  sf.forEachChild((node) => {
    if (ts.isImportDeclaration(node)) {
      if (node.importClause?.isTypeOnly) return;
      if (node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)) {
        const hasValue = Boolean(node.importClause.name) || node.importClause.namedBindings.elements.some((e) => !e.isTypeOnly);
        if (!hasValue) return;
      }
      if (ts.isStringLiteral(node.moduleSpecifier)) specs.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node)) {
      if (node.isTypeOnly) return;
      if (node.exportClause && ts.isNamedExports(node.exportClause) && node.exportClause.elements.every((e) => e.isTypeOnly)) return;
      if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) specs.push(node.moduleSpecifier.text);
    } else if (ts.isVariableStatement(node)) {
      for (const decl of node.declarationList.declarations) {
        if (
          decl.initializer &&
          ts.isCallExpression(decl.initializer) &&
          ts.isIdentifier(decl.initializer.expression) &&
          decl.initializer.expression.text === 'require' &&
          decl.initializer.arguments.length === 1 &&
          ts.isStringLiteral(decl.initializer.arguments[0])
        ) {
          specs.push(decl.initializer.arguments[0].text);
        }
      }
    }
  });
  return specs;
}

const bootEntry = path.join(ROOT, 'apps/mobile/index.js');
const bootVisited = new Set();
const bootAdj = new Map();
const bootQueue = [bootEntry];
while (bootQueue.length > 0) {
  const cur = bootQueue.shift();
  if (bootVisited.has(cur)) continue;
  bootVisited.add(cur);
  const deps = [];
  for (const sp of extractStaticValueImports(cur)) {
    const target = resolveWorkspaceSpec(sp, cur);
    if (target) {
      deps.push(target);
      if (!bootVisited.has(target)) bootQueue.push(target);
    }
  }
  bootAdj.set(cur, deps);
}
let bootBytes = 0;
const bootRelFiles = [];
for (const f of bootVisited) {
  bootBytes += fs.statSync(f).size;
  bootRelFiles.push(path.relative(ROOT, f));
}
const bootKb = bootBytes / 1024;
assert.ok(bootVisited.size <= 85, `Cold-start boot graph exceeded 85 files (${bootVisited.size})`);
assert.ok(bootKb <= 1100, `Cold-start boot graph exceeded 1100 KB (${bootKb.toFixed(1)} KB)`);

const forbiddenBootModules = [
  'SettingsScreen.tsx',
  'PersonalLibraryImportModal.tsx',
  'OpenRouterSettingsSection.tsx',
  'BackupSettingsSection.tsx',
  'backupSerializer.ts',
  'personalLibraryService.ts',
  'offlinePatternsStore.ts',
];
const leakedBootModules = bootRelFiles.filter((rel) =>
  forbiddenBootModules.some((name) => rel.endsWith(`/${name}`) || rel === name)
);
assert.equal(
  leakedBootModules.length,
  0,
  `Forbidden deferred module(s) reachable from apps/mobile/index.js:\n${leakedBootModules.join('\n')}`
);

const journalEagerImports = extractStaticValueImports(
  path.join(ROOT, 'apps/mobile/src/screens/JournalScreen.tsx')
);
const forbiddenJournalEager = [
  'PersonalLibraryImportModal',
  'OpenRouterSettingsSection',
  'BackupSettingsSection',
  'SettingsScreen',
  'JournalEchoesModal',
  'ConnectedJournalCalendarModal',
  'PhotoGalleryLightbox',
  'MemoriesAndPeopleSheet',
  'EntryExportSheet',
  'TrashRecoverySheet',
  'JournalTemplatesSheet',
  'MoveToJournalSheet',
  'JournalSwitcherSheet',
  'ScripturePreviewPopover',
  'SegmentActionSheet',
];
const eagerHits = journalEagerImports.filter((sp) =>
  forbiddenJournalEager.some((name) => sp.includes(name))
);
assert.equal(
  eagerHits.length,
  0,
  `JournalScreen.tsx must not eagerly import heavy deferred modals:\n${eagerHits.join('\n')}`
);
console.log(`✓ 8. Cold-start boot graph (${bootVisited.size}/85 files, ${bootKb.toFixed(1)}/1100 KB, 0 forbidden eager imports)`);

// ── 9. Tarjan SCC 0-cycle check (embedding/, screens/journal/, boot graph) ───
function findCycles(absFiles, adjMap) {
  let idx = 0;
  const stack = [];
  const onStack = new Set();
  const indices = new Map();
  const lowlink = new Map();
  const found = [];
  function strongConnect(v) {
    indices.set(v, idx);
    lowlink.set(v, idx);
    idx++;
    stack.push(v);
    onStack.add(v);
    for (const w of adjMap.get(v) || []) {
      if (!adjMap.has(w)) continue;
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
      }
    }
    if (lowlink.get(v) === indices.get(v)) {
      const scc = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        scc.push(w);
      } while (w !== v);
      if (scc.length > 1) found.push(scc.map((f) => path.relative(ROOT, f)));
    }
  }
  for (const f of absFiles) {
    if (!indices.has(f)) strongConnect(f);
  }
  return found;
}

const sccTargetFiles = [
  ...new Set([
    ...walkFiles('apps/mobile/src/embedding').map((r) => path.join(ROOT, r)),
    ...walkFiles('apps/mobile/src/screens/journal').map((r) => path.join(ROOT, r)),
    ...bootVisited,
  ]),
];
const sccAdj = new Map();
for (const f of sccTargetFiles) {
  if (bootAdj.has(f)) {
    sccAdj.set(f, bootAdj.get(f));
  } else {
    sccAdj.set(
      f,
      extractStaticValueImports(f)
        .map((sp) => resolveWorkspaceSpec(sp, f))
        .filter(Boolean)
    );
  }
}
const cycles = findCycles(sccTargetFiles, sccAdj);
assert.equal(cycles.length, 0, `Static import cycles detected:\n${JSON.stringify(cycles, null, 2)}`);
console.log(`✓ 9. Tarjan SCC zero-cycle lock (${sccTargetFiles.length} files across embedding/, screens/journal/ & boot graph)`);

console.log('\n✅ ALL 9 RESPONSIVENESS & CODE-HEALTH GUARDRAILS PASSED!');
