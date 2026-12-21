/**
 * Lightweight, zero-dependency event bus notifying backup and live Markdown
 * mirror coordinators whenever any durable user data mutates in SQLite
 * (journals, segments, highlights, margin notes, bookmarks, reading progress,
 * diary media, people tags, personal library works, or portable settings).
 */

export type DurableChangeReason =
  | 'journal'
  | 'highlight'
  | 'bookmark'
  | 'reading_progress'
  | 'diary_media'
  | 'personal_library'
  | 'settings'
  | 'pinned_echoes';

export type DurableDataChangeListener = (reason: DurableChangeReason) => void;

const listeners = new Set<DurableDataChangeListener>();

export function registerOnDurableDataChanged(
  listener: DurableDataChangeListener
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifyDurableDataChanged(reason: DurableChangeReason = 'journal'): void {
  for (const cb of listeners) {
    try {
      cb(reason);
    } catch {
      // Non-fatal: never block user writes
    }
  }
}
