/**
 * Everlasting, zero-lock-in Markdown Vault builder (pure TypeScript).
 *
 * Projects every piece of user-authored material in Resonance—journals, text
 * entries, voice transcripts, photo captions/summaries/OCR, tagged people,
 * Scripture & Library highlights, margin notes, bookmarks, and personal library
 * catalog—into clean, human-readable standard Markdown with YAML frontmatter
 * (compatible with Obsidian, Logseq, Notion, Git, and any plain-text editor).
 *
 * Output is deterministic and includes per-file SHA-256 content hashes so live
 * Markdown folder mirrors only touch files that actually changed.
 */

import { sha256Hex } from './backup-crypto';
import type {
  BackupAnnotation,
  BackupBookmark,
  BackupDiaryMedia,
  BackupDiaryMediaPerson,
  BackupDiaryPerson,
  BackupDurableState,
  BackupHighlight,
  BackupJournal,
  BackupJournalPage,
  BackupJournalSection,
  BackupJournalSegment,
  BackupJournalSegmentPerson,
  BackupPersonalBook,
} from './backup-types';
import { MAIN_JOURNAL_ID } from './types';

const utf8Encoder = new TextEncoder();

export interface MarkdownVaultFile {
  /** Forward-slash relative path inside the vault, e.g. `Journals/Main Journal/2026-12.md`. */
  relativePath: string;
  /** UTF-8 Markdown content. */
  content: string;
  /** SHA-256 hex digest of UTF-8 content (for incremental mirror diffing). */
  sha256: string;
}

export interface MarkdownVaultOptions {
  /** When true, emit relative links like `![Photo](../../Media/photos/...)` for media items. */
  includeMediaLinks?: boolean;
  /** Optional lookup map of `book_id -> { title, author }` (for built-in + personal books). */
  bookLookup?: Record<string, { title: string; author?: string | null }>;
  /** Override export timestamp (epoch ms) for deterministic tests. */
  exportedAt?: number;
}

export interface MarkdownVaultResult {
  files: MarkdownVaultFile[];
  stats: {
    journalCount: number;
    entryCount: number;
    highlightCount: number;
    bookmarkCount: number;
    personalBookCount: number;
    mediaCount: number;
  };
}

// ── Helpers ─────────────────────────────────────────────────────────────────

/** Sanitize a folder or file name safely across Android, iOS, macOS, Windows, and Drive. */
export function sanitizeVaultPathSegment(raw: string, fallback = 'Untitled'): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 80)
    .trim();
  return cleaned.length > 0 ? cleaned : fallback;
}

