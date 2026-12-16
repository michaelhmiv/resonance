/**
 * Online Echo Router (v2) — Pure Core Module
 *
 * Implements the empirically validated online retrieval & judging architecture
 * benchmarked on PR #145 (all calls routed through OpenRouter with strict ZDR):
 *   - Text entries (`text`): DeepSeek Flash Parallel 2-Track (Arm F3)
 *       Track A: Canonical Bible reference recall (resolved locally in SQLite)
 *       Track B: Local Voyage-4-Nano Top-30 Witness selector with JSON silence flag
 *       Merge:   Addendum A diversity caps + Hard Cap <= 3x local hub cooldown
 *   - Multimodal entries (`photo` | `video` | `voice`): Optimized Gemini Decision 2
 *       Single `/api/v1/decisions` request with raw media block (`image_url`,
 *       `input_audio`, or `file`), rubric placed once in shared `state`, Top-30
 *       candidates, and `top_score < 1.5` silence gate.
 */

export const DEEPSEEK_FLASH_MODEL = '~deepseek/deepseek-flash-latest' as const;
export const GEMINI_DECISION_2_MODEL = 'google/gemini-decision-2' as const;

export const STRICT_ZDR_PROVIDER = {
  data_collection: 'deny' as const,
  zdr: true as const,
};

export const DECISION_2_SILENCE_THRESHOLD = 1.5;
export const DEFAULT_HUB_COOLDOWN_CAP = 3;
export const DECISION_2_SHORT_CRITERIA = ['0', '1', '2', '3'] as const;

export const DECISION_2_RUBRIC_BLOCK = [
  'SCORING RUBRIC (0-3):',
  '0 = Unrelated or shallow literal-keyword trap whose tone contradicts the writer',
  '1 = Loose topical overlap without real emotional or spiritual resonance',
  '2 = Genuine thematic or pastoral echo fitting the writer\'s situation',
  '3 = Deep, piercing resonance with the writer\'s exact posture, metaphor, and spiritual need',
].join('\n');

export type JournalSegmentKind = 'text' | 'voice' | 'photo' | 'video';
export type OnlineEchoRoute = 'deepseek-f3' | 'decision2-multimodal';

export interface EchoCandidate {
  id: string;
  source: 'bible' | 'witness' | 'personal';
  workId: string;
  ref?: string | null;
  bibleBook?: string | null;
  text: string;
  localScore: number;
}

export type MultimodalAttachment =
  | { kind: 'image'; dataUrl: string }
  | { kind: 'audio'; base64Data: string; format: 'wav' | 'mp3' | 'm4a' | 'ogg' }
  | { kind: 'pdf'; filename: string; dataUrl: string };

export interface MultimodalEntryInput {
  captionOrTranscript?: string;
  attachments: MultimodalAttachment[];
}

export function selectOnlineEchoRoute(segmentType: JournalSegmentKind): OnlineEchoRoute {
  return segmentType === 'text' ? 'deepseek-f3' : 'decision2-multimodal';
}

function collapseWhitespace(text: string, maxLen: number): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

/**
 * Track A (DeepSeek F3): Canonical Bible reference recall + silence check.
 */
