/**
 * Offline SQLite concordance adapter for mobile Patterns.
 *
 * Queries local SQLite tables (Migration v1 + v2 + v3 Personal Library & 512d
 * int8 passage_vectors) and delegates all concordance calculations to the pure
 * shared engine in `@resonance/core`. Zero network calls — 100% private and
 * instant on-device.
 */

import {
  VOYAGE4_SHARED_SPACE_MODELS,
  buildBookBridgesFromData,
  buildConcordanceDayDetail,
  buildConcordanceSummary,
  classifyLiteratureGroup,
  decodeStoredVector,
  dotProductFloat32Int8,
  isVoyage4SharedSpace,
  LITERATURE_SHELF_GROUPS,
  normalizePatternDate,
  parseBibleBookName,
  resolveTimeframeWindow,
  shiftDateDays,
  type BookBridgeResult,
  type CandidateBookPassage,
  type ConcordanceRawInput,
  type CrossRefBridgePair,
  type InstalledVoiceBookInfo,
  type PatternDayDetail,
  type PatternFeedbackInput,
  type PatternTimeframe,
  type PatternsSummary,
  type VectorBridgeHit,
} from '@resonance/core';
import { getDatabase } from '../db/database';
import { getCrossReferencesBatch } from '../db/queries/readingQueries';
import { getActiveEmbeddingModelId } from '../openrouter/openrouterStore';

function inWindow(date: string | null, start: string, end: string): boolean {
  return Boolean(date && date >= start && date <= end);
}

async function safeAll<T>(sql: string, params: Array<string | number | null> = []): Promise<T[]> {
  const db = getDatabase();
  if (!db) return [];
  try {
    return await db.getAllAsync<T>(sql, params);
  } catch {
    return [];
  }
}

async function loadInstalledVoices(): Promise<InstalledVoiceBookInfo[]> {
  // Migration v3 adds personal_books(include_in_resonance); fall back cleanly on older DBs.
  let rows = await safeAll<{
    id: string;
    title: string | null;
    author: string | null;
    era: string | null;
    package_id: string | null;
    source: string | null;
    include_in_resonance: number | null;
  }>(
    `SELECT b.id, b.title, b.author, b.era, b.package_id, b.source, pb.include_in_resonance
     FROM books b
     LEFT JOIN personal_books pb ON pb.book_id = b.id
     WHERE b.type = 'voice'
     ORDER BY COALESCE(b.author, b.title, b.id);`,
  );

  if (rows.length === 0) {
    const legacyRows = await safeAll<{
      id: string;
      title: string | null;
      author: string | null;
      era: string | null;
      package_id: string | null;
      source: string | null;
    }>(
      `SELECT id, title, author, era, package_id, source
       FROM books
       WHERE type = 'voice'
       ORDER BY COALESCE(author, title, id);`,
    );
    rows = legacyRows.map((r) => ({ ...r, include_in_resonance: null }));
  }

  return rows
    .filter((r) => r.include_in_resonance !== 0)
    .map((r) => ({
      id: r.id,
      title: r.title,
      author: r.author,
      era: r.era,
      packageId: r.package_id,
      source: r.source,
    }));
}

