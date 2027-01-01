/**
 * Online Echo Architecture v2 router handoff (DeepSeek Flash F3, Gemini
 * Decision 2 multimodal, canonical Scripture/Witness resolvers, and local
 * fallback orchestration for `findResonance` and `findPassageEchoes`).
 */

import * as FileSystem from 'expo-file-system/legacy';
import {
  DECISION_2_SILENCE_THRESHOLD,
  DEFAULT_HUB_COOLDOWN_CAP,
  DEFAULT_LOCAL_EMBEDDING_MODEL,
  EMBEDDING_DIM,
  OFFLINE_ENGINE_MANIFEST,
  buildDecision2MultimodalRequest,
  dotProductFloat32Int8,
  extractBibleBookKey,
  isVoyage4SharedSpace,
  mergeAndApplyHubCooldown,
  parseDecision2Response,
  parseScriptureReference,
  perLibraryZScoreFuse,
  resolveBibleBookName,
  selectOnlineEchoRoute,
  splitJournalQueryFacets,
  type FusionCandidate,
  type JournalSegmentKind,
  type MultimodalAttachment,
  type MultimodalEntryInput,
  type ResonanceCard,
  type ResonanceResult,
} from '@resonance/core';
import { getDatabase } from '../db/database';
import { useNetworkStore } from '../utils/networkStore';
import {
  embedQueriesBatchLocalOnly,
  embedQueriesBatchWithSpace,
  ensureEmbeddingReady,
  isLocalEmbedderAvailable,
} from './embeddingService';
import { rerankCandidatePool } from './rerankerService';
import { useOfflineEngineStore } from '../packages/offlineEngineManager';
import {
  getActiveEmbeddingModelId,
  isOpenRouterEnabledForFeature,
  useOpenRouterStore,
} from '../openrouter/openrouterStore';
import {
  callOpenRouterDecisions,
  distillQueryEssenceViaOpenRouter,
  recallCanonicalEchoesViaOpenRouter,
  runDeepSeekF3Parallel,
  selectEchoesViaOpenRouterLibrarian,
  type CanonicalWitnessTarget,
  type InstalledCanonicalWork,
} from '../openrouter/openrouterClient';
import {
  formatPassageSource,
  loadEffectiveLibraryMatrices,
  loadHighlightVectors,
  loadLibraryVectors,
  loadRecentBookBoostMap,
  normAnchor,
  resolveDualSpaceBatch,
  scriptureBookChapIndexCache,
  stripSourceTranslation,
  yieldToUi,
  type PackedVectorMatrix,
} from './resonanceVectorStore';
import {
  annotateEchoResultWhy,
  isCandidateDismissed,
  loadDismissedEchoPenalties,
  loadRecentShownPassageCounts,
  recordShownPassages,
  type DismissedEchoPenalties,
} from './resonanceFeedback';
import {
  findPastEntriesWithLocalFallback,
  findResonantPastEntries,
} from './resonanceDiarySearch';
import {
  HIGHLIGHT_AFFINITY_BOOST,
  HIGHLIGHT_AFFINITY_THRESHOLD,
  MAX_PER_CATEGORY,
  MIN_SIMILARITY,
  MIN_TEXT_LENGTH,
  STRATIFIED_SCRIPTURE_K,
  STRATIFIED_WITNESS_K,
  SUB_FACET_MAX_CONTRIB,
  buildCardsFromLibrarianSelection,
  createBookBoostLookup,
  createDismissedPenaltyLookup,
  enrichedCandidatesToCards,
  mergeUnionPools,
  pushTopK,
  rawHitScore,
  scoreLocalMatricesToCandidates,
  searchHighlightMatrix,
  type EnrichedEchoCandidate,
  type RawHit,
} from './resonanceLocalRetrieval';

export interface FindResonanceOptions {
  segmentId?: string;
  segmentType?: JournalSegmentKind;
  attachments?: MultimodalAttachment[];
  signal?: AbortSignal;
}

function inferAudioFormat(
  uri: string | null | undefined,
  mimeType: string | null | undefined
): 'wav' | 'mp3' | 'm4a' | 'ogg' {
  const lower = `${mimeType ?? ''} ${uri ?? ''}`.toLowerCase();
  if (lower.includes('wav')) return 'wav';
  if (lower.includes('mp3') || lower.includes('mpeg')) return 'mp3';
  if (lower.includes('ogg') || lower.includes('opus')) return 'ogg';
  return 'm4a';
}

async function loadSegmentMultimodalContext(segmentId: string): Promise<{
  segmentType: JournalSegmentKind;
  captionOrTranscript: string;
  attachments: MultimodalAttachment[];
}> {
  const db = getDatabase();
  if (!db) {
    return { segmentType: 'text', captionOrTranscript: '', attachments: [] };
  }

  try {
    const seg = await db.getFirstAsync<{
      segment_type: string;
      text: string | null;
    }>(`SELECT segment_type, text FROM journal_segments WHERE id = ?;`, [segmentId]);

    const rawType = seg?.segment_type ?? 'text';
    const segmentType: JournalSegmentKind =
      rawType === 'photo' || rawType === 'video' || rawType === 'voice' ? rawType : 'text';

    if (segmentType === 'text') {
      return {
        segmentType: 'text',
        captionOrTranscript: seg?.text?.trim() ?? '',
        attachments: [],
      };
    }

    const media = await db.getFirstAsync<{
      kind: string;
      local_uri: string | null;
      thumb_uri: string | null;
      mime_type: string | null;
      caption: string | null;
      transcript: string | null;
      ai_summary: string | null;
      ocr_text: string | null;
    }>(
      `SELECT kind, local_uri, thumb_uri, mime_type, caption, transcript, ai_summary, ocr_text
       FROM diary_media
       WHERE segment_id = ?
       LIMIT 1;`,
      [segmentId]
    );

    const captionOrTranscript = [
      media?.caption?.trim(),
      media?.transcript?.trim(),
      media?.ai_summary?.trim(),
      media?.ocr_text?.trim(),
      seg?.text?.trim(),
    ]
      .filter((s): s is string => Boolean(s && s.length > 0))
      .join('\n');

    const MAX_DECISION2_IMAGE_BYTES = 5 * 1024 * 1024;
    const MAX_DECISION2_AUDIO_BYTES = 8 * 1024 * 1024;

    const readBase64WithinLimit = async (
      uri: string,
      maxBytes: number,
      label: string
    ): Promise<string | null> => {
      const info = await FileSystem.getInfoAsync(uri);
      if (!info.exists) return null;
      const size = 'size' in info && typeof info.size === 'number' ? info.size : null;
      if (size != null && size > maxBytes) {
        console.warn(
          `[resonanceService] Skipping oversized ${label} attachment for Decision 2 (${size} bytes > ${maxBytes} limit)`
        );
        return null;
      }
      return FileSystem.readAsStringAsync(uri, {
        encoding: FileSystem.EncodingType.Base64,
      });
    };

    const attachments: MultimodalAttachment[] = [];
    if (media) {
      if (segmentType === 'photo' && media.local_uri) {
        const b64 = await readBase64WithinLimit(
          media.local_uri,
          MAX_DECISION2_IMAGE_BYTES,
          'photo'
        );
        if (b64) {
          const mime = media.mime_type?.trim() || 'image/jpeg';
          attachments.push({ kind: 'image', dataUrl: `data:${mime};base64,${b64}` });
        }
      } else if (segmentType === 'video' && media.thumb_uri) {
        const b64 = await readBase64WithinLimit(
          media.thumb_uri,
          MAX_DECISION2_IMAGE_BYTES,
          'video thumbnail'
        );
        if (b64) {
          attachments.push({ kind: 'image', dataUrl: `data:image/jpeg;base64,${b64}` });
        }
      } else if (segmentType === 'voice' && media.local_uri) {
        const b64 = await readBase64WithinLimit(
          media.local_uri,
          MAX_DECISION2_AUDIO_BYTES,
          'voice audio'
        );
        if (b64) {
          attachments.push({
            kind: 'audio',
            base64Data: b64,
            format: inferAudioFormat(media.local_uri, media.mime_type),
          });
        }
      }
    }

    return { segmentType, captionOrTranscript, attachments };
  } catch {
    return { segmentType: 'text', captionOrTranscript: '', attachments: [] };
  }
}