export function buildDeepSeekCanonicalRequest(journalText: string, installedWorkIds: string[] = []) {
  const catalogBlock = installedWorkIds.length
    ? `\n\nINSTALLED CLASSIC WORKS CATALOG:\n${installedWorkIds.slice(0, 120).map((w) => `- ${w}`).join('\n')}`
    : '';

  const systemPrompt = [
    'You are a deeply learned, restrained spiritual librarian with encyclopedic knowledge of',
    'Christian Scripture (66-book Protestant canon) and classic Christian literature.',
    'Given a personal journal entry, identify passages that resonate with the DEEP HUMAN ESSENCE,',
    'METAPHOR, EMOTIONAL POSTURE, and SPIRITUAL NEED beneath the surface words.',
    'STRICT RULES:',
    '1. If the entry is purely mundane logistics (groceries, errands, flights, receipts, tech notes,',
    '   recipes, scheduling) with no emotional or spiritual weight, return {"silent": true, "bible_refs": [], "witness_targets": []}.',
    '2. NEVER pick shallow literal-keyword matches whose tone or posture contradicts the writer.',
    '3. For Scripture, return up to 5 specific, real chapter-and-verse references from DIFFERENT Bible books (max 1 per book).',
    '4. Return STRICTLY valid JSON (no prose): {"silent": false, "bible_refs": ["Book Chapter:Start-End", ...], "witness_targets": [{"work_id": "...", "theme_query": "..."}]}',
  ].join('\n') + catalogBlock;

  return {
    model: DEEPSEEK_FLASH_MODEL,
    temperature: 0.1,
    reasoning: { enabled: false },
    response_format: { type: 'json_object' as const },
    usage: { include: true },
    provider: STRICT_ZDR_PROVIDER,
    messages: [
      { role: 'system' as const, content: systemPrompt },
      { role: 'user' as const, content: `Journal entry:\n"""${journalText.trim().slice(0, 2000)}"""` },
    ],
  };
}

/**
 * Track B (DeepSeek F3): Local Top-30 Witness selector with silence flag.
 */
