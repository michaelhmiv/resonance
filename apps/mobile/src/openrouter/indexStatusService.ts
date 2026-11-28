/**
 * Unified Index & Engine Status Service — single source of truth answering:
 *   1. What engine & model is actively running right now for Books, Journal,
 *      Reranking, and Life Diary (On-Device vs OpenRouter vs Hybrid)?
 *   2. Which vector space is active (Shared Voyage-4 512d vs Custom OpenRouter)?
 *   3. Exactly what is ALREADY embedded in the active space (combining
 *      pre-embedded `.rvec` packs on disk + SQLite vectors) vs what still needs
 *      embedding, and whether each item was embedded Locally or via OpenRouter.
 */

import * as FileSystem from 'expo-file-system/legacy';
import {
  DEFAULT_LOCAL_EMBEDDING_MODEL,
  EMBEDDING_DIM,
  RVEC_HEADER_BYTES,
  VOYAGE4_SHARED_SPACE_MODELS,
  base64ToBytes,
  isVoyage4SharedSpace,
  modelSupportsMultimodalEmbeddings,
} from '@resonance/core';
import { getDatabase } from '../db/database';
import {
  getPackLocalPaths,
  getWorkLocalPaths,
  useOfflineEngineStore,
} from '../packages/offlineEngineManager';
import {
  getActiveEmbeddingModelId,
  isOpenRouterEnabledForFeature,
  useOpenRouterStore,
} from './openrouterStore';

export type EngineBadgeKind = 'cloud' | 'local' | 'hybrid' | 'preembedded' | 'off';

export interface ActivePipelineSummary {
  overallMode: 'cloud' | 'hybrid' | 'local';
  overallLabel: string;
  booksEngine: EngineBadgeKind;
  booksModel: string;
  journalEngine: EngineBadgeKind;
  journalModel: string;
  rerankerEngine: EngineBadgeKind;
  rerankerModel: string;
  diaryEngine: EngineBadgeKind;
  diaryDetail: string;
  activeSearchModel: string;
  isVoyage4Space: boolean;
  localEmbedderInstalled: boolean;
  localRerankerInstalled: boolean;
}

export type ScopeCoverageStatus = 'ready' | 'partial' | 'missing' | 'empty';

export interface ScopeIndexCoverage {
  scope: 'bible' | 'church' | 'personal' | 'journal' | 'highlights';
  label: string;
  status: ScopeCoverageStatus;
  embeddedCount: number;
  totalCount: number;
  /** Short human count, e.g. "31,102 verses", "12 books", "4 / 5 books" */
  countLabel: string;
  /** Where the active embeddings came from */
  sourceBadge: string;
  sourceKind: EngineBadgeKind;
  /** Optional guidance when missing or partial */
  detail: string;
  /** True when user can re-embed this scope in the active OpenRouter model */
  needsReembed: boolean;
}

export interface IndexCoverageReport {
  pipeline: ActivePipelineSummary;
  scopes: ScopeIndexCoverage[];
  totalMissingInActiveSpace: number;
  /** True when on a custom non-Voyage-4 model and Bible/Church/Personal have 0 indexed rows */
  customSpaceNeedsInitialReembed: boolean;
  biblePreembeddedReady: boolean;
  checkedAt: number;
}

/** Compact model display name (strips org prefix for tight badges). */
export function formatShortModelName(modelId: string): string {
  if (modelId === DEFAULT_LOCAL_EMBEDDING_MODEL) return 'Voyage-4-Nano (Local)';
  const parts = modelId.split('/');
  return parts.length > 1 ? parts[1] : modelId;
}

/** Synchronous snapshot of what engines/models are currently active across Resonance. */
export function getActivePipelineSummary(): ActivePipelineSummary {
  const or = useOpenRouterStore.getState();
  const offline = useOfflineEngineStore.getState();
  const localEmbedderInstalled =
    offline.phase === 'ready' || offline.groups.embedder.ready;
  const localRerankerInstalled =
    offline.rerankerPhase === 'ready' || offline.groups.reranker.ready;

  const booksCloud = isOpenRouterEnabledForFeature('embeddings', 'books');
  const journalCloud = isOpenRouterEnabledForFeature('embeddings', 'journal');
  const rerankCloud = isOpenRouterEnabledForFeature('reranking', 'journal');
  const diaryCloud =
    or.hasKey &&
    or.routingMode === 'cloud_with_fallback' &&
    !or.creditsExhausted &&
    (or.features.voice || or.features.photosAndVideos);

  const booksModel = getActiveEmbeddingModelId('books');
  const journalModel = getActiveEmbeddingModelId('journal');
  const activeSearchModel = getActiveEmbeddingModelId('search');
  const isVoyage4Space = isVoyage4SharedSpace(activeSearchModel);

  let overallMode: 'cloud' | 'hybrid' | 'local' = 'local';
  let overallLabel = '100% On-Device';
  if (or.hasKey && or.routingMode === 'cloud_with_fallback' && !or.creditsExhausted) {
    overallMode = 'cloud';
    overallLabel = 'OpenRouter Cloud';
  } else if (or.hasKey && or.routingMode === 'hybrid_books_only' && !or.creditsExhausted) {
    overallMode = 'hybrid';
    overallLabel = 'Hybrid (Cloud Books · Local Journal)';
  }

  let rerankerEngine: EngineBadgeKind = 'off';
  let rerankerModel = 'Dense search only';
  if (rerankCloud) {
    rerankerEngine = 'cloud';
    rerankerModel = or.rerankerModel;
  } else if (localRerankerInstalled) {
    rerankerEngine = 'local';
    rerankerModel = 'qwen3-reranker-0.6b';
  }

  const diaryParts: string[] = [];
  if (diaryCloud) {
    if (or.features.voice) diaryParts.push(formatShortModelName(or.transcriptionModel));
    if (or.features.photosAndVideos) diaryParts.push(formatShortModelName(or.visionModel));
  }

  return {
    overallMode,
    overallLabel,
    booksEngine: booksCloud ? 'cloud' : localEmbedderInstalled ? 'local' : 'off',
    booksModel: booksCloud
      ? booksModel
      : localEmbedderInstalled
        ? DEFAULT_LOCAL_EMBEDDING_MODEL
        : 'Not downloaded',
    journalEngine: journalCloud ? 'cloud' : localEmbedderInstalled ? 'local' : 'off',
    journalModel: journalCloud
      ? journalModel
      : localEmbedderInstalled
        ? DEFAULT_LOCAL_EMBEDDING_MODEL
        : 'Not downloaded',
    rerankerEngine,
    rerankerModel,
    diaryEngine: diaryCloud ? 'cloud' : 'off',
    diaryDetail: diaryCloud
      ? diaryParts.join(' + ')
      : or.hasKey && or.routingMode === 'hybrid_books_only'
        ? 'Paused in Hybrid mode'
        : 'Off (Local-only)',
    activeSearchModel,
    isVoyage4Space,
    localEmbedderInstalled,
    localRerankerInstalled,
  };
}