function getInstalledCanonicalWorks(
  matrices: PackedVectorMatrix[]
): InstalledCanonicalWork[] {
  const byWork = new Map<string, InstalledCanonicalWork>();
  for (const mat of matrices) {
    if (mat.library !== 'witness' || mat.count === 0) continue;
    for (let i = 0; i < mat.count; i++) {
      const m = mat.meta[i];
      if (!m.workId || byWork.has(m.workId)) continue;
      byWork.set(m.workId, {
        workId: m.workId,
        author: m.author ?? '',
        title: m.title ?? m.workId,
      });
    }
  }
  return Array.from(byWork.values());
}

async function resolveCanonicalBibleRefs(
  refs: string[],
  matrices: PackedVectorMatrix[],
  queryVec: Float32Array | null,
  options?: {
    maxCards?: number;
    excludePassageId?: number | null;
    excludeBookId?: string | null;
    highlightedRefs?: Set<string>;
    recentBooks?: Map<string, number>;
  }
): Promise<ResonanceCard[]> {
  if (refs.length === 0) return [];
  const maxCards = options?.maxCards ?? 3;
  const scriptureMats = matrices.filter((m) => m.library === 'scripture' && m.count > 0);
  const cards: ResonanceCard[] = [];
  const seenBooks = new Set<string>();
  const seenPassageIds = new Set<number>();

  // Pre-group in-memory Scripture matrix rows by `canonicalBook::chapter` (cached per matrix)
  const byBookChap = new Map<
    string,
    Array<{ mat: PackedVectorMatrix; idx: number }>
  >();
  let scannedIdx = 0;
  for (const mat of scriptureMats) {
    let matIndex = scriptureBookChapIndexCache.get(mat);
    if (!matIndex) {
      matIndex = new Map<string, number[]>();
      for (let i = 0; i < mat.count; i++) {
        if ((++scannedIdx & 4095) === 0) {
          await yieldToUi();
        }
        const m = mat.meta[i];
        if (m.chapter == null) continue;
        const canon = resolveBibleBookName(m.bookId) ?? resolveBibleBookName(extractBibleBookKey(m.source));
        if (!canon) continue;
        const key = `${canon}::${m.chapter}`;
        let rowList = matIndex.get(key);
        if (!rowList) {
          rowList = [];
          matIndex.set(key, rowList);
        }
        rowList.push(i);
      }
      scriptureBookChapIndexCache.set(mat, matIndex);
    }
    for (const [key, rowIndices] of matIndex.entries()) {
      let list = byBookChap.get(key);
      if (!list) {
        list = [];
        byBookChap.set(key, list);
      }
      for (const idx of rowIndices) {
        list.push({ mat, idx });
      }
    }
  }

  for (let rank = 0; rank < refs.length; rank++) {
    if (cards.length >= maxCards) break;
    const parsed = parseScriptureReference(refs[rank]);
    if (!parsed) continue;

    const bookKey = parsed.bookName.toLowerCase();
    if (seenBooks.has(bookKey)) continue;

    const key = `${parsed.bookName}::${parsed.chapter}`;
    const cands = byBookChap.get(key);
    let bestCard: ResonanceCard | null = null;

    if (cands && cands.length > 0) {
      let maxChapterVerse = 0;
      for (const { mat, idx } of cands) {
        const m = mat.meta[idx];
        const ve = m.verseEnd ?? m.verseStart ?? 0;
        if (ve > maxChapterVerse) maxChapterVerse = ve;
      }
      if (parsed.verseStart !== null && maxChapterVerse > 0 && parsed.verseStart > maxChapterVerse) {
        continue;
      }

      let bestOverlap = -1;
      let bestSim = -999;
      let bestPick: { mat: PackedVectorMatrix; idx: number } | null = null;

      for (const item of cands) {
        const m = item.mat.meta[item.idx];
        if (options?.excludePassageId != null && m.passageId === options.excludePassageId) {
          continue;
        }
        if (seenPassageIds.has(m.passageId)) continue;

        let overlap = 0;
        if (parsed.verseStart !== null) {
          const reqStart = parsed.verseStart;
          const reqEnd = parsed.verseEnd ?? parsed.verseStart;
          const cStart = m.verseStart ?? 1;
          const cEnd = m.verseEnd ?? cStart;
          overlap = Math.max(0, Math.min(reqEnd, cEnd) - Math.max(reqStart, cStart) + 1);
        }

        let sim = 0;
        if (queryVec && queryVec.length === item.mat.dim) {
          sim = dotProductFloat32Int8(
            queryVec,
            item.mat.vectors,
            item.idx * item.mat.dim,
            item.mat.scales[item.idx],
            item.mat.dim
          );
        }

        if (overlap > bestOverlap || (overlap === bestOverlap && sim > bestSim)) {
          bestOverlap = overlap;
          bestSim = sim;
          bestPick = item;
        }
      }

      if (bestPick) {
        const m = bestPick.mat.meta[bestPick.idx];
        let provenance: string | null = null;
        if (options?.highlightedRefs && options.highlightedRefs.size > 0) {
          const sourceBase = m.sourceBase ?? stripSourceTranslation(m.source);
          if (
            options.highlightedRefs.has(normAnchor(String(m.passageId))) ||
            options.highlightedRefs.has(normAnchor(sourceBase))
          ) {
            provenance = 'A passage you highlighted';
          }
        }
        if (!provenance && options?.recentBooks && options.recentBooks.size > 0) {
          const recBoost =
            options.recentBooks.get(m.bookIdLower ?? m.bookId.toLowerCase()) ??
            options.recentBooks.get(bookKey) ??
            0;
          if (recBoost > 0) provenance = 'From your recent reading';
        }
        const rankScore = Math.min(0.96, Math.max(bestSim, 0.90 - rank * 0.05));
        bestCard = {
          passageId: m.passageId,
          bookId: m.bookId,
          text: m.text,
          source: m.source,
          translation: m.translation,
          similarity: rankScore,
          kind: 'scripture',
          provenance,
        };
      }
    } else {
      const db = getDatabase();
      if (db) {
        try {
          const slug = parsed.bookName.replace(/\s+/g, '_');
          const rows = await db.getAllAsync<{
            id: number;
            book_id: string;
            chapter: number | null;
            verse_start: number | null;
            verse_end: number | null;
            text: string;
            translation: string | null;
          }>(
            `SELECT id, book_id, chapter, verse_start, verse_end, text, translation
             FROM passages
             WHERE translation = 'WEB'
               AND chapter = ?
               AND (book_id = ? OR book_id = ? OR book_id = ?)
             ORDER BY verse_start ASC;`,
            [parsed.chapter, `WEB_${slug}`, `web_${slug}`, parsed.bookName]
          );
          if (rows.length > 0) {
            const maxV = rows.reduce((acc, r) => Math.max(acc, r.verse_end ?? r.verse_start ?? 0), 0);
            if (parsed.verseStart !== null && maxV > 0 && parsed.verseStart > maxV) {
              continue;
            }
            let chosen = rows[0];
            if (parsed.verseStart !== null) {
              const reqStart = parsed.verseStart;
              const reqEnd = parsed.verseEnd ?? parsed.verseStart;
              let bestOv = -1;
              for (const r of rows) {
                if (options?.excludePassageId != null && r.id === options.excludePassageId) continue;
                const cStart = r.verse_start ?? 1;
                const cEnd = r.verse_end ?? cStart;
                const ov = Math.max(0, Math.min(reqEnd, cEnd) - Math.max(reqStart, cStart) + 1);
                if (ov > bestOv) {
                  bestOv = ov;
                  chosen = r;
                }
              }
            }
            if (
              chosen &&
              (options?.excludePassageId == null || chosen.id !== options.excludePassageId) &&
              !seenPassageIds.has(chosen.id)
            ) {
              bestCard = {
                passageId: chosen.id,
                bookId: chosen.book_id,
                text: chosen.text,
                source: formatPassageSource({
                  book_id: chosen.book_id,
                  chapter: chosen.chapter,
                  verse_start: chosen.verse_start,
                  translation: chosen.translation,
                  title: null,
                  author: null,
                }),
                translation: chosen.translation,
                similarity: Math.min(0.95, 0.89 - rank * 0.05),
                kind: 'scripture',
                provenance: null,
              };
            }
          }
        } catch {
          // Non-fatal SQLite fallback error
        }
      }
    }

    if (bestCard) {
      seenBooks.add(bookKey);
      seenPassageIds.add(bestCard.passageId);
      cards.push(bestCard);
    }
  }

  return cards;
}