export function buildDeepSeekWitnessSelectorRequest(
  journalText: string,
  witnessCandidates: EchoCandidate[],
) {
  const candidateLines = witnessCandidates.slice(0, 30).map((c, idx) => {
    const label = c.source === 'bible' ? `Scripture ${c.ref ?? ''}` : `Witness ${c.workId}`;
    return `[${idx}] (${label}) ${collapseWhitespace(c.text, 300)}`;
  });

  const systemPrompt = [
    'You are a deeply perceptive, restrained spiritual librarian selecting classic Christian witness',
    'passages that echo a writer\'s journal entry.',
    'If the entry is purely mundane logistics (groceries, errands, flights, receipts, tech notes,',
    'recipes, scheduling) with no emotional or spiritual weight, you MUST stay silent.',
    'Otherwise select the 5 BEST candidate indices ordered from strongest to weakest resonance with',
    'the writer\'s underlying emotional posture, metaphor, and spiritual need.',
    'STRICT RULES:',
    '1. Reject shallow literal-keyword traps whose tone or direction contradicts the writer.',
    '2. Return STRICTLY valid JSON with no prose: {"silent": true/false, "ranked_ids": [int, ...]}',
  ].join('\n');

  return {
    model: DEEPSEEK_FLASH_MODEL,
    temperature: 0.1,
    reasoning: { enabled: false },
    response_format: { type: 'json_object' as const },
    usage: { include: true },
    provider: STRICT_ZDR_PROVIDER,
    messages: [
      { role: 'system' as const, content: systemPrompt },
      {
        role: 'user' as const,
        content: `JOURNAL ENTRY:\n"""${journalText.trim().slice(0, 2000)}"""\n\nCANDIDATES:\n${candidateLines.join('\n')}`,
      },
    ],
  };
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        const parsed = JSON.parse(match[0]);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function parseDeepSeekCanonicalResponse(rawContent: string): {
  silent: boolean;
  bibleRefs: string[];
  witnessTargets: Array<{ workId: string; themeQuery: string }>;
  validJson: boolean;
} {
  const obj = extractJsonObject(rawContent);
  if (!obj) {
    return { silent: false, bibleRefs: [], witnessTargets: [], validJson: false };
  }
  const silent = Boolean(obj.silent);
  const bibleRefs = Array.isArray(obj.bible_refs)
    ? obj.bible_refs.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    : [];
  const witnessTargets = Array.isArray(obj.witness_targets)
    ? obj.witness_targets
        .filter(
          (x): x is { work_id: string; theme_query: string } =>
            Boolean(x) &&
            typeof x === 'object' &&
            typeof (x as Record<string, unknown>).work_id === 'string' &&
            typeof (x as Record<string, unknown>).theme_query === 'string',
        )
        .map((x) => ({ workId: x.work_id, themeQuery: x.theme_query }))
    : [];
  return { silent, bibleRefs, witnessTargets, validJson: true };
}

export function parseDeepSeekSelectorResponse<T extends EchoCandidate>(
  rawContent: string,
  candidates: T[],
): { silent: boolean; ordered: T[]; validJson: boolean } {
  const obj = extractJsonObject(rawContent);
  if (!obj) {
    return { silent: false, ordered: [...candidates], validJson: false };
  }
  const rawIds = Array.isArray(obj.ranked_ids) ? obj.ranked_ids : [];
  const silent = Boolean(obj.silent) || (obj.silent === undefined && rawIds.length === 0);
  if (silent) {
    return { silent: true, ordered: [], validJson: true };
  }

  const ordered: T[] = [];
  const seen = new Set<number>();
  for (const item of rawIds) {
    const idx = typeof item === 'number' ? Math.trunc(item) : Number.parseInt(String(item), 10);
    if (Number.isInteger(idx) && idx >= 0 && idx < candidates.length && !seen.has(idx)) {
      seen.add(idx);
      ordered.push(candidates[idx]);
    }
  }
  const validJson = ordered.length > 0;
  for (let i = 0; i < candidates.length; i += 1) {
    if (!seen.has(i)) ordered.push(candidates[i]);
  }
  return { silent: false, ordered, validJson };
}

/**
 * Merges Arm F3 Track A (Scripture) + Track B (Witnesses), enforces Addendum A
 * diversity caps (<=2 per Bible book, <=2 per witness work), and applies the
 * Hard Cap <= 3x local hub cooldown (PR #145 Probe 3: MaxHub 10x -> 3x, 39/50).
 */
export function mergeAndApplyHubCooldown<T extends EchoCandidate>(
  canonBible: T[],
  witnessOrdered: T[],
  recentUsageCounts: ReadonlyMap<string, number>,
  options?: { maxPicks?: number; hubCap?: number; perGroupCap?: number },
): T[] {
  const maxPicks = options?.maxPicks ?? 5;
  const hubCap = options?.hubCap ?? DEFAULT_HUB_COOLDOWN_CAP;
  const perGroupCap = options?.perGroupCap ?? 2;

  const interleaved: T[] = [];
  const seenIds = new Set<string>();
  const pushUnique = (items: T[]) => {
    for (const item of items) {
      if (!seenIds.has(item.id)) {
        seenIds.add(item.id);
        interleaved.push(item);
      }
    }
  };

  pushUnique(canonBible.slice(0, 3));
  pushUnique(witnessOrdered.slice(0, 3));
  pushUnique(canonBible);
  pushUnique(witnessOrdered);

  // Hard Cap <= hubCap: fresh passages first, capped hubs only as backfill if needed.
  const fresh: T[] = [];
  const overflow: T[] = [];
  for (const cand of interleaved) {
    const count = recentUsageCounts.get(cand.id) ?? 0;
    if (count < hubCap) {
      fresh.push(cand);
    } else {
      overflow.push(cand);
    }
  }

  const picks: T[] = [];
  const groupCounts = new Map<string, number>();
  for (const cand of [...fresh, ...overflow]) {
    if (picks.length >= maxPicks) break;
    const groupKey =
      cand.source === 'bible'
        ? `bible:${(cand.bibleBook ?? cand.ref?.split(/\s+\d/)[0] ?? cand.workId).toLowerCase().trim()}`
        : `work:${cand.workId}`;
    const used = groupCounts.get(groupKey) ?? 0;
    if (used >= perGroupCap) continue;
    groupCounts.set(groupKey, used + 1);
    picks.push(cand);
  }
  return picks;
}

/**
 * Optimized Gemini Decision 2 Multimodal `/api/v1/decisions` request builder.
 * Verified 3/3 PASS on OpenRouter under strict ZDR for image_url, input_audio, and PDF file.
 * Rubric is placed ONCE in shared `state` (~5x cheaper: $0.00054/entry, 364 ms).
 */
export function buildDecision2MultimodalRequest(
  entry: MultimodalEntryInput,
  candidates: EchoCandidate[],
) {
  const stateParts: Array<Record<string, unknown>> = [];
  const headerLines = ['DIARY ENTRY:'];
  if (entry.captionOrTranscript && entry.captionOrTranscript.trim().length > 0) {
    headerLines.push(`"""${entry.captionOrTranscript.trim().slice(0, 2000)}"""`);
  } else {
    headerLines.push('(No written caption — evaluate the attached media directly.)');
  }
  headerLines.push('', DECISION_2_RUBRIC_BLOCK);
  stateParts.push({ type: 'text', text: headerLines.join('\n') });

  for (const att of entry.attachments) {
    if (att.kind === 'image') {
      stateParts.push({ type: 'image_url', image_url: { url: att.dataUrl } });
    } else if (att.kind === 'audio') {
      stateParts.push({
        type: 'input_audio',
        input_audio: { data: att.base64Data, format: att.format },
      });
    } else if (att.kind === 'pdf') {
      stateParts.push({
        type: 'file',
        file: { filename: att.filename, file_data: att.dataUrl },
      });
    }
  }

  const questions: Record<string, unknown> = {
    has_spiritual_need: {
      type: 'noul',
      instructions:
        'Does this diary entry or attachment express a genuine emotional, moral, relational, or spiritual reflection/need where a Scripture or classic Christian passage would feel fitting—as opposed to a mundane errand, receipt, or logistics note?',
    },
  };

  candidates.slice(0, 30).forEach((c, idx) => {
    const label = c.source === 'bible' ? `Scripture ${c.ref ?? ''}` : `Witness ${c.workId.split('__')[0]}`;
    questions[`c_${idx}`] = {
      type: 'score',
      instructions: `(${label}): "${collapseWhitespace(c.text, 340)}" — Score 0-3 per rubric.`,
      criteria: [...DECISION_2_SHORT_CRITERIA],
    };
  });

  return {
    model: GEMINI_DECISION_2_MODEL,
    state: stateParts,
    questions,
    provider: STRICT_ZDR_PROVIDER,
  };
}

export interface Decision2ScoredCandidate<T extends EchoCandidate> {
  candidate: T;
  decisionScore: number;
  confidence: number;
}

export interface Decision2ParsedResult<T extends EchoCandidate> {
  silent: boolean;
  topScore: number;
  spiritualNeedProb: number;
  ranked: Array<Decision2ScoredCandidate<T>>;
}

/**
 * Parses OpenRouter `/api/v1/decisions` output.
 * Note: OpenRouter returns `noul` probability under the `"noul"` key (verified in PR #145 Probe 1).
 */
export function parseDecision2Response<T extends EchoCandidate>(
  responseJson: Record<string, unknown>,
  candidates: T[],
  options?: { silenceScoreThreshold?: number },
): Decision2ParsedResult<T> {
  const threshold = options?.silenceScoreThreshold ?? DECISION_2_SILENCE_THRESHOLD;
  const answers = (responseJson.answers ?? {}) as Record<string, Record<string, unknown>>;

  const needAns = answers.has_spiritual_need ?? {};
  const spiritualNeedProb = Number(needAns.noul ?? needAns.probability ?? 0);

  const ranked: Array<Decision2ScoredCandidate<T>> = candidates.slice(0, 30).map((candidate, idx) => {
    const ans = answers[`c_${idx}`] ?? {};
    return {
      candidate,
      decisionScore: Number(ans.score ?? 0),
      confidence: Number(ans.confidence ?? 0),
    };
  });

  ranked.sort((a, b) => {
    if (b.decisionScore !== a.decisionScore) return b.decisionScore - a.decisionScore;
    return b.candidate.localScore - a.candidate.localScore;
  });

  const topScore = ranked[0]?.decisionScore ?? 0;
  const silent = topScore < threshold;
  return {
    silent,
    topScore,
    spiritualNeedProb,
    ranked: silent ? [] : ranked,
  };
}