async function loadLocalRaw(
  start: string,
  end: string,
  installedVoices: InstalledVoiceBookInfo[],
): Promise<ConcordanceRawInput> {
  const startMs = new Date(`${start}T00:00:00`).getTime();
  const endMs = new Date(`${end}T23:59:59.999`).getTime();
  const safeStartMs = Number.isFinite(startMs) ? startMs - 24 * 60 * 60 * 1000 : 0;
  const safeEndMs = Number.isFinite(endMs) ? endMs + 24 * 60 * 60 * 1000 : Date.now() + 86_400_000;

  const [journalRows, readingRows, highlightRows, bookmarkRows, eventRows, nodeRows, edgeRows, snapshotRows] =
    await Promise.all([
      safeAll<{ id: string; text: string | null; created_at: number; updated_at: number; parent_date: string | null }>(
        `SELECT id, text, created_at, updated_at, parent_date
         FROM journal_segments
         WHERE deleted_at IS NULL
           AND segment_type = 'text'
           AND text IS NOT NULL
           AND length(trim(text)) > 0
           AND COALESCE(parent_date, date(created_at / 1000, 'unixepoch', 'localtime')) BETWEEN ? AND ?
         ORDER BY COALESCE(parent_date, date(created_at / 1000, 'unixepoch', 'localtime')) DESC, created_at DESC
         LIMIT 500;`,
        [start, end],
      ),
      safeAll<{ id: string; book_id: string; chapter: number; verse_ref: string; created_at: number }>(
        `SELECT id, book_id, chapter, verse_ref, created_at
         FROM reading_events
         WHERE created_at BETWEEN ? AND ?
         ORDER BY created_at DESC
         LIMIT 1000;`,
        [safeStartMs, safeEndMs],
      ),
      safeAll<{
        id: string;
        verse_ref: string;
        color: string | null;
        selected_text?: string | null;
        note_text?: string | null;
        note_updated_at?: number | null;
        created_at: number;
        updated_at?: number | null;
      }>(
        `SELECT * FROM highlights
         WHERE created_at BETWEEN ? AND ?
            OR COALESCE(note_updated_at, updated_at, created_at) BETWEEN ? AND ?
         ORDER BY created_at DESC
         LIMIT 1000;`,
        [safeStartMs, safeEndMs, safeStartMs, safeEndMs],
      ),
      safeAll<{ id: string; verse_ref: string; label: string | null; created_at: number }>(
        `SELECT id, verse_ref, label, created_at
         FROM bookmarks
         WHERE created_at BETWEEN ? AND ?
         ORDER BY created_at DESC
         LIMIT 500;`,
        [safeStartMs, safeEndMs],
      ),
      safeAll<{ id: string; event_type: string; created_at: number }>(
        `SELECT id, event_type, created_at
         FROM resonance_events
         WHERE created_at BETWEEN ? AND ?
         ORDER BY created_at DESC
         LIMIT 400;`,
        [safeStartMs, safeEndMs],
      ),
      safeAll<{
        id: string;
        node_type: string;
        source_table: string;
        source_id: string;
        title: string | null;
        body_text: string | null;
        created_at: number;
        updated_at: number;
      }>(
        `SELECT id, node_type, source_table, source_id, title, body_text, created_at, updated_at
         FROM resonance_nodes
         WHERE status = 'active'
         ORDER BY updated_at DESC
         LIMIT 600;`,
      ),
      safeAll<{
        id: string;
        source_node_id: string;
        target_kind: string;
        target_source: string | null;
        target_id: string;
        target_ref: string | null;
        score: number;
        confidence: number;
        state: string;
        evidence: string;
        first_seen_at: number;
        last_seen_at: number;
        metadata: string;
      }>(
        `SELECT * FROM resonance_edges
         WHERE state IN ('candidate', 'active', 'reinforced')
           AND (last_seen_at IS NULL OR last_seen_at = 0 OR last_seen_at BETWEEN ? AND ?)
         ORDER BY last_seen_at DESC
         LIMIT 400;`,
        [safeStartMs, safeEndMs],
      ),
      safeAll<{
        id: string;
        label: string;
        summary: string | null;
        confidence: number;
        evidence: string;
        valid_from: number;
        expires_at: number | null;
      }>(
        `SELECT id, label, summary, confidence, evidence, valid_from, expires_at
         FROM theme_snapshots
         WHERE status = 'active'
         ORDER BY created_at DESC
         LIMIT 20;`,
      ),
    ]);

  return {
    journal: journalRows
      .filter((r) => {
        const entryDate = r.parent_date ?? normalizePatternDate(r.created_at);
        return inWindow(entryDate, start, end);
      })
      .map((r) => ({
        id: r.id,
        text: r.text ?? '',
        created_at: r.parent_date ? new Date(`${r.parent_date}T12:00:00`).getTime() : r.created_at,
        updated_at: r.updated_at,
      })),
    reading: readingRows.filter((r) => inWindow(normalizePatternDate(r.created_at), start, end)),
    highlights: highlightRows.filter(
      (h) =>
        inWindow(normalizePatternDate(h.created_at), start, end) ||
        inWindow(normalizePatternDate(h.note_updated_at ?? h.updated_at), start, end),
    ),
    bookmarks: bookmarkRows.filter((b) => inWindow(normalizePatternDate(b.created_at), start, end)),
    events: eventRows.filter((e) => inWindow(normalizePatternDate(e.created_at), start, end)),
    nodes: nodeRows,
    edges: edgeRows.filter(
      (e) => inWindow(normalizePatternDate(e.last_seen_at), start, end) || !e.last_seen_at,
    ),
    snapshots: snapshotRows,
    installedVoices,
  };
}