async function resolveCanonicalWitnessTargets(
  targets: CanonicalWitnessTarget[],
  matrices: PackedVectorMatrix[],
  fallbackQueryVec: Float32Array | null,
  options?: {
    maxCards?: number;
    excludePassageId?: number | null;
    highlightedRefs?: Set<string>;
    recentBooks?: Map<string, number>;
    signal?: AbortSignal;
  }
): Promise<ResonanceCard[]> {
  if (options?.signal?.aborted || targets.length === 0) return [];
  const maxCards = options?.maxCards ?? 3;
  const witnessMats = matrices.filter((m) => m.library === 'witness' && m.count > 0);
  if (witnessMats.length === 0) return [];

  const targetDim = witnessMats[0].dim;
  const themeQueries = targets.map((t) => t.themeQuery);
  let targetVecs: Array<Float32Array | null> = [];
  try {
    const res = await embedQueriesBatchWithSpace(themeQueries, 'journal');
    if (res.vectors[0] && res.vectors[0].length === targetDim) {
      targetVecs = res.vectors;
    } else if (targetDim === EMBEDDING_DIM && isLocalEmbedderAvailable()) {
      targetVecs = await embedQueriesBatchLocalOnly(themeQueries);
    } else {
      targetVecs = targets.map(() => fallbackQueryVec);
    }
  } catch {
    targetVecs = targets.map(() => fallbackQueryVec);
  }

  const cards: ResonanceCard[] = [];
  const seenPassageIds = new Set<number>();
  let scannedCount = 0;

  for (let i = 0; i < targets.length; i++) {
    if (options?.signal?.aborted) return [];
    if (cards.length >= maxCards) break;
    const t = targets[i];
    const qv = targetVecs[i] ?? fallbackQueryVec;
    if (!qv) continue;

    let bestSim = -999;
    let bestMeta: PackedVectorMatrix['meta'][number] | null = null;

    for (const mat of witnessMats) {
      if (mat.dim !== qv.length) continue;
      for (let row = 0; row < mat.count; row++) {
        if ((++scannedCount & 2047) === 0) {
          if (options?.signal?.aborted) return [];
          await yieldToUi();
          if (options?.signal?.aborted) return [];
        }
        const m = mat.meta[row];
        if (m.workId !== t.workId) continue;
        if (options?.excludePassageId != null && m.passageId === options.excludePassageId) {
          continue;
        }
        if (seenPassageIds.has(m.passageId)) continue;

        const sim = dotProductFloat32Int8(qv, mat.vectors, row * mat.dim, mat.scales[row], mat.dim);
        if (sim > bestSim) {
          bestSim = sim;
          bestMeta = m;
        }
      }
    }

    if (bestMeta && bestSim >= MIN_SIMILARITY) {
      seenPassageIds.add(bestMeta.passageId);
      let provenance: string | null = null;
      if (options?.highlightedRefs && options.highlightedRefs.size > 0) {
        if (
          options.highlightedRefs.has(normAnchor(String(bestMeta.passageId))) ||
          options.highlightedRefs.has(normAnchor(bestMeta.source))
        ) {
          provenance = 'A passage you highlighted';
        }
      }
      if (!provenance && options?.recentBooks && options.recentBooks.size > 0) {
        const recBoost = options.recentBooks.get(bestMeta.bookIdLower ?? bestMeta.bookId.toLowerCase()) ?? 0;
        if (recBoost > 0) provenance = 'From your recent reading';
      }

      cards.push({
        passageId: bestMeta.passageId,
        bookId: bestMeta.bookId,
        text: bestMeta.text,
        source: bestMeta.source,
        translation: null,
        similarity: Math.min(0.95, Math.max(bestSim, 0.86 - i * 0.05)),
        kind: 'voice',
        provenance,
      });
    }
  }

  return cards;
}

async function runDeepSeekF3Route(
  trimmed: string,
  segmentId: string | null,
  localFacets: string[],
  embeddingReady: boolean,
  dismissedPenalties: DismissedEchoPenalties,
  signal?: AbortSignal
): Promise<ResonanceResult | null | undefined> {
  const [localMatrices, localVecs, recentBooks, recentShownCounts, hlBundle] =
    await Promise.all([
      loadLibraryVectors(DEFAULT_LOCAL_EMBEDDING_MODEL),
      embeddingReady && localFacets.length > 0
        ? (isLocalEmbedderAvailable()
            ? embedQueriesBatchLocalOnly(localFacets)
            : resolveDualSpaceBatch(localFacets, 'journal').then((b) => b.libraryVectors)
          ).catch(() => [] as Array<Float32Array | null>)
        : Promise.resolve([] as Array<Float32Array | null>),
      loadRecentBookBoostMap(),
      loadRecentShownPassageCounts(),
      loadHighlightVectors(DEFAULT_LOCAL_EMBEDDING_MODEL),
    ]);
  if (signal?.aborted) return null;

  const libQueryVec = localVecs[0] ?? null;
  const libSubFacetVecs = localVecs
    .slice(1)
    .filter((v): v is Float32Array => v !== null && libQueryVec !== null && v.length === libQueryVec.length);

  const { topWitness } = await scoreLocalMatricesToCandidates(
    localMatrices,
    libQueryVec,
    libSubFacetVecs,
    hlBundle.highlightedRefs,
    recentBooks,
    { maxScripture: 0, maxWitness: 30, dismissed: dismissedPenalties, signal }
  );
  if (signal?.aborted) return null;

  const installedWorkIds = getInstalledCanonicalWorks(localMatrices).map((w) => w.workId);

  const [f3Res, pastEntries] = await Promise.all([
    runDeepSeekF3Parallel(trimmed, topWitness, installedWorkIds, { signal }),
    libQueryVec
      ? findResonantPastEntries(
          libQueryVec,
          segmentId,
          libSubFacetVecs,
          DEFAULT_LOCAL_EMBEDDING_MODEL,
          signal
        )
      : Promise.resolve([]),
  ]);
  if (signal?.aborted) return null;

  const highlightEchoes = libQueryVec
    ? searchHighlightMatrix(libQueryVec, hlBundle.matrix, null, 2, libSubFacetVecs)
    : [];

  const trackASilent = f3Res.trackA.validJson && f3Res.trackA.silent;
  const trackBSilent =
    topWitness.length === 0 || (f3Res.trackB.validJson && f3Res.trackB.silent);
  if (trackASilent && trackBSilent) {
    return annotateEchoResultWhy(trimmed, {
      scripture: [],
      voices: [],
      pastEntries,
      highlights: highlightEchoes,
    });
  }

  if (f3Res.trackA.validJson || f3Res.trackB.validJson) {
    const resolvedBibleCards =
      !trackASilent && f3Res.trackA.bibleRefs.length > 0
        ? await resolveCanonicalBibleRefs(f3Res.trackA.bibleRefs, localMatrices, libQueryVec, {
            maxCards: 5,
            highlightedRefs: hlBundle.highlightedRefs,
            recentBooks,
          })
        : [];

    const canonBibleCandidates: EnrichedEchoCandidate[] = resolvedBibleCards
      .filter((card) => !isCandidateDismissed(dismissedPenalties, card.passageId, card.source))
      .map((card) => ({
        id: String(card.passageId),
        source: 'bible',
        workId: 'web',
        ref: stripSourceTranslation(card.source),
        bibleBook: extractBibleBookKey(card.source),
        text: card.text,
        localScore: card.similarity,
        passageId: card.passageId,
        bookId: card.bookId,
        sourceLabel: card.source,
        translation: card.translation,
        provenance: card.provenance ?? null,
      }));

    const witnessOrdered: EnrichedEchoCandidate[] =
      !trackBSilent && f3Res.trackB.ordered.length > 0 ? f3Res.trackB.ordered : [];

    if (canonBibleCandidates.length === 0 && witnessOrdered.length === 0) {
      return annotateEchoResultWhy(trimmed, {
        scripture: [],
        voices: [],
        pastEntries,
        highlights: highlightEchoes,
      });
    }

    const merged = mergeAndApplyHubCooldown(
      canonBibleCandidates,
      witnessOrdered,
      recentShownCounts,
      { maxPicks: 5, hubCap: DEFAULT_HUB_COOLDOWN_CAP, perGroupCap: 2 }
    );

    const { scripture, voices } = enrichedCandidatesToCards(merged, MAX_PER_CATEGORY);
    void recordShownPassages(segmentId, [...scripture, ...voices]);
    return annotateEchoResultWhy(trimmed, {
      scripture,
      voices,
      pastEntries,
      highlights: highlightEchoes,
    });
  }

  return undefined;
}

