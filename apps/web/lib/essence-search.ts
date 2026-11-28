/**
 * Server-side Conceptual Essence Retrieval helpers for Web `/api/resonance`.
 *
 * Strictly adheres to `docs/resonance/principles.md` ("a librarian, never an author"):
 *   - `distillQueryEssenceServer` produces ONLY ephemeral internal search queries
 *     (never returned to the client or shown to the user).
 *   - `selectEchoesViaLibrarianServer` returns ONLY integer candidate IDs from
 *     real Scripture and Church Witness passages (zero user-facing prose).
 */

import {
  DEFAULT_OPENROUTER_CANONICAL_RECALL_MODEL,
  DEFAULT_OPENROUTER_ESSENCE_MODEL,
  DEFAULT_OPENROUTER_LIBRARIAN_MODEL,
  getCanonicalModelRequestTuning,
} from '@resonance/core';

const OPENROUTER_CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';
const CANONICAL_MODEL = DEFAULT_OPENROUTER_CANONICAL_RECALL_MODEL;
const ESSENCE_MODEL = DEFAULT_OPENROUTER_ESSENCE_MODEL;
const LIBRARIAN_MODEL = DEFAULT_OPENROUTER_LIBRARIAN_MODEL;
const TIMEOUT_MS = 8_000;

export interface ServerDistilledEssence {
  essence: string;
  themes: string;
  hypotheticalEcho: string;
}

export interface ServerLibrarianCandidate {
  key: string;
  kind: 'scripture' | 'voice';
  source: string;
  text: string;
}

export interface ServerCanonicalWork {
  workId: string;
  author: string;
  title: string;
}

export interface ServerCanonicalRecall {
  bibleRefs: string[];
  witnessTargets: Array<{ workId: string; themeQuery: string }>;
}

const ESSENCE_SYSTEM =
  'You are an internal semantic search query translator for a Christian journaling app. ' +
  'Your output is NEVER shown to the user — it is used ONLY as hidden search queries to ' +
  'retrieve real passages from Scripture and classic Christian writings. ' +
  'Strip away mundane modern surface nouns (car brakes, mortgage, spreadsheets, phone calls, apps) ' +
  'and capture the deeper human essence, emotional posture, and timeless spiritual need. ' +
  'Return strictly valid JSON with exactly 3 string keys: ' +
  '"essence" (1 plain sentence on underlying human tension & posture), ' +
  '"themes" (8-14 timeless conceptual keywords/phrases), ' +
  '"hypothetical_echo" (1-2 short sentences in timeless Scripture/devotional register meeting this posture without scolding).';

const LIBRARIAN_SYSTEM =
  'You are a wise, restrained spiritual librarian selecting passages from a candidate list ' +
  'for a personal journal entry. You NEVER write advice, commentary, or prose to the user — ' +
  'you ONLY select integer passage IDs.\n' +
  'Rules:\n' +
  '1. Prioritize DEEP ESSENCE, METAPHOR, EMOTIONAL REALITY, and SPIRITUAL POSTURE over literal word overlap.\n' +
  '2. REJECT surface-keyword traps whose tone or posture contradicts where the writer is heading.\n' +
  '3. Prefer genuine resonance across BOTH Scripture and classic Christian witnesses when both have strong fits. At most 2 per work and 1 per Bible book.\n' +
  '4. Select 3 to 6 candidate IDs ordered strongest to weakest.\n' +
  'Return strictly valid JSON: {"selected_ids": [12, 4, 19, 7, 25]}.';

function parseLooseJson(raw: string): Record<string, unknown> {
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/, '')
    .trim();
  try {
    return JSON.parse(cleaned) as Record<string, unknown>;
  } catch {
    const m = cleaned.match(/\{[\s\S]*\}/);
    if (m) return JSON.parse(m[0]) as Record<string, unknown>;
    throw new Error('Malformed JSON');
  }
}

async function callOpenRouterJson(
  apiKey: string,
  body: Record<string, unknown>,
  strictZdr = true
): Promise<Record<string, unknown> | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(OPENROUTER_CHAT_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://resonance.app',
        'X-Title': 'Resonance',
      },
      body: JSON.stringify({
        ...body,
        provider: strictZdr
          ? { data_collection: 'deny', zdr: true }
          : { data_collection: 'deny' },
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = json.choices?.[0]?.message?.content ?? '';
    if (!content) return null;
    return parseLooseJson(content);
  } catch {
    clearTimeout(timer);
    return null;
  }
}