function describeLocalCloudBreakdown(
  localCount: number,
  cloudCount: number,
  fallbackCloudModel: string
): { badge: string; kind: EngineBadgeKind } {
  if (cloudCount > 0 && localCount > 0) {
    return { badge: 'Local + OpenRouter (compatible)', kind: 'hybrid' };
  }
  if (cloudCount > 0) {
    return { badge: `OpenRouter · ${formatShortModelName(fallbackCloudModel)}`, kind: 'cloud' };
  }
  if (localCount > 0) {
    return { badge: 'On-Device · Voyage-4-Nano', kind: 'local' };
  }
  return { badge: 'Not indexed', kind: 'off' };
}

/**
 * Computes real-time coverage across all 5 corpora (Bible, Church Library,
 * Personal Library, Journal/Diary, Highlights) for the CURRENTLY ACTIVE vector space.
 */
export async function getIndexCoverageReport(): Promise<IndexCoverageReport> {
  const pipeline = getActivePipelineSummary();
  const db = getDatabase();
  const offline = useOfflineEngineStore.getState();

  const compatModels = pipeline.isVoyage4Space
    ? [...VOYAGE4_SHARED_SPACE_MODELS]
    : [pipeline.activeSearchModel];
  const placeholders = compatModels.map(() => '?').join(',');

  // Check pre-embedded `.rvec` files on disk (only valid in Voyage-4 512d space)
  let bibleRvecReady = false;
  for (const pack of offline.corpusManifest.packs ?? []) {
    if (pack.kind !== 'bible') continue;
    try {
      const info = await FileSystem.getInfoAsync(getPackLocalPaths(pack.id).vectorsPath);
      if (info.exists && ((info as { size?: number }).size ?? 0) > 0) {
        bibleRvecReady = true;
        break;
      }
    } catch {
      // ignore
    }
  }

  let churchRvecWorkCount = 0;
  for (const work of offline.corpusManifest.works ?? []) {
    try {
      const info = await FileSystem.getInfoAsync(getWorkLocalPaths(work.slug).vectorsPath);
      if (info.exists && ((info as { size?: number }).size ?? 0) > 0) {
        churchRvecWorkCount++;
      }
    } catch {
      // ignore
    }
  }

  const scopes: ScopeIndexCoverage[] = [];

  if (!db) {
    return {
      pipeline,
      scopes,
      totalMissingInActiveSpace: 0,
      customSpaceNeedsInitialReembed: false,
      biblePreembeddedReady: bibleRvecReady,
      checkedAt: Date.now(),
    };
  }

  // Self-heal any pre-fix truncated >512d OpenRouter vectors so Index Coverage
  // accurately prompts a clean re-embed rather than counting half-zeroed rows.
  if (!pipeline.isVoyage4Space) {
    try {
      const { purgeTruncatedVectors } = await import('./reembedService');
      await purgeTruncatedVectors(pipeline.activeSearchModel);
    } catch {
      // non-fatal
    }
  }

  // ── 1. Scripture (WEB Bible) ──────────────────────────────────────────────
  const bibleRow = await db
    .getFirstAsync<{ total: number; sql_done: number; cloud_done: number; local_done: number }>(
      `SELECT
         COUNT(DISTINCT p.id) AS total,
         COUNT(DISTINCT CASE WHEN pv.passage_id IS NOT NULL THEN p.id END) AS sql_done,
         COUNT(DISTINCT CASE WHEN pv.model_id IS NOT NULL AND pv.model_id != ? THEN p.id END) AS cloud_done,
         COUNT(DISTINCT CASE WHEN pv.model_id = ? THEN p.id END) AS local_done
       FROM passages p
       LEFT JOIN passage_vectors pv
         ON pv.passage_id = p.id AND pv.model_id IN (${placeholders})
       WHERE p.translation = 'WEB';`,
      [DEFAULT_LOCAL_EMBEDDING_MODEL, DEFAULT_LOCAL_EMBEDDING_MODEL, ...compatModels]
    )
    .catch(() => null);

  const bibleTotal = bibleRow?.total ?? 0;
  const bibleSqlDone = bibleRow?.sql_done ?? 0;
  if (pipeline.isVoyage4Space && bibleRvecReady && bibleTotal > 0) {
    scopes.push({
      scope: 'bible',
      label: 'Scripture (WEB Bible)',
      status: 'ready',
      embeddedCount: bibleTotal,
      totalCount: bibleTotal,
      countLabel: `${bibleTotal.toLocaleString()} verses ready`,
      sourceBadge: 'Pre-embedded pack · Voyage-4',
      sourceKind: 'preembedded',
      detail: 'Already pre-embedded in Voyage-4 512d — zero API cost, works offline & with OpenRouter Voyage-4.',
      needsReembed: false,
    });
  } else if (bibleTotal > 0) {
    const done = bibleSqlDone;
    const status: ScopeCoverageStatus =
      done >= bibleTotal ? 'ready' : done > 0 ? 'partial' : 'missing';
    const breakdown = describeLocalCloudBreakdown(
      bibleRow?.local_done ?? 0,
      bibleRow?.cloud_done ?? 0,
      pipeline.activeSearchModel
    );
    scopes.push({
      scope: 'bible',
      label: 'Scripture (WEB Bible)',
      status,
      embeddedCount: done,
      totalCount: bibleTotal,
      countLabel: `${done.toLocaleString()} / ${bibleTotal.toLocaleString()} verses`,
      sourceBadge: done > 0 ? breakdown.badge : 'Not indexed for active model',
      sourceKind: done > 0 ? breakdown.kind : 'off',
      detail: pipeline.isVoyage4Space
        ? 'Download the ~4 MB pre-embedded Bible pack in Offline Engine (free, no API calls).'
        : `Local Voyage-4-Nano automatically serves offline & fallback search — tap Re-embed below to upgrade Scripture into ${formatShortModelName(pipeline.activeSearchModel)}.`,
      needsReembed: !pipeline.isVoyage4Space && done < bibleTotal,
    });
  }

  // ── 2. Downloaded Church Library ──────────────────────────────────────────
  const churchRow = await db
    .getFirstAsync<{
      total: number;
      book_cnt: number;
      sql_done: number;
      cloud_done: number;
      local_done: number;
    }>(
      `SELECT
         COUNT(DISTINCT p.id) AS total,
         COUNT(DISTINCT p.book_id) AS book_cnt,
         COUNT(DISTINCT CASE WHEN pv.passage_id IS NOT NULL THEN p.id END) AS sql_done,
         COUNT(DISTINCT CASE WHEN pv.model_id IS NOT NULL AND pv.model_id != ? THEN p.id END) AS cloud_done,
         COUNT(DISTINCT CASE WHEN pv.model_id = ? THEN p.id END) AS local_done
       FROM passages p
       LEFT JOIN personal_books pb ON pb.book_id = p.book_id
       LEFT JOIN passage_vectors pv
         ON pv.passage_id = p.id AND pv.model_id IN (${placeholders})
       WHERE p.translation IS NULL AND pb.book_id IS NULL;`,
      [DEFAULT_LOCAL_EMBEDDING_MODEL, DEFAULT_LOCAL_EMBEDDING_MODEL, ...compatModels]
    )
    .catch(() => null);

  const churchTotal = churchRow?.total ?? 0;
  const churchBooks = churchRow?.book_cnt ?? 0;
  if (churchTotal === 0 && churchRvecWorkCount === 0) {
    scopes.push({
      scope: 'church',
      label: 'Church Library',
      status: 'empty',
      embeddedCount: 0,
      totalCount: 0,
      countLabel: 'No books downloaded yet',
      sourceBadge: 'Optional catalog',
      sourceKind: 'off',
      detail: 'Browse & download classics in Word → Library (they ship pre-embedded in Voyage-4 512d).',
      needsReembed: false,
    });
  } else if (pipeline.isVoyage4Space && churchRvecWorkCount > 0) {
    scopes.push({
      scope: 'church',
      label: 'Church Library',
      status: 'ready',
      embeddedCount: churchTotal || churchRvecWorkCount,
      totalCount: churchTotal || churchRvecWorkCount,
      countLabel: `${churchRvecWorkCount} ${churchRvecWorkCount === 1 ? 'book' : 'books'} ready`,
      sourceBadge: 'Pre-embedded packs · Voyage-4',
      sourceKind: 'preembedded',
      detail: 'Downloaded books include pre-embedded Voyage-4 vectors — zero API cost.',
      needsReembed: false,
    });
  } else {
    const done = churchRow?.sql_done ?? 0;
    const status: ScopeCoverageStatus =
      done >= churchTotal ? 'ready' : done > 0 ? 'partial' : 'missing';
    const breakdown = describeLocalCloudBreakdown(
      churchRow?.local_done ?? 0,
      churchRow?.cloud_done ?? 0,
      pipeline.activeSearchModel
    );
    scopes.push({
      scope: 'church',
      label: 'Church Library',
      status,
      embeddedCount: done,
      totalCount: churchTotal,
      countLabel: `${done.toLocaleString()} / ${churchTotal.toLocaleString()} passages (${churchBooks} ${churchBooks === 1 ? 'book' : 'books'})`,
      sourceBadge: done > 0 ? breakdown.badge : 'Using local Voyage-4 fallback',
      sourceKind: done > 0 ? breakdown.kind : 'local',
      detail: `Local Voyage-4-Nano automatically serves offline & fallback search — tap Re-embed to upgrade Church books into ${formatShortModelName(pipeline.activeSearchModel)}.`,
      needsReembed: !pipeline.isVoyage4Space && done < churchTotal,
    });
  }

  // ── 3. Personal Library ───────────────────────────────────────────────────
  const persRow = await db
    .getFirstAsync<{
      total: number;
      book_cnt: number;
      sql_done: number;
      cloud_done: number;
      local_done: number;
    }>(
      `SELECT
         COUNT(DISTINCT p.id) AS total,
         COUNT(DISTINCT pb.book_id) AS book_cnt,
         COUNT(DISTINCT CASE WHEN pv.passage_id IS NOT NULL THEN p.id END) AS sql_done,
         COUNT(DISTINCT CASE WHEN pv.model_id IS NOT NULL AND pv.model_id != ? THEN p.id END) AS cloud_done,
         COUNT(DISTINCT CASE WHEN pv.model_id = ? THEN p.id END) AS local_done
       FROM passages p
       JOIN personal_books pb ON pb.book_id = p.book_id
       LEFT JOIN passage_vectors pv
         ON pv.passage_id = p.id AND pv.model_id IN (${placeholders})
       WHERE pb.ocr_required = 0;`,
      [DEFAULT_LOCAL_EMBEDDING_MODEL, DEFAULT_LOCAL_EMBEDDING_MODEL, ...compatModels]
    )
    .catch(() => null);

  const persTotal = persRow?.total ?? 0;
  const persBooks = persRow?.book_cnt ?? 0;
  const persDone = persRow?.sql_done ?? 0;
  if (persTotal === 0) {
    scopes.push({
      scope: 'personal',
      label: 'Personal Library',
      status: 'empty',
      embeddedCount: 0,
      totalCount: 0,
      countLabel: 'No books imported yet',
      sourceBadge:
        pipeline.booksEngine === 'cloud'
          ? `Will use OpenRouter (${formatShortModelName(pipeline.booksModel)})`
          : 'Will use On-Device',
      sourceKind: pipeline.booksEngine,
      detail: 'Import EPUB, PDF, DOCX, Markdown, or TXT in Personal Library below.',
      needsReembed: false,
    });
  } else {
    const status: ScopeCoverageStatus =
      persDone >= persTotal ? 'ready' : persDone > 0 ? 'partial' : 'missing';
    const breakdown = describeLocalCloudBreakdown(
      persRow?.local_done ?? 0,
      persRow?.cloud_done ?? 0,
      pipeline.booksModel
    );
    scopes.push({
      scope: 'personal',
      label: 'Personal Library',
      status,
      embeddedCount: persDone,
      totalCount: persTotal,
      countLabel: `${persDone.toLocaleString()} / ${persTotal.toLocaleString()} passages (${persBooks} ${persBooks === 1 ? 'book' : 'books'})`,
      sourceBadge: persDone > 0 ? breakdown.badge : 'Not indexed for active model',
      sourceKind: persDone > 0 ? breakdown.kind : 'off',
      detail:
        status === 'ready'
          ? 'All imported passages are indexed in your active vector space.'
          : pipeline.isVoyage4Space
            ? 'Pending passages embed automatically using your active embedder.'
            : `Re-embed your personal books for ${formatShortModelName(pipeline.activeSearchModel)}.`,
      needsReembed: !pipeline.isVoyage4Space && persDone < persTotal,
    });
  }

  // ── 4. Journal & Life Diary ───────────────────────────────────────────────
  const journalRow = await db
    .getFirstAsync<{
      total: number;
      sql_done: number;
      cloud_done: number;
      local_done: number;
    }>(
      `SELECT
         COUNT(DISTINCT js.id) AS total,
         COUNT(DISTINCT CASE WHEN jsv.segment_id IS NOT NULL THEN js.id END) AS sql_done,
         COUNT(DISTINCT CASE WHEN jsv.model_id IS NOT NULL AND jsv.model_id != ? THEN js.id END) AS cloud_done,
         COUNT(DISTINCT CASE WHEN jsv.model_id = ? THEN js.id END) AS local_done
       FROM journal_segments js
       LEFT JOIN journal_segment_vectors jsv
         ON jsv.segment_id = js.id AND jsv.model_id IN (${placeholders})
       WHERE js.segment_type IN ('text', 'voice', 'photo', 'video')
         AND LENGTH(TRIM(COALESCE(js.text, ''))) >= 12;`,
      [DEFAULT_LOCAL_EMBEDDING_MODEL, DEFAULT_LOCAL_EMBEDDING_MODEL, ...compatModels]
    )
    .catch(() => null);

  const jTotal = journalRow?.total ?? 0;
  const jDone = journalRow?.sql_done ?? 0;
  if (jTotal === 0) {
    scopes.push({
      scope: 'journal',
      label: 'Journal & Diary Memories',
      status: 'empty',
      embeddedCount: 0,
      totalCount: 0,
      countLabel: 'No entries indexed yet',
      sourceBadge:
        pipeline.journalEngine === 'cloud'
          ? `Will use OpenRouter (${formatShortModelName(pipeline.journalModel)})`
          : 'Will use On-Device',
      sourceKind: pipeline.journalEngine,
      detail: 'Entries, voice transcripts, and photo notes embed automatically as you capture them.',
      needsReembed: false,
    });
  } else {
    const status: ScopeCoverageStatus =
      jDone >= jTotal ? 'ready' : jDone > 0 ? 'partial' : 'missing';
    const breakdown = describeLocalCloudBreakdown(
      journalRow?.local_done ?? 0,
      journalRow?.cloud_done ?? 0,
      pipeline.journalModel
    );
    scopes.push({
      scope: 'journal',
      label: 'Journal & Diary Memories',
      status,
      embeddedCount: jDone,
      totalCount: jTotal,
      countLabel: `${jDone.toLocaleString()} / ${jTotal.toLocaleString()} entries`,
      sourceBadge: jDone > 0 ? breakdown.badge : 'Not indexed for active model',
      sourceKind: jDone > 0 ? breakdown.kind : 'off',
      detail:
        status === 'ready'
          ? 'Past entries & diary memories are searchable semantically.'
          : 'Unindexed entries can be embedded via Re-embed Libraries.',
      needsReembed: jDone < jTotal,
    });
  }

  // ── 5. Highlights & Margin Notes ──────────────────────────────────────────
  const hlRow = await db
    .getFirstAsync<{
      total: number;
      sql_done: number;
      cloud_done: number;
      local_done: number;
    }>(
      `SELECT
         COUNT(DISTINCT h.id) AS total,
         COUNT(DISTINCT CASE WHEN hv.highlight_id IS NOT NULL THEN h.id END) AS sql_done,
         COUNT(DISTINCT CASE WHEN hv.model_id IS NOT NULL AND hv.model_id != ? THEN h.id END) AS cloud_done,
         COUNT(DISTINCT CASE WHEN hv.model_id = ? THEN h.id END) AS local_done
       FROM highlights h
       LEFT JOIN highlight_vectors hv
         ON hv.highlight_id = h.id AND hv.kind = 'highlight' AND hv.model_id IN (${placeholders})
       WHERE LENGTH(TRIM(COALESCE(h.selected_text, ''))) >= 4;`,
      [DEFAULT_LOCAL_EMBEDDING_MODEL, DEFAULT_LOCAL_EMBEDDING_MODEL, ...compatModels]
    )
    .catch(() => null);

  const hlTotal = hlRow?.total ?? 0;
  const hlDone = hlRow?.sql_done ?? 0;
  if (hlTotal > 0) {
    const status: ScopeCoverageStatus =
      hlDone >= hlTotal ? 'ready' : hlDone > 0 ? 'partial' : 'missing';
    const breakdown = describeLocalCloudBreakdown(
      hlRow?.local_done ?? 0,
      hlRow?.cloud_done ?? 0,
      pipeline.journalModel
    );
    scopes.push({
      scope: 'highlights',
      label: 'Highlights & Notes',
      status,
      embeddedCount: hlDone,
      totalCount: hlTotal,
      countLabel: `${hlDone.toLocaleString()} / ${hlTotal.toLocaleString()} highlights`,
      sourceBadge: hlDone > 0 ? breakdown.badge : 'Not indexed for active model',
      sourceKind: hlDone > 0 ? breakdown.kind : 'off',
      detail:
        status === 'ready'
          ? 'Your reading highlights & margin notes surface in Echoes.'
          : 'Unindexed highlights can be embedded automatically or via Re-embed.',
      needsReembed: hlDone < hlTotal,
    });
  }

  const totalMissingInActiveSpace = scopes.reduce(
    (sum, s) => sum + Math.max(0, s.totalCount - s.embeddedCount),
    0
  );

  const bibleScope = scopes.find((s) => s.scope === 'bible');
  const churchScope = scopes.find((s) => s.scope === 'church');
  const customSpaceNeedsInitialReembed =
    !pipeline.isVoyage4Space &&
    (bibleScope?.embeddedCount ?? 0) === 0 &&
    (churchScope?.embeddedCount ?? 0) === 0 &&
    ((bibleScope?.totalCount ?? 0) > 0 || (churchScope?.totalCount ?? 0) > 0);

  return {
    pipeline,
    scopes,
    totalMissingInActiveSpace,
    customSpaceNeedsInitialReembed,
    biblePreembeddedReady: bibleRvecReady,
    checkedAt: Date.now(),
  };
}