async function runDecision2MultimodalRoute(
  trimmed: string,
  segmentId: string | null,
  attachments: MultimodalAttachment[],
  localFacets: string[],
  embeddingReady: boolean,
  dismissedPenalties: DismissedEchoPenalties,
  signal?: AbortSignal
): Promise<ResonanceResult | null | undefined> {
  const [localMatrices, localVecs, recentBooks, recentShownCounts, hlBundle] =
    await Promise.all([
      loadLibraryVectors(DEFAULT_LOCAL_EMBEDDING_MODEL),
      embeddingReady && localFacets.length > 0
        ? (isLocalEmbedderAvailable()
            ? embedQueriesBatchLocalOnly(localFacets)
            : resolveDualSpaceBatch(localFacets, 'journal').then((b) => b.libraryVectors)
          ).catch(() => [] as Array<Float32Array | null>)
        : Promise.resolve([] as Array<Float32Array | null>),
      loadRecentBookBoostMap(),
      loadRecentShownPassageCounts(),
      loadHighlightVectors(DEFAULT_LOCAL_EMBEDDING_MODEL),
    ]);
  if (signal?.aborted) return null;

  const libQueryVec = localVecs[0] ?? null;
  const libSubFacetVecs = localVecs
    .slice(1)
    .filter((v): v is Float32Array => v !== null && libQueryVec !== null && v.length === libQueryVec.length);

  const { topScripture, topWitness } = await scoreLocalMatricesToCandidates(
    localMatrices,
    libQueryVec,
    libSubFacetVecs,
    hlBundle.highlightedRefs,
    recentBooks,
    { maxScripture: 15, maxWitness: 15, dismissed: dismissedPenalties, signal }
  );
  if (signal?.aborted) return null;

  const top30Candidates: EnrichedEchoCandidate[] = [...topScripture, ...topWitness].slice(0, 30);
  if (top30Candidates.length === 0) return undefined;

  const entryInput: MultimodalEntryInput = {
    captionOrTranscript: trimmed || undefined,
    attachments,
  };
  const decisionPayload = buildDecision2MultimodalRequest(entryInput, top30Candidates);
  const apiKey = useOpenRouterStore.getState().apiKey;

  const [decisionJson, pastEntries] = await Promise.all([
    callOpenRouterDecisions(apiKey, decisionPayload, { signal }),
    libQueryVec
      ? findResonantPastEntries(
          libQueryVec,
          segmentId,
          libSubFacetVecs,
          DEFAULT_LOCAL_EMBEDDING_MODEL,
          signal
        )
      : Promise.resolve([]),
  ]);
  if (signal?.aborted) return null;

  const highlightEchoes = libQueryVec
    ? searchHighlightMatrix(libQueryVec, hlBundle.matrix, null, 2, libSubFacetVecs)
    : [];

  const parsed = parseDecision2Response(decisionJson, top30Candidates, {
    silenceScoreThreshold: DECISION_2_SILENCE_THRESHOLD,
  });

  if (parsed.silent) {
    return annotateEchoResultWhy(trimmed, {
      scripture: [],
      voices: [],
      pastEntries,
      highlights: highlightEchoes,
    });
  }

  const scoreById = new Map<string, number>();
  const rankedBible: EnrichedEchoCandidate[] = [];
  const rankedWitness: EnrichedEchoCandidate[] = [];
  for (const item of parsed.ranked) {
    scoreById.set(item.candidate.id, Math.min(0.96, Math.max(0.1, item.decisionScore / 3)));
    if (item.candidate.source === 'bible') {
      rankedBible.push(item.candidate);
    } else {
      rankedWitness.push(item.candidate);
    }
  }

  const merged = mergeAndApplyHubCooldown(
    rankedBible,
    rankedWitness,
    recentShownCounts,
    { maxPicks: 5, hubCap: DEFAULT_HUB_COOLDOWN_CAP, perGroupCap: 2 }
  );

  const { scripture, voices } = enrichedCandidatesToCards(
    merged,
    MAX_PER_CATEGORY,
    scoreById
  );
  void recordShownPassages(segmentId, [...scripture, ...voices]);
  return annotateEchoResultWhy(trimmed, {
    scripture,
    voices,
    pastEntries,
    highlights: highlightEchoes,
  });
}