/**
 * Score a single book's `passage_vectors` against recent `journal_segment_vectors`
 * (including text, voice, photo, and video diary memories) within one consistent
 * vector space (active cloud model such as `google/gemini-embedding-2` first,
 * falling back cleanly to local `voyage-4-nano` 512d).
 * Returns [] cleanly when vectors haven't been embedded yet so lexical/cross-ref
 * bridges take over seamlessly.
 */
function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function computeBookVectorBridges(
  bookIds: string[],
  bookPassages: CandidateBookPassage[],
  start: string,
  end: string,
  signal?: AbortSignal,
): Promise<VectorBridgeHit[]> {
  if (signal?.aborted || bookIds.length === 0 || bookPassages.length === 0) return [];

  const activeModel = getActiveEmbeddingModelId('search');
  const candidateSpaces: string[][] = isVoyage4SharedSpace(activeModel)
    ? [[...VOYAGE4_SHARED_SPACE_MODELS]]
    : [[activeModel], [...VOYAGE4_SHARED_SPACE_MODELS]];

  const bookPlaceholders = bookIds.map(() => '?').join(', ');

  let queries: Array<{ vec: Float32Array; date: string; text: string }> = [];
  let pvRows: Array<{
    passage_id: number;
    dim: number;
    scale: number;
    vector_int8: Uint8Array;
  }> = [];

  for (const modelIds of candidateSpaces) {
    const modelPlaceholders = modelIds.map(() => '?').join(', ');
    const journalVecRows = await safeAll<{
      segment_id: string;
      dim: number | null;
      scale: number | null;
      vector_int8: Uint8Array | null;
      vector_blob: Uint8Array | null;
      text: string | null;
      created_at: number;
    }>(
      `SELECT jsv.segment_id, jsv.dim, jsv.scale, jsv.vector_int8, jsv.vector_blob,
              js.text, js.created_at, js.parent_date
       FROM journal_segment_vectors jsv
       JOIN journal_segments js ON js.id = jsv.segment_id
       WHERE js.deleted_at IS NULL
         AND js.segment_type IN ('text', 'voice', 'photo', 'video')
         AND jsv.model_id IN (${modelPlaceholders})
         AND (jsv.vector_int8 IS NOT NULL OR jsv.vector_blob IS NOT NULL)
         AND COALESCE(js.parent_date, date(js.created_at / 1000, 'unixepoch', 'localtime')) BETWEEN ? AND ?
       ORDER BY js.created_at DESC
       LIMIT 30;`,
      [...modelIds, start, end],
    );

    const decodedQueries = journalVecRows
      .filter((r) => {
        const dt = (r as { parent_date?: string | null }).parent_date ?? normalizePatternDate(r.created_at);
        return inWindow(dt, start, end);
      })
      .map((r) => {
        const vec = decodeStoredVector(r);
        const dt = (r as { parent_date?: string | null }).parent_date ?? normalizePatternDate(r.created_at);
        return vec
          ? {
              vec,
              date: dt,
              text: r.text ?? '',
            }
          : null;
      })
      .filter(
        (q): q is { vec: Float32Array; date: string; text: string } =>
          q !== null && q.vec.length > 0 && q.text.trim().length >= 12,
      );

    if (decodedQueries.length === 0) continue;

    const candidatePvRows = await safeAll<{
      passage_id: number;
      dim: number;
      scale: number;
      vector_int8: Uint8Array;
    }>(
      `SELECT passage_id, dim, scale, vector_int8
       FROM passage_vectors
       WHERE book_id IN (${bookPlaceholders})
         AND model_id IN (${modelPlaceholders})
       LIMIT 600;`,
      [...bookIds, ...modelIds],
    );

    if (candidatePvRows.length > 0) {
      queries = decodedQueries;
      pvRows = candidatePvRows;
      break;
    }
  }

  if (queries.length === 0 || pvRows.length === 0) return [];

  const passageById = new Map<number, CandidateBookPassage>();
  for (const p of bookPassages) passageById.set(p.id, p);

  const hits: VectorBridgeHit[] = [];
  let iter = 0;
  for (const pv of pvRows) {
    if ((++iter & 63) === 0) {
      if (signal?.aborted) return [];
      await yieldToUi();
      if (signal?.aborted) return [];
    }
    const passage = passageById.get(pv.passage_id);
    if (!passage || !pv.vector_int8 || pv.dim <= 0) continue;
    const rawBytes =
      pv.vector_int8 instanceof Uint8Array
        ? pv.vector_int8
        : new Uint8Array(pv.vector_int8 as unknown as ArrayBuffer);
    const int8 = new Int8Array(
      rawBytes.buffer,
      rawBytes.byteOffset,
      rawBytes.byteLength,
    );
    if (int8.length < pv.dim) continue;

    let bestScore = -1;
    let bestQuery = queries[0];
    for (const q of queries) {
      if (q.vec.length !== pv.dim) continue;
      const sim = dotProductFloat32Int8(q.vec, int8, 0, pv.scale, pv.dim);
      if (sim > bestScore) {
        bestScore = sim;
        bestQuery = q;
      }
    }

    if (bestScore >= 0.28) {
      hits.push({
        passage,
        score: bestScore,
        journalDate: bestQuery.date,
        journalExcerpt: bestQuery.text,
      });
    }
  }

  return hits.sort((a, b) => b.score - a.score).slice(0, 3);
}