export async function recallCanonicalEchoesServer(
  journalText: string,
  catalogWorks: ServerCanonicalWork[],
  apiKey: string
): Promise<ServerCanonicalRecall | null> {
  const trimmed = journalText.trim();
  if (trimmed.length < 16) return null;

  const validIds = new Set(catalogWorks.map((w) => w.workId));
  const catalogBlock =
    catalogWorks.length > 0
      ? `\n\nINSTALLED CLASSIC WORKS CATALOG:\n${catalogWorks
          .slice(0, 120)
          .map((w) => `- ${w.workId} (${w.author ? `${w.author} — ` : ''}${w.title})`)
          .join('\n')}`
      : '';

  const systemPrompt =
    'You are a deeply learned, restrained spiritual librarian with encyclopedic knowledge of ' +
    'Christian Scripture (66-book Protestant canon, World English Bible) and classic Christian literature.\n' +
    'Given a personal journal entry, your ONLY job is to identify passages that resonate with the ' +
    'DEEP HUMAN ESSENCE, METAPHOR, EMOTIONAL POSTURE, and SPIRITUAL NEED beneath the surface words.\n' +
    'STRICT RULES:\n' +
    '1. NEVER pick shallow literal-keyword matches whose tone or posture contradicts the writer.\n' +
    "2. For Scripture, return up to 5 specific, real chapter-and-verse references (e.g. 'Psalms 42:1-5', " +
    "'1 Kings 19:4-12', 'Luke 15:11-32') from DIFFERENT Bible books (max 1 per book). Only cite references you are confident exist.\n" +
    '3. For classic witnesses, pick up to 4 works ONLY from the installed work_id catalog below, paired with a concise conceptual theme phrase (6-14 words) to locate the best verbatim passage inside that work.\n' +
    '4. Return STRICTLY valid JSON (no commentary, no prose advice) with schema:\n' +
    '{"bible_refs": ["Book Chapter:Start-End", ...], "witness_targets": [{"work_id": "...", "theme_query": "..."}]}' +
    catalogBlock;

  const tuning = getCanonicalModelRequestTuning(CANONICAL_MODEL);
  const parsed = await callOpenRouterJson(apiKey, {
    model: CANONICAL_MODEL,
    temperature: 0.1,
    max_tokens: tuning.maxTokens,
    ...(tuning.reasoning ? { reasoning: tuning.reasoning } : {}),
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: `Journal entry:\n"""${trimmed.slice(0, 2000)}"""` },
    ],
  }, true);
  if (!parsed) return null;

  const bibleRefs: string[] = [];
  if (Array.isArray(parsed.bible_refs)) {
    for (const item of parsed.bible_refs) {
      if (typeof item === 'string' && item.trim()) {
        bibleRefs.push(item.trim());
        if (bibleRefs.length >= 6) break;
      }
    }
  }

  const witnessTargets: Array<{ workId: string; themeQuery: string }> = [];
  const seenWork = new Set<string>();
  if (Array.isArray(parsed.witness_targets)) {
    for (const item of parsed.witness_targets) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const wid = typeof obj.work_id === 'string' ? obj.work_id.trim() : '';
      const tq = typeof obj.theme_query === 'string' ? obj.theme_query.trim() : '';
      if (!wid || !tq || !validIds.has(wid) || seenWork.has(wid)) continue;
      seenWork.add(wid);
      witnessTargets.push({ workId: wid, themeQuery: tq });
      if (witnessTargets.length >= 4) break;
    }
  }

  if (bibleRefs.length === 0 && witnessTargets.length === 0) return null;
  return { bibleRefs, witnessTargets };
}

export async function distillQueryEssenceServer(
  journalText: string,
  apiKey: string
): Promise<ServerDistilledEssence | null> {
  const trimmed = journalText.trim();
  if (trimmed.length < 16) return null;
  const parsed = await callOpenRouterJson(apiKey, {
    model: ESSENCE_MODEL,
    temperature: 0.1,
    max_tokens: 260,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: ESSENCE_SYSTEM },
      { role: 'user', content: trimmed.slice(0, 2000) },
    ],
  }, false);
  if (!parsed) return null;
  const essence = typeof parsed.essence === 'string' ? parsed.essence.trim() : '';
  const themes = typeof parsed.themes === 'string' ? parsed.themes.trim() : '';
  const hypotheticalEcho =
    typeof parsed.hypothetical_echo === 'string'
      ? parsed.hypothetical_echo.trim()
      : '';
  if (!essence && !themes && !hypotheticalEcho) return null;
  return { essence, themes, hypotheticalEcho };
}

export async function selectEchoesViaLibrarianServer(
  journalText: string,
  candidates: ServerLibrarianCandidate[],
  apiKey: string,
  maxSelect = 6
): Promise<string[] | null> {
  if (candidates.length === 0) return [];
  const lines = candidates.map((c, idx) => {
    const lib = c.kind === 'scripture' ? 'Scripture' : 'Witness';
    const compact = c.text.replace(/\s+/g, ' ').trim().slice(0, 420);
    return `[${idx}] (${lib}: ${c.source}) ${compact}`;
  });
  const tuning = getCanonicalModelRequestTuning(LIBRARIAN_MODEL);
  const parsed = await callOpenRouterJson(apiKey, {
    model: LIBRARIAN_MODEL,
    temperature: 0,
    max_tokens: tuning.maxTokens,
    ...(tuning.reasoning ? { reasoning: tuning.reasoning } : {}),
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: LIBRARIAN_SYSTEM },
      {
        role: 'user',
        content: `JOURNAL ENTRY:\n${journalText.trim().slice(0, 1800)}\n\nCANDIDATE PASSAGES:\n${lines.join('\n')}`,
      },
    ],
  }, true);
  if (!parsed) return null;
  const rawIds = Array.isArray(parsed.selected_ids)
    ? parsed.selected_ids
    : Array.isArray(parsed.ids)
      ? parsed.ids
      : null;
  if (!rawIds) return null;

  const picked: string[] = [];
  const seen = new Set<string>();
  for (const item of rawIds) {
    const idx = typeof item === 'number' ? Math.trunc(item) : Number.parseInt(String(item), 10);
    if (!Number.isFinite(idx) || idx < 0 || idx >= candidates.length) continue;
    const key = candidates[idx].key;
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(key);
    if (picked.length >= maxSelect) break;
  }
  return picked;
}