export async function findResonance(
  journalText: string,
  options?: FindResonanceOptions | string
): Promise<ResonanceResult | null> {
  const opts: FindResonanceOptions =
    typeof options === 'string' ? { segmentId: options } : (options ?? {});
  const segmentId = opts.segmentId ?? null;
  const signal = opts.signal;
  if (signal?.aborted) return null;

  let segmentType: JournalSegmentKind = opts.segmentType ?? 'text';
  let attachments: MultimodalAttachment[] = opts.attachments ?? [];
  let effectiveText = journalText.trim();

  if (segmentId && (!opts.segmentType || attachments.length === 0)) {
    const ctx = await loadSegmentMultimodalContext(segmentId);
    if (!opts.segmentType) segmentType = ctx.segmentType;
    if (attachments.length === 0 && ctx.attachments.length > 0) {
      attachments = ctx.attachments;
    }
    if (!effectiveText && ctx.captionOrTranscript) {
      effectiveText = ctx.captionOrTranscript;
    }
  }

  const trimmed = effectiveText.trim();
  if (signal?.aborted) return null;
  if (trimmed.length < MIN_TEXT_LENGTH && attachments.length === 0) return null;

  const isOffline = useNetworkStore.getState().isOffline;
  const route = selectOnlineEchoRoute(segmentType);
  const canonicalRecallEnabled =
    !isOffline && isOpenRouterEnabledForFeature('canonicalRecall', 'journal');
  const multimodalOnlineEnabled =
    !isOffline &&
    route === 'decision2-multimodal' &&
    (canonicalRecallEnabled ||
      isOpenRouterEnabledForFeature(
        segmentType === 'voice' ? 'voice' : 'photosAndVideos',
        'journal'
      ));
  const embeddingReady = await ensureEmbeddingReady('journal');
  if (signal?.aborted) return null;
  if (!embeddingReady && !canonicalRecallEnabled && !multimodalOnlineEnabled) return null;

  const dismissedPenalties = await loadDismissedEchoPenalties();
  const localFacets = trimmed.length > 0 ? splitJournalQueryFacets(trimmed, 4) : [];

  // Online Echo Architecture v2 routing by segment type with automatic offline fallback
  if (route === 'deepseek-f3' && canonicalRecallEnabled && trimmed.length >= MIN_TEXT_LENGTH) {
    try {
      const f3Result = await runDeepSeekF3Route(
        trimmed,
        segmentId,
        localFacets,
        embeddingReady,
        dismissedPenalties,
        signal
      );
      if (f3Result !== undefined) return f3Result;
    } catch (err) {
      if (signal?.aborted) return null;
      console.warn('[resonanceService] DeepSeek F3 fallback to local Voyage-4-Nano pipeline:', err);
    }
  } else if (route === 'decision2-multimodal' && multimodalOnlineEnabled) {
    try {
      const d2Result = await runDecision2MultimodalRoute(
        trimmed,
        segmentId,
        attachments,
        localFacets,
        embeddingReady,
        dismissedPenalties,
        signal
      );
      if (d2Result !== undefined) return d2Result;
    } catch (err) {
      if (signal?.aborted) return null;
      console.warn('[resonanceService] Decision 2 multimodal fallback to local pipeline:', err);
    }
  }

  if (signal?.aborted) return null;
  if (!embeddingReady || trimmed.length < MIN_TEXT_LENGTH) return null;

  // Stage 0 (Fallback / Offline): Prepare local multi-facet queries + optional Cloud Essence lenses
  const essenceEnabled = !isOffline && isOpenRouterEnabledForFeature('essenceSearch', 'journal');
  let essenceText: string | null = null;
  let hydeText: string | null = null;

  if (essenceEnabled) {
    try {
      const distilled = await distillQueryEssenceViaOpenRouter(trimmed, { signal });
      if (signal?.aborted) return null;
      if (distilled) {
        const combinedEss = [distilled.essence, distilled.themes ? `Themes: ${distilled.themes}` : '']
          .filter(Boolean)
          .join(' ')
          .trim();
        if (combinedEss.length >= MIN_TEXT_LENGTH) essenceText = combinedEss;
        if (distilled.hypotheticalEcho.length >= MIN_TEXT_LENGTH) {
          hydeText = distilled.hypotheticalEcho;
        }
      }
    } catch (err) {
      if (signal?.aborted) return null;
      console.warn('[resonanceService] Essence distillation fallback to multi-facet:', err);
    }
  }

  const batchInputs: string[] = [...localFacets];
  const essenceIdx = essenceText ? batchInputs.push(essenceText) - 1 : -1;
  const hydeIdx = hydeText ? batchInputs.push(hydeText) - 1 : -1;

  const dual = await resolveDualSpaceBatch(batchInputs, 'journal');
  if (signal?.aborted) return null;
  const matrices = dual.libraryMatrices;
  const libQueryVec = dual.libraryVectors[0];
  const personalQueryVec = dual.primaryVectors[0];
  if (!libQueryVec && !personalQueryVec) return null;

  const queryVec = libQueryVec ?? personalQueryVec!;
  const subFacetVecs: Float32Array[] = [];
  for (let i = 1; i < localFacets.length; i++) {
    const v = dual.libraryVectors[i];
    if (v && v.length === queryVec.length) subFacetVecs.push(v);
  }
  const essenceVec =
    essenceIdx >= 0 && dual.libraryVectors[essenceIdx]?.length === queryVec.length
      ? dual.libraryVectors[essenceIdx]
      : null;
  const hydeVec =
    hydeIdx >= 0 && dual.libraryVectors[hydeIdx]?.length === queryVec.length
      ? dual.libraryVectors[hydeIdx]
      : null;
  const hasEssenceLenses = essenceVec !== null || hydeVec !== null;

  const personalModelId = personalQueryVec ? dual.primaryModelId : dual.libraryModelId;
  const personalQ = personalQueryVec ?? queryVec;
  const personalSubFacets: Float32Array[] = [];
  const personalSrcVecs = personalQueryVec ? dual.primaryVectors : dual.libraryVectors;
  for (let i = 1; i < localFacets.length; i++) {
    const v = personalSrcVecs[i];
    if (v && v.length === personalQ.length) personalSubFacets.push(v);
  }
  if (essenceIdx >= 0 && personalSrcVecs[essenceIdx]?.length === personalQ.length) {
    personalSubFacets.push(personalSrcVecs[essenceIdx]!);
  }

  const [{ matrix: hlMatrix, highlightedRefs }, recentBooks] = await Promise.all([
    loadHighlightVectors(personalModelId),
    loadRecentBookBoostMap(),
  ]);

  const scriptureHits: RawHit[] = [];
  const nonScriptureHits: RawHit[] = [];
  const scriptureEssenceHits: RawHit[] = [];
  const nonScriptureEssenceHits: RawHit[] = [];

  const scriptureCap = hasEssenceLenses ? 14 : STRATIFIED_SCRIPTURE_K;
  const nonScriptureCap = hasEssenceLenses ? 18 : STRATIFIED_WITNESS_K;
  const hasSubFacets = subFacetVecs.length > 0;
  const hasHighlights = highlightedRefs.size > 0;
  const hasDismissed =
    dismissedPenalties.passageIds.size > 0 || dismissedPenalties.sources.size > 0;
  const getRecencyBoost = createBookBoostLookup(recentBooks);
  const getBookPenalty = createDismissedPenaltyLookup(dismissedPenalties);
  const maxBoost =
    (hasHighlights ? HIGHLIGHT_AFFINITY_BOOST : 0) + (recentBooks.size > 0 ? 0.032 : 0);

  let scannedCount = 0;
  for (const mat of matrices) {
    const dim = mat.dim;
    if (dim !== queryVec.length) continue;
    const isScripture = mat.library === 'scripture';
    const targetBuf = isScripture ? scriptureHits : nonScriptureHits;
    const targetCap = isScripture ? scriptureCap : nonScriptureCap;
    const eBuf = isScripture ? scriptureEssenceHits : nonScriptureEssenceHits;
    const eCap = isScripture ? 14 : 18;
    const vectors = mat.vectors;
    const scales = mat.scales;
    const meta = mat.meta;

    for (let i = 0; i < mat.count; i++) {
      if ((++scannedCount & 2047) === 0) {
        if (signal?.aborted) return null;
        await yieldToUi();
        if (signal?.aborted) return null;
      }
      const offset = i * dim;
      const scale = scales[i];
      const fullSim = dotProductFloat32Int8(queryVec, vectors, offset, scale, dim);

      let multiFacetSim = fullSim;
      if (hasSubFacets) {
        const floor =
          !hasEssenceLenses && targetBuf.length >= targetCap
            ? targetBuf[targetBuf.length - 1].denseScore - maxBoost
            : MIN_SIMILARITY;
        if (hasEssenceLenses || 0.65 * fullSim + SUB_FACET_MAX_CONTRIB >= floor) {
          let maxSub = fullSim;
          for (let f = 0; f < subFacetVecs.length; f++) {
            const s = dotProductFloat32Int8(subFacetVecs[f], vectors, offset, scale, dim);
            if (s > maxSub) maxSub = s;
          }
          multiFacetSim = 0.65 * fullSim + 0.35 * maxSub;
        } else {
          multiFacetSim = -1;
        }
      }

      let essenceSim = -1;
      if (hasEssenceLenses) {
        if (essenceVec && hydeVec) {
          const eSim = dotProductFloat32Int8(essenceVec, vectors, offset, scale, dim);
          const hSim = dotProductFloat32Int8(hydeVec, vectors, offset, scale, dim);
          essenceSim = 0.45 * eSim + 0.55 * hSim;
        } else if (essenceVec) {
          essenceSim = dotProductFloat32Int8(essenceVec, vectors, offset, scale, dim);
        } else if (hydeVec) {
          essenceSim = dotProductFloat32Int8(hydeVec, vectors, offset, scale, dim);
        }
      }

      if (multiFacetSim < MIN_SIMILARITY && essenceSim < MIN_SIMILARITY) continue;

      const m = meta[i];
      const sourceBase = m.sourceBase ?? stripSourceTranslation(m.source);
      if (hasDismissed && isCandidateDismissed(dismissedPenalties, m.passageId, m.source, sourceBase)) {
        continue;
      }

      let affinityBoost = 0;
      let provenance: string | null = null;
      const anchorSim = Math.max(multiFacetSim, essenceSim);

      if (hasHighlights && anchorSim >= HIGHLIGHT_AFFINITY_THRESHOLD) {
        if (
          highlightedRefs.has(normAnchor(String(m.passageId))) ||
          highlightedRefs.has(normAnchor(sourceBase))
        ) {
          affinityBoost += HIGHLIGHT_AFFINITY_BOOST;
          provenance = 'A passage you highlighted';
        }
      }

      if (anchorSim >= 0.22) {
        const recBoost = getRecencyBoost(m.bookId, m.bookIdLower, m.canonicalBook);
        if (recBoost > 0) {
          affinityBoost += recBoost;
          if (!provenance) provenance = 'From your recent reading';
        }
      }

      const dismissedPenalty = getBookPenalty(m.bookId, m.source, m.bookIdLower, m.canonicalBook);

      if (multiFacetSim >= MIN_SIMILARITY) {
        const score = multiFacetSim + affinityBoost - dismissedPenalty;
        if (targetBuf.length < targetCap || score > targetBuf[targetBuf.length - 1].denseScore) {
          pushTopK(
            targetBuf,
            {
              library: mat.library,
              passageId: m.passageId,
              bookId: m.bookId,
              workId: m.workId,
              source: m.source,
              text: m.text,
              translation: m.translation,
              denseScore: score,
              provenance,
            },
            targetCap,
            score,
            rawHitScore
          );
        }
      }

      if (hasEssenceLenses && essenceSim >= MIN_SIMILARITY) {
        const eScore = Math.max(multiFacetSim, essenceSim) + affinityBoost - dismissedPenalty;
        if (eBuf.length < eCap || eScore > eBuf[eBuf.length - 1].denseScore) {
          pushTopK(
            eBuf,
            {
              library: mat.library,
              passageId: m.passageId,
              bookId: m.bookId,
              workId: m.workId,
              source: m.source,
              text: m.text,
              translation: m.translation,
              denseScore: eScore,
              provenance,
            },
            eCap,
            eScore,
            rawHitScore
          );
        }
      }
    }
  }

  const topScripturePool = hasEssenceLenses
    ? mergeUnionPools(scriptureHits, scriptureEssenceHits, 14, 14)
    : scriptureHits;
  const topNonScripturePool = hasEssenceLenses
    ? mergeUnionPools(nonScriptureHits, nonScriptureEssenceHits, 18, 18)
    : nonScriptureHits;

  const pool: RawHit[] = [...topScripturePool, ...topNonScripturePool];
  const hitById = new Map<string, RawHit>();
  for (const hit of pool) {
    hitById.set(`${hit.library}:${hit.passageId}`, hit);
  }

  const pastEntriesPromise = findPastEntriesWithLocalFallback(
    personalQ,
    personalSubFacets,
    personalModelId,
    localFacets,
    dual.fellBackToLocalLibrary,
    dual.libraryVectors,
    signal
  );

  let highlightEchoes = searchHighlightMatrix(personalQ, hlMatrix, null, 2, personalSubFacets);
  if (
    highlightEchoes.length === 0 &&
    hlMatrix.count === 0 &&
    !isVoyage4SharedSpace(personalModelId) &&
    dual.fellBackToLocalLibrary &&
    dual.libraryVectors[0]
  ) {
    const localHl = await loadHighlightVectors(DEFAULT_LOCAL_EMBEDDING_MODEL);
    highlightEchoes = searchHighlightMatrix(
      dual.libraryVectors[0],
      localHl.matrix,
      null,
      2,
      subFacetVecs
    );
  }

  // Stage 2A (Optional BYOK): ID-Only Librarian Selection (zero prose)
  if (
    pool.length > 0 &&
    !isOffline &&
    !signal?.aborted &&
    isOpenRouterEnabledForFeature('librarianSelection', 'journal')
  ) {
    try {
      const librarianSlice = [
        ...topScripturePool.slice(0, 18),
        ...topNonScripturePool.slice(0, 22),
      ];
      const selectedIds = await selectEchoesViaOpenRouterLibrarian(
        trimmed,
        librarianSlice.map((h) => ({
          id: `${h.library}:${h.passageId}`,
          library: h.library,
          source: h.source,
          text: h.text,
        })),
        { maxSelect: 6, contextKind: 'journal', signal }
      );
      if (signal?.aborted) return null;

      if (selectedIds !== null) {
        const pastEntries = await pastEntriesPromise;
        if (selectedIds.length === 0) {
          return annotateEchoResultWhy(trimmed, {
            scripture: [],
            voices: [],
            pastEntries,
            highlights: highlightEchoes,
          });
        }
        const { scripture, voices } = buildCardsFromLibrarianSelection(
          selectedIds,
          hitById,
          MAX_PER_CATEGORY
        );
        return annotateEchoResultWhy(trimmed, {
          scripture,
          voices,
          pastEntries,
          highlights: highlightEchoes,
        });
      }
    } catch (err) {
      if (signal?.aborted) return null;
      console.warn('[resonanceService] ID-Only Librarian fallback to reranker:', err);
    }
  }

  if (signal?.aborted) return null;

  // Stage 2B: Neural reranking
  const localRerankerInstalled = useOfflineEngineStore.getState().groups.reranker.ready;
  const poolInputs = pool.map((hit) => ({
    id: `${hit.library}:${hit.passageId}`,
    text: hit.text,
    source: hit.source,
  }));

  const rerankScores = await rerankCandidatePool(
    trimmed,
    poolInputs,
    localRerankerInstalled,
    { signal }
  );
  if (signal?.aborted) return null;

  let usedCloudReranker = false;
  const candidates: FusionCandidate[] = pool.map((hit) => {
    const id = `${hit.library}:${hit.passageId}`;
    const scored = rerankScores.get(id);
    if (scored?.source === 'cloud') usedCloudReranker = true;
    return {
      id,
      workId: hit.workId,
      library: hit.library,
      bibleBook: hit.library === 'scripture' ? extractBibleBookKey(hit.source) : null,
      denseScore: hit.denseScore,
      rerankProb: scored?.prob ?? null,
      rerankLogit: scored?.logit ?? null,
    };
  });

  // Stage 3: Fixed Per-Library Z-Score Fusion
  const fused = perLibraryZScoreFuse(candidates, {
    alpha: usedCloudReranker ? 0.40 : OFFLINE_ENGINE_MANIFEST.fusionAlpha,
    silenceThreshold: OFFLINE_ENGINE_MANIFEST.silenceThreshold,
    perWorkCap: OFFLINE_ENGINE_MANIFEST.perWorkCap,
    topK: 6,
  });

  const pastEntries = await pastEntriesPromise;

  if (fused.silent) {
    return annotateEchoResultWhy(trimmed, {
      scripture: [],
      voices: [],
      pastEntries,
      highlights: highlightEchoes,
    });
  }

  const scripture: ResonanceCard[] = [];
  const voices: ResonanceCard[] = [];

  for (const item of fused.results) {
    const hit = hitById.get(item.id);
    if (!hit) continue;
    const card: ResonanceCard = {
      passageId: hit.passageId,
      bookId: hit.bookId,
      text: hit.text,
      source: hit.source,
      translation: hit.translation,
      similarity: item.rerankProb ?? hit.denseScore,
      kind: hit.library === 'scripture' ? 'scripture' : 'voice',
      provenance: hit.provenance ?? null,
    };
    if (card.kind === 'scripture' && scripture.length < MAX_PER_CATEGORY) {
      scripture.push(card);
    } else if (card.kind === 'voice' && voices.length < MAX_PER_CATEGORY) {
      voices.push(card);
    }
  }

  return annotateEchoResultWhy(trimmed, {
    scripture,
    voices,
    pastEntries,
    highlights: highlightEchoes,
  });
}