function sliceRawByWindow(
  raw: ConcordanceRawInput,
  start: string,
  end: string,
): ConcordanceRawInput {
  return {
    journal: raw.journal.filter((r) => inWindow(normalizePatternDate(r.created_at), start, end)),
    reading: raw.reading.filter((r) => inWindow(normalizePatternDate(r.created_at), start, end)),
    highlights: raw.highlights.filter(
      (h) =>
        inWindow(normalizePatternDate(h.created_at), start, end) ||
        inWindow(normalizePatternDate(h.note_updated_at ?? h.updated_at), start, end),
    ),
    bookmarks: raw.bookmarks.filter((b) => inWindow(normalizePatternDate(b.created_at), start, end)),
    events: raw.events.filter((e) => inWindow(normalizePatternDate(e.created_at), start, end)),
    nodes: raw.nodes,
    edges: raw.edges.filter(
      (e) => inWindow(normalizePatternDate(e.last_seen_at), start, end) || !e.last_seen_at,
    ),
    snapshots: raw.snapshots,
    installedVoices: raw.installedVoices,
  };
}

export async function getOfflinePatternsSummary(
  start: string,
  end: string,
  timeframe: PatternTimeframe = '30d',
): Promise<PatternsSummary> {
  const installedVoices = await loadInstalledVoices();
  const tfWindow = resolveTimeframeWindow(timeframe);
  const unionStart = start < tfWindow.start ? start : tfWindow.start;
  const unionEnd = end > tfWindow.end ? end : tfWindow.end;
  const snapshotRaw = await loadLocalRaw(unionStart, unionEnd, installedVoices);
  const calendarRaw = sliceRawByWindow(snapshotRaw, start, end);
  const timeframeRaw = sliceRawByWindow(snapshotRaw, tfWindow.start, tfWindow.end);

  return buildConcordanceSummary({
    calendarRaw,
    timeframeRaw,
    calendarWindow: { start, end },
    timeframe,
  });
}