// ── Device Chunk & Storage Health Audit ─────────────────────────────────────

export type HealthCheckStatus = 'ok' | 'warn' | 'error';

export interface DeviceHealthCheckItem {
  id: string;
  label: string;
  status: HealthCheckStatus;
  detail: string;
}

export interface DeviceHealthAuditReport {
  overallStatus: 'healthy' | 'needs_embedding' | 'needs_repair';
  headline: string;
  checkedAt: number;
  totalVerifiedChunks: number;
  totalMissingEmbeddings: number;
  rvecPacksChecked: number;
  rvecIssues: number;
  truncatedVectors: number;
  orphanedVectors: number;
  emptyChunks: number;
  erroredPersonalBooks: number;
  storageBytes: {
    rvecBytes: number;
    sqliteVectorBytes: number;
    totalBytes: number;
  };
  checks: DeviceHealthCheckItem[];
}

function formatCompactBytes(bytes: number): string {
  if (bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Validate a single `.vectors.rvec` binary file without loading the entire
 * matrix into JS heap: reads only the 16-byte RVEC header and verifies exact
 * expected byte size against the actual file length on disk.
 */
async function inspectRvecFileHealth(
  path: string,
  expectedMinCount?: number
): Promise<{ ok: boolean; bytes: number; count: number; dim: number; reason?: string }> {
  try {
    const info = await FileSystem.getInfoAsync(path);
    if (!info.exists) {
      return { ok: false, bytes: 0, count: 0, dim: 0, reason: 'file missing' };
    }
    const bytes = (info as { size?: number }).size ?? 0;
    if (bytes < RVEC_HEADER_BYTES) {
      return { ok: false, bytes, count: 0, dim: 0, reason: 'truncated header' };
    }
    // Read just the first 16 bytes (24 base64 chars) to validate header magic/dim/count
    const headB64 = await FileSystem.readAsStringAsync(path, {
      encoding: FileSystem.EncodingType.Base64,
      position: 0,
      length: RVEC_HEADER_BYTES,
    });
    const head = base64ToBytes(headB64);
    if (
      head.byteLength < RVEC_HEADER_BYTES ||
      head[0] !== 0x52 ||
      head[1] !== 0x56 ||
      head[2] !== 0x45 ||
      head[3] !== 0x43
    ) {
      return { ok: false, bytes, count: 0, dim: 0, reason: 'bad RVEC magic' };
    }
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    const version = view.getUint8(4);
    const dim = view.getUint16(6, true);
    const count = view.getUint32(8, true);
    const expectedBytes = RVEC_HEADER_BYTES + count * 4 + count * dim;

    if (version !== 1 || dim !== EMBEDDING_DIM || count === 0) {
      return { ok: false, bytes, count, dim, reason: `unexpected header (v${version}, ${dim}d, ${count} rows)` };
    }
    if (bytes < expectedBytes) {
      return {
        ok: false,
        bytes,
        count,
        dim,
        reason: `incomplete file (${formatCompactBytes(bytes)} / ${formatCompactBytes(expectedBytes)})`,
      };
    }
    if (expectedMinCount && expectedMinCount > 0 && count < Math.floor(expectedMinCount * 0.9)) {
      return {
        ok: false,
        bytes,
        count,
        dim,
        reason: `passage count mismatch (${count} vectors vs ${expectedMinCount} SQLite passages)`,
      };
    }
    return { ok: true, bytes, count, dim };
  } catch (err) {
    return {
      ok: false,
      bytes: 0,
      count: 0,
      dim: 0,
      reason: err instanceof Error ? err.message : 'unreadable file',
    };
  }
}

/**
 * Full on-device chunk, vector & storage health audit covering BOTH Offline
 * (`.rvec` packs + SQLite) and Cloud (OpenRouter custom spaces):
 *   1. Coverage across all 5 scopes (Bible, Church, Personal, Journal, Highlights)
 *   2. Binary `.vectors.rvec` header, dimension, byte-size & SQLite passage parity
 *   3. SQLite vector blob integrity (detects truncated >512d blobs)
 *   4. Orphaned vector rows (wasted storage from deleted entries/books)
 *   5. Empty/malformed passage chunks & errored Personal Library books
 */
export async function runDeviceHealthAudit(
  existingCoverage?: IndexCoverageReport | null
): Promise<DeviceHealthAuditReport> {
  const coverage = existingCoverage ?? (await getIndexCoverageReport());
  const db = getDatabase();
  const offline = useOfflineEngineStore.getState();

  let rvecPacksChecked = 0;
  let rvecIssues = 0;
  let rvecBytes = 0;
  const rvecIssueLabels: string[] = [];

  // 1. Audit installed `.vectors.rvec` files on disk
  for (const pack of offline.corpusManifest.packs ?? []) {
    if (pack.kind !== 'bible') continue;
    const { vectorsPath } = getPackLocalPaths(pack.id);
    const info = await FileSystem.getInfoAsync(vectorsPath).catch(() => ({ exists: false }));
    if (!info.exists) continue;
    rvecPacksChecked++;
    let sqlBibleCount = 0;
    if (db) {
      const r = await db
        .getFirstAsync<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM passages WHERE translation = 'WEB';`)
        .catch(() => null);
      sqlBibleCount = r?.cnt ?? 0;
    }
    const res = await inspectRvecFileHealth(vectorsPath, sqlBibleCount);
    rvecBytes += res.bytes;
    if (!res.ok) {
      rvecIssues++;
      rvecIssueLabels.push(`Bible pack (${res.reason})`);
    }
  }

  for (const work of offline.corpusManifest.works ?? []) {
    const { vectorsPath } = getWorkLocalPaths(work.slug);
    const info = await FileSystem.getInfoAsync(vectorsPath).catch(() => ({ exists: false }));
    if (!info.exists) continue;
    rvecPacksChecked++;
    const res = await inspectRvecFileHealth(vectorsPath);
    rvecBytes += res.bytes;
    if (!res.ok) {
      rvecIssues++;
      rvecIssueLabels.push(`${work.title} (${res.reason})`);
    }
  }

  // 2. Audit SQLite vector integrity, orphans, empty chunks, errored books & storage size
  let truncatedVectors = 0;
  let orphanedVectors = 0;
  let emptyChunks = 0;
  let erroredPersonalBooks = 0;
  let sqliteVectorBytes = 0;

  if (db) {
    const [truncP, truncJ, truncH, orphP, orphJ, orphH, emptyP, errBooks, bytesP, bytesJ, bytesH] =
      await Promise.all([
        db
          .getFirstAsync<{ cnt: number }>(
            `SELECT COUNT(*) AS cnt FROM passage_vectors WHERE vector_int8 IS NOT NULL AND dim > 0 AND LENGTH(vector_int8) < dim;`
          )
          .catch(() => null),
        db
          .getFirstAsync<{ cnt: number }>(
            `SELECT COUNT(*) AS cnt FROM journal_segment_vectors WHERE vector_int8 IS NOT NULL AND dim > 0 AND LENGTH(vector_int8) < dim;`
          )
          .catch(() => null),
        db
          .getFirstAsync<{ cnt: number }>(
            `SELECT COUNT(*) AS cnt FROM highlight_vectors WHERE vector_int8 IS NOT NULL AND dim > 0 AND LENGTH(vector_int8) < dim;`
          )
          .catch(() => null),
        db
          .getFirstAsync<{ cnt: number }>(
            `SELECT COUNT(*) AS cnt FROM passage_vectors pv LEFT JOIN passages p ON p.id = pv.passage_id WHERE p.id IS NULL;`
          )
          .catch(() => null),
        db
          .getFirstAsync<{ cnt: number }>(
            `SELECT COUNT(*) AS cnt FROM journal_segment_vectors jsv LEFT JOIN journal_segments js ON js.id = jsv.segment_id WHERE js.id IS NULL;`
          )
          .catch(() => null),
        db
          .getFirstAsync<{ cnt: number }>(
            `SELECT COUNT(*) AS cnt FROM highlight_vectors hv LEFT JOIN highlights h ON h.id = hv.highlight_id WHERE h.id IS NULL;`
          )
          .catch(() => null),
        db
          .getFirstAsync<{ cnt: number }>(
            `SELECT COUNT(*) AS cnt FROM passages WHERE LENGTH(TRIM(COALESCE(text, ''))) < 5;`
          )
          .catch(() => null),
        db
          .getFirstAsync<{ cnt: number }>(
            `SELECT COUNT(*) AS cnt FROM personal_books WHERE embedding_status = 'error' AND ocr_required = 0;`
          )
          .catch(() => null),
        db
          .getFirstAsync<{ b: number | null }>(`SELECT SUM(LENGTH(vector_int8)) AS b FROM passage_vectors;`)
          .catch(() => null),
        db
          .getFirstAsync<{ b: number | null }>(
            `SELECT SUM(COALESCE(LENGTH(vector_int8), LENGTH(vector_blob), 0)) AS b FROM journal_segment_vectors;`
          )
          .catch(() => null),
        db
          .getFirstAsync<{ b: number | null }>(`SELECT SUM(LENGTH(vector_int8)) AS b FROM highlight_vectors;`)
          .catch(() => null),
      ]);

    truncatedVectors = (truncP?.cnt ?? 0) + (truncJ?.cnt ?? 0) + (truncH?.cnt ?? 0);
    orphanedVectors = (orphP?.cnt ?? 0) + (orphJ?.cnt ?? 0) + (orphH?.cnt ?? 0);
    emptyChunks = emptyP?.cnt ?? 0;
    erroredPersonalBooks = errBooks?.cnt ?? 0;
    sqliteVectorBytes = (bytesP?.b ?? 0) + (bytesJ?.b ?? 0) + (bytesH?.b ?? 0);
  }

  const totalVerifiedChunks = coverage.scopes.reduce((sum, s) => sum + s.embeddedCount, 0);
  const totalMissingEmbeddings = coverage.totalMissingInActiveSpace;
  const biblePackMissingInVoyage = coverage.pipeline.isVoyage4Space && !coverage.biblePreembeddedReady;

  const checks: DeviceHealthCheckItem[] = [];

  // Check 1: Embedding coverage
  checks.push({
    id: 'coverage',
    label: 'Embedding coverage',
    status:
      totalMissingEmbeddings === 0 && !biblePackMissingInVoyage && erroredPersonalBooks === 0
        ? 'ok'
        : 'warn',
    detail:
      totalMissingEmbeddings === 0 && !biblePackMissingInVoyage && erroredPersonalBooks === 0
        ? `All ${totalVerifiedChunks.toLocaleString()} chunks & entries indexed — nothing needs embedding.`
        : biblePackMissingInVoyage
          ? 'Pre-embedded Bible pack (~4 MB) is not downloaded yet.'
          : `${totalMissingEmbeddings.toLocaleString()} ${totalMissingEmbeddings === 1 ? 'item needs' : 'items need'} embedding${erroredPersonalBooks > 0 ? ` (${erroredPersonalBooks} personal book retryable)` : ''}.`,
  });

  // Check 2: Pre-embedded RVEC pack binary integrity
  if (coverage.pipeline.isVoyage4Space || rvecPacksChecked > 0) {
    checks.push({
      id: 'rvec',
      label: 'Pre-embedded pack integrity',
      status: rvecIssues > 0 ? 'error' : rvecPacksChecked > 0 ? 'ok' : 'warn',
      detail:
        rvecIssues > 0
          ? `${rvecIssues} pack ${rvecIssues === 1 ? 'issue' : 'issues'}: ${rvecIssueLabels.slice(0, 2).join(', ')}.`
          : rvecPacksChecked > 0
            ? `${rvecPacksChecked} ${rvecPacksChecked === 1 ? 'pack' : 'packs'} verified (RVEC v1 · 512d INT8 · intact headers & counts).`
            : 'No offline .rvec packs downloaded yet.',
    });
  }

  // Check 3: SQLite chunk & vector hygiene
  const hasSqlIssues = truncatedVectors > 0 || orphanedVectors > 0 || emptyChunks > 0;
  checks.push({
    id: 'sqlite',
    label: 'Chunk & SQLite vector health',
    status: truncatedVectors > 0 ? 'error' : hasSqlIssues ? 'warn' : 'ok',
    detail: !hasSqlIssues
      ? '0 corrupted vectors · 0 orphaned rows · 0 blank chunks.'
      : [
          truncatedVectors > 0 ? `${truncatedVectors} truncated vectors` : null,
          orphanedVectors > 0 ? `${orphanedVectors} orphaned vectors` : null,
          emptyChunks > 0 ? `${emptyChunks} blank chunks` : null,
        ]
          .filter(Boolean)
          .join(' · '),
  });

  // Check 4: On-device vector storage
  const totalBytes = rvecBytes + sqliteVectorBytes;
  checks.push({
    id: 'storage',
    label: 'On-device vector storage',
    status: 'ok',
    detail: `${formatCompactBytes(totalBytes)} total (${formatCompactBytes(rvecBytes)} packs + ${formatCompactBytes(sqliteVectorBytes)} personal/journal).`,
  });

  let overallStatus: DeviceHealthAuditReport['overallStatus'] = 'healthy';
  let headline = `All healthy · ${totalVerifiedChunks.toLocaleString()} chunks verified · nothing needs embedding`;

  if (rvecIssues > 0 || truncatedVectors > 0 || orphanedVectors > 0) {
    overallStatus = 'needs_repair';
    const parts = [
      rvecIssues > 0 ? `${rvecIssues} pack ${rvecIssues === 1 ? 'issue' : 'issues'}` : null,
      truncatedVectors > 0 ? `${truncatedVectors} truncated` : null,
      orphanedVectors > 0 ? `${orphanedVectors} orphaned` : null,
    ].filter(Boolean);
    headline = `Maintenance recommended: ${parts.join(', ')}`;
  } else if (totalMissingEmbeddings > 0 || biblePackMissingInVoyage || erroredPersonalBooks > 0) {
    overallStatus = 'needs_embedding';
    headline = biblePackMissingInVoyage
      ? 'Pre-embedded Bible pack not downloaded yet'
      : `${totalMissingEmbeddings.toLocaleString()} ${totalMissingEmbeddings === 1 ? 'item needs' : 'items need'} embedding`;
  }

  return {
    overallStatus,
    headline,
    checkedAt: Date.now(),
    totalVerifiedChunks,
    totalMissingEmbeddings,
    rvecPacksChecked,
    rvecIssues,
    truncatedVectors,
    orphanedVectors,
    emptyChunks,
    erroredPersonalBooks,
    storageBytes: {
      rvecBytes,
      sqliteVectorBytes,
      totalBytes,
    },
    checks,
  };
}

/**
 * Safely repair SQLite vector hygiene issues: purges truncated >512d vectors
 * and removes orphaned vector rows whose parent passage/entry/highlight was deleted.
 */
export async function repairDeviceVectorHealth(): Promise<{
  purgedTruncated: number;
  cleanedOrphans: number;
}> {
  const db = getDatabase();
  if (!db) return { purgedTruncated: 0, cleanedOrphans: 0 };

  const { purgeTruncatedVectors } = await import('./reembedService');
  const purgedTruncated = await purgeTruncatedVectors();

  let cleanedOrphans = 0;
  for (const sql of [
    `DELETE FROM passage_vectors WHERE passage_id NOT IN (SELECT id FROM passages);`,
    `DELETE FROM journal_segment_vectors WHERE segment_id NOT IN (SELECT id FROM journal_segments);`,
    `DELETE FROM highlight_vectors WHERE highlight_id NOT IN (SELECT id FROM highlights);`,
  ]) {
    try {
      const res = await db.runAsync(sql);
      cleanedOrphans += res.changes ?? 0;
    } catch {
      // ignore pre-v5 tables
    }
  }

  if (purgedTruncated > 0 || cleanedOrphans > 0) {
    const { clearHighlightVectors, clearLibraryVectors } = await import(
      '../embedding/resonanceService'
    );
    clearLibraryVectors();
    clearHighlightVectors();
  }

  return { purgedTruncated, cleanedOrphans };
}

/**
 * One-tap backfill for unembedded Personal Library books, Journal entries, and
 * Highlights in the currently active vector space (works BOTH 100% offline via
 * local Voyage-4-Nano ONNX AND online via OpenRouter).
 */
export async function backfillMissingActiveSpaceItems(): Promise<{
  journalEmbedded: number;
  highlightsEmbedded: number;
  personalQueued: boolean;
}> {
  const db = getDatabase();
  if (!db) return { journalEmbedded: 0, highlightsEmbedded: 0, personalQueued: false };

  const activeModel = getActiveEmbeddingModelId('search');
  const compatModels = isVoyage4SharedSpace(activeModel)
    ? [...VOYAGE4_SHARED_SPACE_MODELS]
    : [activeModel];
  const placeholders = compatModels.map(() => '?').join(',');

  // 1. Backfill unembedded Journal & Diary entries (up to 60 per pass; multimodal for photos)
  let journalEmbedded = 0;
  try {
    const multimodal = modelSupportsMultimodalEmbeddings(activeModel);
    const missingJournal = await db.getAllAsync<{
      id: string;
      text: string | null;
      photo_uri: string | null;
      thumb_uri: string | null;
    }>(
      multimodal
        ? `SELECT js.id, js.text, dm.local_uri AS photo_uri, dm.thumb_uri AS thumb_uri
           FROM journal_segments js
           LEFT JOIN diary_media dm ON dm.segment_id = js.id AND dm.kind = 'photo'
           LEFT JOIN journal_segment_vectors jsv
             ON jsv.segment_id = js.id AND jsv.model_id IN (${placeholders})
           WHERE js.segment_type IN ('text', 'voice', 'photo', 'video')
             AND (LENGTH(TRIM(COALESCE(js.text, ''))) >= 12 OR dm.id IS NOT NULL)
             AND jsv.segment_id IS NULL
           GROUP BY js.id
           ORDER BY js.created_at DESC
           LIMIT 60;`
        : `SELECT js.id, js.text, NULL AS photo_uri, NULL AS thumb_uri
           FROM journal_segments js
           LEFT JOIN journal_segment_vectors jsv
             ON jsv.segment_id = js.id AND jsv.model_id IN (${placeholders})
           WHERE js.segment_type IN ('text', 'voice', 'photo', 'video')
             AND LENGTH(TRIM(COALESCE(js.text, ''))) >= 12
             AND jsv.segment_id IS NULL
           ORDER BY js.created_at DESC
           LIMIT 60;`,
      compatModels
    );
    if (missingJournal.length > 0) {
      const [{ storeSegmentVector }, { embedMultimodalMemory }, { createWorkingPhotoDataUri }] =
        await Promise.all([
          import('../embedding/resonanceService'),
          import('../embedding/embeddingService'),
          import('../diary/diaryMediaService'),
        ]);
      for (const row of missingJournal) {
        const text = (row.text ?? '').trim();
        const photoUri = multimodal ? row.photo_uri || row.thumb_uri : null;
        if (multimodal && photoUri) {
          try {
            const info = await FileSystem.getInfoAsync(photoUri);
            if (info.exists) {
              const imageDataUri = await createWorkingPhotoDataUri(photoUri, 1024);
              const res = await embedMultimodalMemory({ text, imageDataUri });
              if (res.vector) {
                await storeSegmentVector(row.id, text, {
                  modelId: res.modelId,
                  vector: res.vector,
                });
                journalEmbedded++;
                continue;
              }
            }
          } catch {
            // Fall through to text embedding
          }
        }
        if (text.length >= 12) {
          await storeSegmentVector(row.id, text);
          journalEmbedded++;
        }
      }
    }
  } catch {
    // non-fatal
  }

  // 2. Backfill unembedded Highlights & Margin Notes
  let highlightsEmbedded = 0;
  try {
    const { backfillUnembeddedHighlights } = await import(
      '../embedding/highlightEmbeddingService'
    );
    highlightsEmbedded = await backfillUnembeddedHighlights(60);
  } catch {
    // non-fatal
  }

  // 3. Kick pending/errored Personal Library embedding queue
  let personalQueued = false;
  try {
    const { usePersonalLibraryStore } = await import('../personal/personalLibraryService');
    const pendingCount = await db
      .getFirstAsync<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM personal_books WHERE ocr_required = 0 AND embedding_status IN ('pending', 'error');`
      )
      .catch(() => null);
    if ((pendingCount?.cnt ?? 0) > 0) {
      personalQueued = true;
      void usePersonalLibraryStore
        .getState()
        .processEmbeddingQueue({ force: true, retryErrors: true });
    }
  } catch {
    // non-fatal
  }

  return { journalEmbedded, highlightsEmbedded, personalQueued };
}