/**
 * Find resonant Scripture, Church Voices, Personal Library passages, Past
 * Journal entries, and Your Other Highlights/Notes for a passage currently
 * being read in ReadingView.
 */
export async function findPassageEchoes(
  passageText: string,
  sourceRef: string,
  options?: { bookId?: string; excludePassageId?: number | null; signal?: AbortSignal }
): Promise<ResonanceResult | null> {
  const signal = options?.signal;
  if (signal?.aborted) return null;
  const cleaned = passageText.trim();
  if (cleaned.length < MIN_TEXT_LENGTH) return null;

  const isOffline = useNetworkStore.getState().isOffline;
  const canonicalRecallEnabled =
    !isOffline && isOpenRouterEnabledForFeature('canonicalRecall', 'journal');
  const embeddingReady = await ensureEmbeddingReady('journal');
  if (signal?.aborted) return null;
  if (!embeddingReady && !canonicalRecallEnabled) return null;

  const dismissedPenalties = await loadDismissedEchoPenalties();
  const facets = splitJournalQueryFacets(cleaned.slice(0, 1400), 4);

  if (canonicalRecallEnabled) {
    try {
      const preLib = await loadEffectiveLibraryMatrices();
      const installedWorks = getInstalledCanonicalWorks(preLib.matrices);
      const [recallRes, dualBatch] = await Promise.all([
        recallCanonicalEchoesViaOpenRouter(cleaned.slice(0, 1400), installedWorks, {
          contextKind: 'passage',
          excludeSource: sourceRef,
          signal,
        }).catch((err) => {
          if (!signal?.aborted) {
            console.warn('[resonanceService] Reader Canonical Recall fallback:', err);
          }
          return null;
        }),
        embeddingReady
          ? resolveDualSpaceBatch(facets, 'journal').catch(() => null)
          : Promise.resolve(null),
      ]);
      if (signal?.aborted) return null;

      const matrices = dualBatch?.libraryMatrices ?? preLib.matrices;
      const libQueryVec = dualBatch?.libraryVectors[0] ?? null;

      const personalModelId = dualBatch?.primaryModelId ?? getActiveEmbeddingModelId('search');
      const personalQueryVec = dualBatch?.primaryVectors[0] ?? null;
      const personalSubFacetVecs: Float32Array[] = [];
      if (dualBatch && personalQueryVec) {
        for (let i = 1; i < dualBatch.primaryVectors.length; i++) {
          const v = dualBatch.primaryVectors[i];
          if (v && v.length === personalQueryVec.length) personalSubFacetVecs.push(v);
        }
      }
      const hlBundle = await loadHighlightVectors(personalModelId);

      if (recallRes && (recallRes.bibleRefs.length > 0 || recallRes.witnessTargets.length > 0)) {
        const [rawScripture, rawVoices, primaryPastEntries] = await Promise.all([
          resolveCanonicalBibleRefs(recallRes.bibleRefs, matrices, libQueryVec, {
            maxCards: 4,
            excludePassageId: options?.excludePassageId ?? null,
            excludeBookId: options?.bookId ?? null,
          }),
          resolveCanonicalWitnessTargets(recallRes.witnessTargets, matrices, libQueryVec, {
            maxCards: 4,
            excludePassageId: options?.excludePassageId ?? null,
            signal,
          }),
          personalQueryVec
            ? findResonantPastEntries(
                personalQueryVec,
                null,
                personalSubFacetVecs,
                personalModelId,
                signal
              )
            : Promise.resolve([]),
        ]);
        if (signal?.aborted) return null;

        const scripture = rawScripture.filter(
          (c) => !isCandidateDismissed(dismissedPenalties, c.passageId, c.source)
        );
        const voices = rawVoices.filter(
          (c) => !isCandidateDismissed(dismissedPenalties, c.passageId, c.source)
        );

        let pastEntries = primaryPastEntries;
        let highlights = personalQueryVec
          ? searchHighlightMatrix(personalQueryVec, hlBundle.matrix, null, 3, personalSubFacetVecs)
          : [];

        if (
          !isVoyage4SharedSpace(personalModelId) &&
          (pastEntries.length === 0 || highlights.length === 0) &&
          isLocalEmbedderAvailable()
        ) {
          const localVecs =
            dualBatch?.fellBackToLocalLibrary && dualBatch.libraryVectors[0]
              ? dualBatch.libraryVectors
              : await embedQueriesBatchLocalOnly(facets);
          const localQ = localVecs[0] ?? null;
          if (localQ && !signal?.aborted) {
            const localSubs = localVecs
              .slice(1)
              .filter((v): v is Float32Array => v !== null && v.length === localQ.length);
            if (pastEntries.length === 0) {
              pastEntries = await findResonantPastEntries(
                localQ,
                null,
                localSubs,
                DEFAULT_LOCAL_EMBEDDING_MODEL,
                signal
              );
            }
            if (highlights.length === 0) {
              const localHl = await loadHighlightVectors(DEFAULT_LOCAL_EMBEDDING_MODEL);
              highlights = searchHighlightMatrix(localQ, localHl.matrix, null, 3, localSubs);
            }
          }
        }

        if (scripture.length > 0 || voices.length > 0) {
          return annotateEchoResultWhy(cleaned, { scripture, voices, pastEntries, highlights });
        }
      }
    } catch (err) {
      if (signal?.aborted) return null;
      console.warn('[resonanceService] Reader Canonical Recall error, falling back:', err);
    }
  }

  if (signal?.aborted || !embeddingReady) return null;

  const dual = await resolveDualSpaceBatch(facets, 'journal');
  if (signal?.aborted) return null;
  const matrices = dual.libraryMatrices;
  const libQueryVec = dual.libraryVectors[0];
  const personalQueryVec = dual.primaryVectors[0];
  if (!libQueryVec && !personalQueryVec) return null;

  const queryVec = libQueryVec ?? personalQueryVec!;
  const subFacetVecs: Float32Array[] = [];
  for (let i = 1; i < dual.libraryVectors.length; i++) {
    const v = dual.libraryVectors[i];
    if (v && v.length === queryVec.length) subFacetVecs.push(v);
  }

  const personalModelId = personalQueryVec ? dual.primaryModelId : dual.libraryModelId;
  const personalQ = personalQueryVec ?? queryVec;
  const personalSubFacets: Float32Array[] = [];
  const personalSrc = personalQueryVec ? dual.primaryVectors : dual.libraryVectors;
  for (let i = 1; i < personalSrc.length; i++) {
    const v = personalSrc[i];
    if (v && v.length === personalQ.length) personalSubFacets.push(v);
  }

  const { matrix: hlMatrix } = await loadHighlightVectors(personalModelId);

  const scriptureHits: RawHit[] = [];
  const voiceHits: RawHit[] = [];
  const scriptureCap = 15;
  const voiceCap = 20;
  const hasSubFacets = subFacetVecs.length > 0;
  const hasDismissed =
    dismissedPenalties.passageIds.size > 0 || dismissedPenalties.sources.size > 0;
  const getBookPenalty = createDismissedPenaltyLookup(dismissedPenalties);
  let scannedCount = 0;

  for (const mat of matrices) {
    if (signal?.aborted) return null;
    const dim = mat.dim;
    if (dim !== queryVec.length) continue;
    const isScripture = mat.library === 'scripture';
    const targetBuf = isScripture ? scriptureHits : voiceHits;
    const targetCap = isScripture ? scriptureCap : voiceCap;
    const vectors = mat.vectors;
    const scales = mat.scales;
    const meta = mat.meta;

    for (let i = 0; i < mat.count; i++) {
      if ((++scannedCount & 2047) === 0) {
        if (signal?.aborted) return null;
        await yieldToUi();
        if (signal?.aborted) return null;
      }

      const offset = i * dim;
      const scale = scales[i];
      const fullSim = dotProductFloat32Int8(queryVec, vectors, offset, scale, dim);
      const floor = targetBuf.length >= targetCap ? targetBuf[targetBuf.length - 1].denseScore : 0.24;
      let sim = fullSim;
      if (hasSubFacets) {
        if (0.65 * fullSim + SUB_FACET_MAX_CONTRIB < Math.max(0.24, floor)) continue;
        let maxSub = fullSim;
        for (let f = 0; f < subFacetVecs.length; f++) {
          const s = dotProductFloat32Int8(subFacetVecs[f], vectors, offset, scale, dim);
          if (s > maxSub) maxSub = s;
        }
        sim = 0.65 * fullSim + 0.35 * maxSub;
      }
      if (sim < 0.24) continue;

      const m = meta[i];
      if (options?.excludePassageId != null && m.passageId === options.excludePassageId) {
        continue;
      }
      const sameBook = options?.bookId && m.bookId === options.bookId;
      if (sameBook && sim > 0.96) continue;
      if (hasDismissed && isCandidateDismissed(dismissedPenalties, m.passageId, m.source, m.sourceBase)) {
        continue;
      }

      const penalty = getBookPenalty(m.bookId, m.source, m.bookIdLower, m.canonicalBook);
      const denseScore = (sameBook ? sim - 0.04 : sim) - penalty;
      if (targetBuf.length >= targetCap && denseScore <= targetBuf[targetBuf.length - 1].denseScore) {
        continue;
      }

      pushTopK(
        targetBuf,
        {
          library: mat.library,
          passageId: m.passageId,
          bookId: m.bookId,
          workId: m.workId,
          source: m.source,
          text: m.text,
          translation: m.translation,
          denseScore,
        },
        targetCap,
        denseScore,
        rawHitScore
      );
    }
  }

  const pastEntriesPromise = findPastEntriesWithLocalFallback(
    personalQ,
    personalSubFacets,
    personalModelId,
    facets,
    dual.fellBackToLocalLibrary,
    dual.libraryVectors,
    signal
  );

  let highlights = searchHighlightMatrix(personalQ, hlMatrix, null, 3, personalSubFacets);
  if (
    highlights.length === 0 &&
    hlMatrix.count === 0 &&
    !isVoyage4SharedSpace(personalModelId) &&
    dual.fellBackToLocalLibrary &&
    dual.libraryVectors[0]
  ) {
    const localHl = await loadHighlightVectors(DEFAULT_LOCAL_EMBEDDING_MODEL);
    highlights = searchHighlightMatrix(
      dual.libraryVectors[0],
      localHl.matrix,
      null,
      3,
      subFacetVecs
    );
  }

  const candidatePool = [...scriptureHits, ...voiceHits];
  const hitById = new Map<string, RawHit>();
  for (const h of candidatePool) {
    hitById.set(`${h.library}:${h.passageId}`, h);
  }

  // Stage 2A (Optional BYOK): ID-Only Librarian selection
  if (
    candidatePool.length > 0 &&
    !isOffline &&
    !signal?.aborted &&
    isOpenRouterEnabledForFeature('librarianSelection', 'journal')
  ) {
    try {
      const selectedIds = await selectEchoesViaOpenRouterLibrarian(
        cleaned.slice(0, 1400),
        candidatePool.map((h) => ({
          id: `${h.library}:${h.passageId}`,
          library: h.library,
          source: h.source,
          text: h.text,
        })),
        { maxSelect: 8, contextKind: 'passage', signal }
      );
      if (signal?.aborted) return null;
      if (selectedIds && selectedIds.length > 0) {
        const { scripture, voices } = buildCardsFromLibrarianSelection(
          selectedIds,
          hitById,
          4
        );
        const pastEntries = await pastEntriesPromise;
        return annotateEchoResultWhy(cleaned, { scripture, voices, pastEntries, highlights });
      }
    } catch (err) {
      if (signal?.aborted) return null;
      console.warn('[resonanceService] Reader Librarian fallback to reranker:', err);
    }
  }

  if (signal?.aborted) return null;

  // Stage 2B: neural reranking + fixed fusion
  const localRerankerInstalled = useOfflineEngineStore.getState().groups.reranker.ready;
  if (candidatePool.length > 0) {
    const rerankScores = await rerankCandidatePool(
      cleaned.slice(0, 1000),
      candidatePool.map((h) => ({
        id: `${h.library}:${h.passageId}`,
        text: h.text,
        source: h.source,
      })),
      localRerankerInstalled,
      { signal }
    );
    if (signal?.aborted) return null;

    if (rerankScores.size > 0) {
      let usedCloud = false;
      const fusionInputs: FusionCandidate[] = candidatePool.map((h) => {
        const id = `${h.library}:${h.passageId}`;
        const sc = rerankScores.get(id);
        if (sc?.source === 'cloud') usedCloud = true;
        return {
          id,
          workId: h.workId,
          library: h.library,
          bibleBook: h.library === 'scripture' ? extractBibleBookKey(h.source) : null,
          denseScore: h.denseScore,
          rerankProb: sc?.prob ?? null,
          rerankLogit: sc?.logit ?? null,
        };
      });
      const fused = perLibraryZScoreFuse(fusionInputs, {
        alpha: usedCloud ? 0.40 : OFFLINE_ENGINE_MANIFEST.fusionAlpha,
        silenceThreshold: 0.03,
        perWorkCap: 2,
        topK: 8,
      });
      if (!fused.silent && fused.results.length > 0) {
        const scripture: ResonanceCard[] = [];
        const voices: ResonanceCard[] = [];
        for (const item of fused.results) {
          const h = hitById.get(item.id);
          if (!h) continue;
          const card: ResonanceCard = {
            passageId: h.passageId,
            bookId: h.bookId,
            text: h.text,
            source: h.source,
            translation: h.translation,
            similarity: item.rerankProb ?? h.denseScore,
            kind: h.library === 'scripture' ? 'scripture' : 'voice',
          };
          if (card.kind === 'scripture' && scripture.length < 4) scripture.push(card);
          else if (card.kind === 'voice' && voices.length < 4) voices.push(card);
        }
        const pastEntries = await pastEntriesPromise;
        return annotateEchoResultWhy(cleaned, { scripture, voices, pastEntries, highlights });
      }
    }
  }

  // Fallback: per-Bible-book cap (1) on Scripture and per-work cap (2) on Voices
  const scripture: ResonanceCard[] = [];
  const bibleBookCounts = new Map<string, number>();
  for (const h of scriptureHits) {
    const bKey = extractBibleBookKey(h.source);
    if (bKey) {
      const c = bibleBookCounts.get(bKey) ?? 0;
      if (c >= 1) continue;
      bibleBookCounts.set(bKey, c + 1);
    }
    scripture.push({
      passageId: h.passageId,
      bookId: h.bookId,
      text: h.text,
      source: h.source,
      translation: h.translation,
      similarity: h.denseScore,
      kind: 'scripture',
    });
    if (scripture.length >= 4) break;
  }

  const voices: ResonanceCard[] = [];
  const workCounts = new Map<string, number>();
  for (const h of voiceHits) {
    const count = workCounts.get(h.workId) ?? 0;
    if (count >= 2) continue;
    workCounts.set(h.workId, count + 1);
    voices.push({
      passageId: h.passageId,
      bookId: h.bookId,
      text: h.text,
      source: h.source,
      translation: h.translation,
      similarity: h.denseScore,
      kind: 'voice',
    });
    if (voices.length >= 4) break;
  }

  const pastEntries = await pastEntriesPromise;
  return annotateEchoResultWhy(cleaned, { scripture, voices, pastEntries, highlights });
}