export async function getOfflinePatternDayDetail(date: string): Promise<PatternDayDetail> {
  const installedVoices = await loadInstalledVoices();
  const contextStart = shiftDateDays(date, -30);
  const todayStr = new Date().toISOString().slice(0, 10);
  const forward = shiftDateDays(date, 7);
  const contextEnd = forward > todayStr ? todayStr : forward;
  const contextRaw = await loadLocalRaw(contextStart, contextEnd, installedVoices);

  return buildConcordanceDayDetail({
    date,
    contextRaw,
    contextStart,
    contextEnd,
  });
}

export async function getOfflineBookBridges(
  kind: 'bible' | 'voice',
  id: string,
  timeframe: PatternTimeframe,
  bookId?: string,
): Promise<BookBridgeResult> {
  const installedVoices = await loadInstalledVoices();
  const tfWindow = resolveTimeframeWindow(timeframe);
  const raw = await loadLocalRaw(tfWindow.start, tfWindow.end, installedVoices);

  if (kind === 'bible') {
    const bookName = parseBibleBookName(id) ?? id;
    const slug = bookName.replace(/\s+/g, '_');
    const resolvedBookId = bookId || `WEB_${slug}`;
    const candidateBookIds = Array.from(
      new Set([resolvedBookId, `WEB_${slug}`, `web_${slug}`]),
    );
    const passageRows = await safeAll<{
      id: number;
      book_id: string;
      chapter: number | null;
      verse_start: number | null;
      text: string | null;
    }>(
      `SELECT id, book_id, chapter, verse_start, text
       FROM passages
       WHERE (book_id = ? OR book_id = ? OR lower(book_id) = ?)
         AND text IS NOT NULL
       ORDER BY chapter, verse_start
       LIMIT 600;`,
      [resolvedBookId, `WEB_${slug}`, `web_${slug.toLowerCase()}`],
    );

    const bookPassages: CandidateBookPassage[] = passageRows.map((p) => ({
      id: p.id,
      ref:
        p.verse_start != null
          ? `${bookName} ${p.chapter ?? ''}:${p.verse_start}`.trim()
          : `${bookName} ${p.chapter ?? ''}`.trim(),
      bookId: p.book_id,
      chapter: p.chapter,
      verse: p.verse_start,
      text: p.text ?? '',
    }));

    const passageByRef = new Map<string, CandidateBookPassage>();
    for (const p of bookPassages) {
      passageByRef.set(p.ref.toLowerCase().replace(/[^a-z0-9]/g, ''), p);
    }

    const crossRefPairs: CrossRefBridgePair[] = [];
    const seen = new Set<string>();
    const candidateHls = raw.highlights
      .slice(0, 30)
      .filter(
        (hl): hl is typeof hl & { verse_ref: string } =>
          Boolean(hl.verse_ref) && parseBibleBookName(hl.verse_ref) !== bookName
      );
    const xrefBatch = await getCrossReferencesBatch(
      candidateHls.map((hl) => hl.verse_ref),
    );
    for (const hl of candidateHls) {
      const targets = xrefBatch[hl.verse_ref] ?? [];
      for (const target of targets) {
        if (parseBibleBookName(target) !== bookName) continue;
        const normTarget = target.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (seen.has(normTarget)) continue;
        seen.add(normTarget);
        const match = passageByRef.get(normTarget);
        crossRefPairs.push({
          fromHighlightRef: hl.verse_ref,
          fromExcerpt: hl.note_text ?? hl.selected_text ?? null,
          targetRef: match?.ref ?? target,
          targetText: match?.text ?? null,
        });
        if (crossRefPairs.length >= 3) break;
      }
      if (crossRefPairs.length >= 3) break;
    }

    const vectorBridgeHits = await computeBookVectorBridges(
      candidateBookIds,
      bookPassages,
      tfWindow.start,
      tfWindow.end,
    );

    return buildBookBridgesFromData({
      kind: 'bible',
      id: bookName,
      bookId: resolvedBookId,
      title: bookName,
      subtitle: 'Scripture · Living Concordance',
      timeframe,
      raw,
      bookPassages,
      crossRefPairs,
      vectorBridgeHits,
    });
  }

  const voice = installedVoices.find((v) => v.id === id || v.id === bookId) ?? null;
  const resolvedBookId = voice?.id ?? bookId ?? id;
  const title = voice?.author ?? voice?.title ?? id;
  const eraGroupId = classifyLiteratureGroup(voice?.packageId, voice?.era, voice?.source);
  const eraMeta = LITERATURE_SHELF_GROUPS.find((g) => g.id === eraGroupId);
  const subtitle = [voice?.title, eraMeta?.fullLabel].filter(Boolean).join(' · ') || 'Installed Literature';

  const passageRows = await safeAll<{ id: number; book_id: string; text: string | null }>(
    `SELECT id, book_id, text
     FROM passages
     WHERE book_id = ? AND text IS NOT NULL
     ORDER BY id
     LIMIT 400;`,
    [resolvedBookId],
  );
  const bookPassages: CandidateBookPassage[] = passageRows.map((p) => ({
    id: p.id,
    ref: [voice?.author, voice?.title].filter(Boolean).join(' · ') || title,
    bookId: p.book_id,
    text: p.text ?? '',
  }));

  const vectorBridgeHits = await computeBookVectorBridges(
    [resolvedBookId],
    bookPassages,
    tfWindow.start,
    tfWindow.end,
  );

  return buildBookBridgesFromData({
    kind: 'voice',
    id: resolvedBookId,
    bookId: resolvedBookId,
    title,
    subtitle,
    timeframe,
    raw,
    bookPassages,
    vectorBridgeHits,
  });
}