function escapeYamlString(value: string): string {
  const normalized = value.replace(/\r?\n/g, ' ').trim();
  if (normalized === '' || /[:#[\]{}&*!|>'"%@`,-]/.test(normalized) || /^\s|\s$/.test(normalized)) {
    return `"${normalized.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }
  return normalized;
}

function formatIsoDate(ts: number | null | undefined): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return '';
  const ms = ts > 10_000_000_000 ? ts : ts * 1000;
  return new Date(ms).toISOString().slice(0, 10);
}

function formatTimeHM(ts: number | null | undefined): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return '';
  const ms = ts > 10_000_000_000 ? ts : ts * 1000;
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatDuration(durationMs: number | null | undefined): string {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs <= 0) {
    return '';
  }
  const totalSec = Math.round(durationMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return mins > 0 ? `${mins}m ${String(secs).padStart(2, '0')}s` : `${secs}s`;
}

function makeFile(relativePath: string, content: string): MarkdownVaultFile {
  const normalized = content.endsWith('\n') ? content : `${content}\n`;
  return {
    relativePath,
    content: normalized,
    sha256: sha256Hex(utf8Encoder.encode(normalized)),
  };
}

function parseTagsJson(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      .map((t) => t.trim().replace(/^#/, ''));
  } catch {
    return [];
  }
}

function colorDisplayName(hex: string): string {
  const lower = hex.trim().toLowerCase();
  const map: Record<string, string> = {
    '#d4a574': 'Amber',
    '#e8d5a3': 'Gold',
    '#c8d8c0': 'Sage',
    '#c4d4e4': 'Sky',
    '#e4c4c4': 'Rose',
    '#d4c4e4': 'Lavender',
  };
  return map[lower] ?? hex;
}

function isScriptureHighlight(h: BackupHighlight): boolean {
  if (h.book_id && (h.book_id.startsWith('personal_') || h.book_id.includes('_') || h.verse_ref.includes('#'))) {
    return false;
  }
  return /\b\d+:\d+/.test(h.verse_ref);
}

function deriveHighlightBookInfo(
  h: BackupHighlight,
  personalBookMap: Map<string, BackupPersonalBook>,
  bookLookup?: Record<string, { title: string; author?: string | null }>
): { category: 'Scripture' | 'Library'; title: string; author: string | null } {
  if (h.book_id) {
    const pb = personalBookMap.get(h.book_id);
    if (pb) {
      return { category: 'Library', title: pb.title || pb.source_filename, author: pb.author ?? null };
    }
    const looked = bookLookup?.[h.book_id];
    if (looked) {
      const cat = isScriptureHighlight(h) ? 'Scripture' : 'Library';
      return { category: cat, title: looked.title, author: looked.author ?? null };
    }
  }
  if (isScriptureHighlight(h)) {
    const bookName = h.verse_ref.replace(/\s+\d+:\d+.*$/, '').trim() || 'Scripture';
    return { category: 'Scripture', title: bookName, author: null };
  }
  const fallbackTitle = h.book_id || h.verse_ref.split('#')[0] || 'Notes';
  return { category: 'Library', title: fallbackTitle, author: null };
}

function formatBlockquote(text: string): string {
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => (line.trim().length > 0 ? `> ${line}` : '>'))
    .join('\n');
}

// ── Vault Builder ───────────────────────────────────────────────────────────

/**
 * Project a complete `BackupDurableState` into an everlasting Markdown Vault.
 */
export function buildMarkdownVaultFiles(
  state: BackupDurableState,
  options: MarkdownVaultOptions = {}
): MarkdownVaultResult {
  const exportedAt = options.exportedAt ?? state.exportedAt ?? Date.now();
  const exportedIso = new Date(exportedAt).toISOString();
  const includeMediaLinks = options.includeMediaLinks ?? false;

  const files: MarkdownVaultFile[] = [];

  // Index helpers
  const personById = new Map<string, BackupDiaryPerson>();
  for (const p of state.diaryPeople ?? []) personById.set(p.id, p);

  const mediaBySegmentId = new Map<string, BackupDiaryMedia>();
  for (const m of state.diaryMedia ?? []) mediaBySegmentId.set(m.segment_id, m);

  const peopleByMediaId = new Map<string, string[]>();
  for (const link of state.diaryMediaPeople ?? []) {
    const p = personById.get(link.person_id);
    if (!p) continue;
    const list = peopleByMediaId.get(link.media_id) ?? [];
    if (!list.includes(p.name)) list.push(p.name);
    peopleByMediaId.set(link.media_id, list);
  }

  const peopleBySegId = new Map<string, string[]>();
  for (const link of state.journalSegmentPeople ?? []) {
    const p = personById.get(link.person_id);
    if (!p) continue;
    const list = peopleBySegId.get(link.segment_id) ?? [];
    if (!list.includes(p.name)) list.push(p.name);
    peopleBySegId.set(link.segment_id, list);
  }

  const personalBookMap = new Map<string, BackupPersonalBook>();
  for (const pb of state.personalBooks ?? []) {
    personalBookMap.set(pb.book_id, pb);
  }

  // ── 1. Journals (grouped by Journal -> YYYY-MM.md) ────────────────────────
  const journals: BackupJournal[] =
    state.journals && state.journals.length > 0
      ? state.journals
      : [
          {
            id: MAIN_JOURNAL_ID,
            name: 'Main Journal',
            is_main: 1,
            archived_at: null,
            sort_order: 0,
            created_at: 0,
            updated_at: 0,
          },
        ];

  const sectionsById = new Map<string, BackupJournalSection>();
  for (const sec of state.journalSections ?? []) {
    if (sec.deleted_at != null) continue;
    sectionsById.set(sec.id, sec);
  }
  const pagesByJournalId = new Map<string, BackupJournalPage[]>();
  for (const p of state.journalPages ?? []) {
    if (p.deleted_at != null) continue;
    const arr = pagesByJournalId.get(p.journal_id) ?? [];
    arr.push(p);
    pagesByJournalId.set(p.journal_id, arr);
  }

  let totalEntriesExported = 0;
  const usedJournalFolderNames = new Set<string>();

  for (const journal of journals) {
    const jSegs = (state.journalSegments ?? [])
      .filter((s) => (s.journal_id || MAIN_JOURNAL_ID) === journal.id)
      .filter((s) => s.deleted_at == null)
      .filter(
        (s) =>
          (s.segment_type === 'text' && (s.text ?? '').trim().length > 0) ||
          s.segment_type === 'voice' ||
          s.segment_type === 'photo' ||
          s.segment_type === 'video'
      )
      .sort((a, b) => {
        const da = a.parent_date ?? formatIsoDate(a.created_at) ?? '';
        const db = b.parent_date ?? formatIsoDate(b.created_at) ?? '';
        if (da !== db) return da.localeCompare(db);
        if (a.position_index !== b.position_index) return a.position_index - b.position_index;
        return a.created_at - b.created_at;
      });

    const isBinder =
      journal.is_main !== 1 &&
      journal.id !== MAIN_JOURNAL_ID &&
      journal.layout_mode === 'binder';
    const jPages = isBinder ? (pagesByJournalId.get(journal.id) ?? []) : [];

    if (jSegs.length === 0 && jPages.length === 0) continue;

    const rawLabel =
      journal.is_main === 1 || journal.id === MAIN_JOURNAL_ID
        ? 'Main Journal'
        : journal.archived_at != null
          ? `${journal.name} (Archived)`
          : journal.name;
    let folderName = sanitizeVaultPathSegment(rawLabel, 'Journal');
    if (usedJournalFolderNames.has(folderName.toLowerCase())) {
      folderName = `${folderName} (${journal.id.slice(-4)})`;
    }
    usedJournalFolderNames.add(folderName.toLowerCase());

    if (isBinder) {
      const segsByPageId = new Map<string, BackupJournalSegment[]>();
      const unpagedSegs: BackupJournalSegment[] = [];
      const pageIdSet = new Set(jPages.map((p) => p.id));

      for (const seg of jSegs) {
        if (seg.page_id && pageIdSet.has(seg.page_id)) {
          const arr = segsByPageId.get(seg.page_id) ?? [];
          arr.push(seg);
          segsByPageId.set(seg.page_id, arr);
        } else {
          unpagedSegs.push(seg);
        }
      }

      const usedPaths = new Set<string>();
      const resolveSectionParts = (sectionId: string | null): string[] => {
        if (!sectionId) return [];
        const parts: string[] = [];
        const seen = new Set<string>();
        let curId: string | null = sectionId;
        while (curId && parts.length < 3 && !seen.has(curId)) {
          seen.add(curId);
          const sec = sectionsById.get(curId);
          if (!sec || sec.journal_id !== journal.id) break;
          parts.unshift(sec.name);
          curId = sec.parent_section_id ?? null;
        }
        return parts;
      };

      const emitBinderPage = (
        title: string,
        pageId: string,
        sectionParts: string[],
        segs: BackupJournalSegment[]
      ) => {
        const safeTitle = sanitizeVaultPathSegment(title, 'Untitled page');
        const safeSecParts = sectionParts.map((part) => sanitizeVaultPathSegment(part, 'Section'));
        const relMediaPrefix = '../'.repeat(2 + safeSecParts.length) + 'Media/';
        const secFolder = safeSecParts.length > 0 ? `${safeSecParts.join('/')}/` : '';
        let baseRelPath = `Journals/${folderName}/${secFolder}${safeTitle}.md`;
        if (usedPaths.has(baseRelPath.toLowerCase())) {
          const disambig = `${safeTitle} (${pageId.slice(-4)})`;
          baseRelPath = `Journals/${folderName}/${secFolder}${disambig}.md`;
        }
        usedPaths.add(baseRelPath.toLowerCase());

        const sectionLabel = sectionParts.length > 0 ? sectionParts.join(' / ') : null;
        const lines: string[] = [
          '---',
          `journal: ${escapeYamlString(rawLabel)}`,
          'layout: binder',
          ...(sectionLabel ? [`section: ${escapeYamlString(sectionLabel)}`] : []),
          `title: ${escapeYamlString(title)}`,
          `archived: ${journal.archived_at != null ? 'true' : 'false'}`,
          'source: Resonance',
          '---',
          '',
          `# ${title}`,
          '',
        ];

        for (const seg of segs) {
          const segPeople = peopleBySegId.get(seg.id) ?? [];
          if (seg.segment_type === 'text') {
            totalEntriesExported += 1;
            lines.push((seg.text ?? '').trim(), '');
            if (segPeople.length > 0) {
              lines.push(`*People: ${segPeople.join(', ')}*`, '');
            }
          } else {
            totalEntriesExported += 1;
            const media = mediaBySegmentId.get(seg.id);
            const mediaPeople = media ? peopleByMediaId.get(media.id) ?? [] : [];
            const allPeople = Array.from(new Set([...segPeople, ...mediaPeople]));
            const kindTitle =
              seg.segment_type === 'voice'
                ? 'Voice Note'
                : seg.segment_type === 'photo'
                  ? 'Photo'
                  : 'Video';
            lines.push(`### ${kindTitle}`, '');
            if (includeMediaLinks && media?.relative_path) {
              const cleanRel = media.relative_path.replace(/^\/+/, '').replace(/^diary_media\//, '');
              const relLink = `${relMediaPrefix}${cleanRel}`;
              if (seg.segment_type === 'photo') {
                lines.push(`![${media.caption?.trim() || 'Photo'}](${relLink})`, '');
              } else {
                lines.push(`[Open ${kindTitle}](${relLink})`, '');
              }
            }
            if (media?.caption?.trim()) lines.push(media.caption.trim(), '');
            if (media?.transcript?.trim()) {
              lines.push('**Transcript:**', '', media.transcript.trim(), '');
            }
            if (media?.ai_summary?.trim()) {
              lines.push(`**Summary:** ${media.ai_summary.trim()}`, '');
            }
            if (media?.ocr_text?.trim()) {
              lines.push('**Text in image:**', '', formatBlockquote(media.ocr_text), '');
            }
            if (!media && seg.text?.trim()) lines.push(seg.text.trim(), '');
            if (allPeople.length > 0) lines.push(`*People: ${allPeople.join(', ')}*`, '');
          }
        }

        files.push(makeFile(baseRelPath, lines.join('\n')));
      };

      for (const page of jPages) {
        const pSegs = segsByPageId.get(page.id) ?? [];
        const sectionParts = resolveSectionParts(page.section_id);
        emitBinderPage(page.title || 'Untitled page', page.id, sectionParts, pSegs);
      }

      if (unpagedSegs.length > 0) {
        emitBinderPage('Unfiled Notes', `${journal.id}_unfiled`, [], unpagedSegs);
      }
      continue;
    }

    // Group entries by YYYY-MM
    const byMonth = new Map<string, BackupJournalSegment[]>();
    for (const seg of jSegs) {
      const dateStr =
        seg.parent_date && /^\d{4}-\d{2}-\d{2}$/.test(seg.parent_date)
          ? seg.parent_date
          : formatIsoDate(seg.created_at);
      const monthKey = dateStr ? dateStr.slice(0, 7) : 'Undated';
      const arr = byMonth.get(monthKey) ?? [];
      arr.push(seg);
      byMonth.set(monthKey, arr);
    }

    const sortedMonths = Array.from(byMonth.keys()).sort();
    for (const monthKey of sortedMonths) {
      const segs = byMonth.get(monthKey)!;
      const lines: string[] = [
        '---',
        `journal: ${escapeYamlString(rawLabel)}`,
        `month: ${escapeYamlString(monthKey)}`,
        `archived: ${journal.archived_at != null ? 'true' : 'false'}`,
        'source: Resonance',
        '---',
        '',
        `# ${rawLabel} — ${monthKey}`,
        '',
      ];

      let lastDate = '';
      for (const seg of segs) {
        const dateStr =
          seg.parent_date && /^\d{4}-\d{2}-\d{2}$/.test(seg.parent_date)
            ? seg.parent_date
            : formatIsoDate(seg.created_at) || 'Undated';
        if (dateStr !== lastDate) {
          lines.push(`## ${dateStr}`, '');
          lastDate = dateStr;
        }

        const timeLabel = formatTimeHM(seg.created_at);
        const segPeople = peopleBySegId.get(seg.id) ?? [];

        if (seg.segment_type === 'text') {
          totalEntriesExported += 1;
          if (timeLabel) {
            lines.push(`*${timeLabel}*`, '');
          }
          lines.push((seg.text ?? '').trim(), '');
          if (segPeople.length > 0) {
            lines.push(`*People: ${segPeople.join(', ')}*`, '');
          }
        } else {
          totalEntriesExported += 1;
          const media = mediaBySegmentId.get(seg.id);
          const mediaPeople = media ? peopleByMediaId.get(media.id) ?? [] : [];
          const allPeople = Array.from(new Set([...segPeople, ...mediaPeople]));

          const kindTitle =
            seg.segment_type === 'voice'
              ? 'Voice Note'
              : seg.segment_type === 'photo'
                ? 'Photo'
                : 'Video';
          const dur = formatDuration(media?.duration_ms);
          const headingMeta = [timeLabel, dur, media?.location_label?.trim() || '']
            .filter(Boolean)
            .join(' · ');
          lines.push(headingMeta ? `### ${kindTitle} (${headingMeta})` : `### ${kindTitle}`, '');

          if (includeMediaLinks && media?.relative_path) {
            const cleanRel = media.relative_path.replace(/^\/+/, '').replace(/^diary_media\//, '');
            const relLink = `../../Media/${cleanRel}`;
            if (seg.segment_type === 'photo') {
              lines.push(`![${media.caption?.trim() || 'Photo'}](${relLink})`, '');
            } else {
              lines.push(`[Open ${kindTitle}](${relLink})`, '');
            }
          }

          if (media?.caption?.trim()) {
            lines.push(media.caption.trim(), '');
          }
          if (media?.transcript?.trim()) {
            lines.push('**Transcript:**', '', media.transcript.trim(), '');
          }
          if (media?.ai_summary?.trim()) {
            lines.push(`**Summary:** ${media.ai_summary.trim()}`, '');
          }
          if (media?.ocr_text?.trim()) {
            lines.push('**Text in image:**', '', formatBlockquote(media.ocr_text), '');
          }
          if (!media && seg.text?.trim()) {
            lines.push(seg.text.trim(), '');
          }
          if (allPeople.length > 0) {
            lines.push(`*People: ${allPeople.join(', ')}*`, '');
          }
        }
      }

      files.push(
        makeFile(`Journals/${folderName}/${monthKey}.md`, lines.join('\n'))
      );
    }
  }

  // ── 2. Highlights & Margin Notes (grouped by Scripture / Library -> Book.md) ──
  const highlights = [...(state.highlights ?? [])].sort(
    (a, b) => (a.created_at || 0) - (b.created_at || 0)
  );
  const legacyAnnotations: BackupAnnotation[] = [...(state.annotations ?? [])];

  interface BookHighlightGroup {
    category: 'Scripture' | 'Library';
    title: string;
    author: string | null;
    items: BackupHighlight[];
    legacyNotes: BackupAnnotation[];
  }

  const hlGroups = new Map<string, BookHighlightGroup>();
  for (const h of highlights) {
    const info = deriveHighlightBookInfo(h, personalBookMap, options.bookLookup);
    const key = `${info.category}::${info.title.toLowerCase()}`;
    const existing = hlGroups.get(key);
    if (existing) {
      existing.items.push(h);
    } else {
      hlGroups.set(key, {
        category: info.category,
        title: info.title,
        author: info.author,
        items: [h],
        legacyNotes: [],
      });
    }
  }

  for (const a of legacyAnnotations) {
    if (!a.text?.trim()) continue;
    const bookTitle = a.verse_ref.replace(/\s+\d+:\d+.*$/, '').trim() || 'Scripture';
    const key = `Scripture::${bookTitle.toLowerCase()}`;
    const existing = hlGroups.get(key);
    if (existing) {
      existing.legacyNotes.push(a);
    } else {
      hlGroups.set(key, {
        category: 'Scripture',
        title: bookTitle,
        author: null,
        items: [],
        legacyNotes: [a],
      });
    }
  }

  const usedHlPaths = new Set<string>();
  for (const group of Array.from(hlGroups.values()).sort((a, b) =>
    a.title.localeCompare(b.title)
  )) {
    const safeTitle = sanitizeVaultPathSegment(group.title, 'Notes');
    let relPath = `Highlights & Notes/${group.category}/${safeTitle}.md`;
    if (usedHlPaths.has(relPath.toLowerCase())) {
      relPath = `Highlights & Notes/${group.category}/${safeTitle}-${usedHlPaths.size + 1}.md`;
    }
    usedHlPaths.add(relPath.toLowerCase());

    const lines: string[] = [
      '---',
      `book: ${escapeYamlString(group.title)}`,
      ...(group.author ? [`author: ${escapeYamlString(group.author)}`] : []),
      `category: ${group.category}`,
      `highlights: ${group.items.length}`,
      'source: Resonance',
      '---',
      '',
      group.author ? `# ${group.title} — ${group.author}` : `# ${group.title}`,
      '',
    ];

    for (const h of group.items) {
      const dateStr = formatIsoDate(h.created_at);
      const colorName = colorDisplayName(h.color);
      const refClean = h.verse_ref.includes('#')
        ? h.chapter_id || group.title
        : h.verse_ref;
      const meta = [refClean, colorName, dateStr].filter(Boolean).join(' · ');

      if (h.selected_text?.trim()) {
        lines.push(formatBlockquote(h.selected_text));
        lines.push(`> — *${meta}*`, '');
      } else {
        lines.push(`### ${meta}`, '');
      }

      if (h.note_text?.trim()) {
        lines.push(`**Note:** ${h.note_text.trim()}`, '');
      }

      const tags = parseTagsJson(h.tags_json);
      if (tags.length > 0) {
        lines.push(tags.map((t) => `#${t}`).join(' '), '');
      }

      lines.push('---', '');
    }

    if (group.legacyNotes.length > 0) {
      lines.push('## Additional Margin Notes', '');
      for (const a of group.legacyNotes) {
        const dateStr = formatIsoDate(a.created_at);
        lines.push(`- **${a.verse_ref}** (${a.translation}${dateStr ? ` · ${dateStr}` : ''}): ${a.text.trim()}`);
      }
      lines.push('');
    }

    files.push(makeFile(relPath, lines.join('\n')));
  }

  // ── 3. Bookmarks.md ───────────────────────────────────────────────────────
  const bookmarks: BackupBookmark[] = [...(state.bookmarks ?? [])].sort(
    (a, b) => (b.created_at || 0) - (a.created_at || 0)
  );
  if (bookmarks.length > 0) {
    const lines: string[] = [
      '---',
      `bookmarks: ${bookmarks.length}`,
      'source: Resonance',
      '---',
      '',
      '# Bookmarks',
      '',
    ];
    for (const b of bookmarks) {
      const dateStr = formatIsoDate(b.created_at);
      const title = b.label?.trim() || b.verse_ref;
      const refHint =
        b.label?.trim() && !b.verse_ref.includes('#') && b.label.trim() !== b.verse_ref
          ? ` (${b.verse_ref})`
          : '';
      lines.push(`- **${title}**${refHint}${dateStr ? ` — *${dateStr}*` : ''}`);
    }
    lines.push('');
    files.push(makeFile('Bookmarks.md', lines.join('\n')));
  }

  // ── 4. Library-Catalog.md ─────────────────────────────────────────────────
  const personalBooks = [...(state.personalBooks ?? [])].sort((a, b) =>
    (a.title || a.source_filename).localeCompare(b.title || b.source_filename)
  );
  if (personalBooks.length > 0) {
    const lines: string[] = [
      '---',
      `books: ${personalBooks.length}`,
      'source: Resonance',
      '---',
      '',
      '# Personal Library Catalog',
      '',
    ];
    for (const pb of personalBooks) {
      const title = pb.title || pb.source_filename;
      lines.push(`## ${title}`, '');
      if (pb.author?.trim()) lines.push(`- **Author:** ${pb.author.trim()}`);
      if (pb.collection?.trim()) lines.push(`- **Collection:** ${pb.collection.trim()}`);
      lines.push(`- **Format:** ${pb.source_format.toUpperCase()} (${pb.source_filename})`);
      const originLabel =
        pb.source_origin === 'google_drive_saf'
          ? 'Google Drive'
          : pb.source_origin === 'folder_sync'
            ? 'Connected folder'
            : pb.source_origin === 'paste'
              ? 'Pasted text'
              : 'Local device';
      lines.push(`- **Source:** ${originLabel}`);
      const added = formatIsoDate(pb.imported_at);
      if (added) lines.push(`- **Added:** ${added}`);
      const tags = parseTagsJson(pb.tags_json);
      if (tags.length > 0) lines.push(`- **Tags:** ${tags.map((t) => `#${t}`).join(' ')}`);
      if (pb.notes?.trim()) {
        lines.push('', pb.notes.trim());
      }
      lines.push('');
    }
    files.push(makeFile('Library-Catalog.md', lines.join('\n')));
  }

  // ── 5. README.md ──────────────────────────────────────────────────────────
  const readmeLines: string[] = [
    '# Resonance Vault',
    '',
    'This folder contains your complete writing, transcripts, highlights, margin notes, bookmarks, and library catalog in standard, plain-text Markdown.',
    '',
    'These files belong solely to you and can be opened forever in any text editor or Markdown app (Obsidian, Logseq, Notion, iA Writer, VS Code, or Notepad)—with or without Resonance installed.',
    '',
    ...(options.exportedAt != null ? [`- **Exported:** ${exportedIso}`] : []),
    `- **Journals:** ${journals.length}`,
    `- **Journal entries & media memories:** ${totalEntriesExported}`,
    `- **Highlights & margin notes:** ${highlights.length + legacyAnnotations.length}`,
    `- **Bookmarks:** ${bookmarks.length}`,
    `- **Personal library books:** ${personalBooks.length}`,
    '',
    '## Folder Structure',
    '',
    '- `Journals/` — Monthly Markdown files per journal, including text entries, voice transcripts, photo captions/OCR, and tagged people.',
    '- `Highlights & Notes/` — Grouped into `Scripture/` and `Library/`, one file per book.',
    '- `Bookmarks.md` — All saved reading bookmarks.',
    '- `Library-Catalog.md` — Metadata and personal notes for your imported books.',
    ...(includeMediaLinks ? ['- `Media/` — Your voice recordings, photos, and videos linked directly from journal entries.'] : []),
    '',
  ];
  files.unshift(makeFile('README.md', readmeLines.join('\n')));

  return {
    files,
    stats: {
      journalCount: journals.length,
      entryCount: totalEntriesExported,
      highlightCount: highlights.length + legacyAnnotations.length,
      bookmarkCount: bookmarks.length,
      personalBookCount: personalBooks.length,
      mediaCount: (state.diaryMedia ?? []).length,
    },
  };
}