export async function recordOfflinePatternFeedback(
  input: PatternFeedbackInput,
): Promise<{ ok: boolean }> {
  const db = getDatabase();
  if (!db) return { ok: false };
  const ts = Date.now();
  const evtId = `evt-${ts.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    await db.runAsync(
      `INSERT INTO resonance_events (id, event_type, source_node_id, source_type, source_id, payload, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?);`,
      [
        evtId,
        `patterns.${input.surface}.${input.action}`,
        input.sourceNodeId ?? null,
        input.surface,
        input.itemId,
        JSON.stringify(input.metadata ?? {}),
        ts,
      ],
    );
    const nextState =
      input.action === 'saved'
        ? 'reinforced'
        : input.action === 'opened'
          ? 'active'
          : 'dismissed';
    if (input.edgeId) {
      await db.runAsync(
        `UPDATE resonance_edges SET state = ?, last_seen_at = ? WHERE id = ?;`,
        [nextState, ts, input.edgeId],
      );
    }
    if (
      input.surface === 'echo' &&
      (input.action === 'dismissed' ||
        input.action === 'not_useful' ||
        input.action === 'show_less')
    ) {
      const { invalidateDismissedEchoPenalties } = await import('./resonanceService');
      invalidateDismissedEchoPenalties();
    }
    return { ok: true };
  } catch {
    return { ok: false };
  }
}
