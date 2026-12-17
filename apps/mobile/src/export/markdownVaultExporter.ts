/**
 * One-tap Everlasting Markdown Vault Exporter (`Resonance-Vault-YYYY-MM-DD.zip`)
 * and single-journal `.md` exporter, opening the native OS Share Sheet cleanly
 * so the user's writing, transcripts, photo captions/OCR, highlights, margin
 * notes, bookmarks, and library catalog are always immediately accessible.
 */

import * as FileSystem from 'expo-file-system/legacy';
import { File as ExpoFile } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import {
  buildMarkdownVaultFiles,
  createZipArchive,
  sanitizeVaultPathSegment,
  type ZipWriteEntry,
} from '@resonance/core';
import {
  collectLocalDurableState,
  loadBookTitleLookup,
} from '../backup/backupSerializer';

const EXPORTS_ROOT_DIR = `${FileSystem.documentDirectory ?? ''}exports/`;
const utf8Encoder = new TextEncoder();

async function ensureExportsDir(): Promise<void> {
  const info = await FileSystem.getInfoAsync(EXPORTS_ROOT_DIR);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(EXPORTS_ROOT_DIR, { intermediates: true });
  }
}

export interface MarkdownVaultExportResult {
  path: string;
  sizeBytes: number;
  fileCount: number;
  mediaIncludedCount: number;
  entryCount: number;
  highlightCount: number;
  bookmarkCount: number;
  shared: boolean;
}

/**
 * Build a complete, human-readable Markdown Vault ZIP (compatible with Obsidian,
 * Logseq, Notion, Git, and any plain-text editor) and present the OS Share sheet.
 */
export async function exportMarkdownVaultZip(options: {
  includeMedia?: boolean;
} = {}): Promise<MarkdownVaultExportResult> {
  await ensureExportsDir();
  const includeMedia = options.includeMedia === true;

  const [collected, bookLookup] = await Promise.all([
    collectLocalDurableState({
      includePersonalFiles: false,
      includeDiaryMedia: includeMedia,
      excludeGoogleDriveSyncedBooks: true,
    }),
    loadBookTitleLookup(),
  ]);

  const vault = buildMarkdownVaultFiles(collected.state, {
    includeMediaLinks: includeMedia,
    bookLookup,
  });

  const stamp = new Date().toISOString().slice(0, 10);
  const rootPrefix = `Resonance-Vault-${stamp}`;
  const entries: ZipWriteEntry[] = vault.files.map((f) => ({
    name: `${rootPrefix}/${f.relativePath}`,
    data: utf8Encoder.encode(f.content),
  }));

  let mediaIncludedCount = 0;
  if (includeMedia) {
    const mediaRelById = new Map<string, string>();
    for (const m of collected.state.diaryMedia) {
      mediaRelById.set(m.id, m.relative_path.replace(/^\/+/, '').replace(/^diary_media\//, ''));
    }
    for (const blob of collected.blobs) {
      if (blob.kind !== 'diary_media') continue;
      const rel = mediaRelById.get(blob.entityId);
      if (!rel) continue;
      try {
        const info = await FileSystem.getInfoAsync(blob.localPath);
        if (!info.exists) continue;
        const raw = await new ExpoFile(blob.localPath).bytes();
        entries.push({
          name: `${rootPrefix}/Media/${rel}`,
          data: raw,
        });
        mediaIncludedCount += 1;
      } catch {
        // Non-fatal: skip unreadable media file
      }
    }
  }

  const zipBytes = createZipArchive(entries);
  const destPath = `${EXPORTS_ROOT_DIR}Resonance-Vault-${stamp}.zip`;
  new ExpoFile(destPath).write(zipBytes);

  let shared = false;
  try {
    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(destPath, {
        mimeType: 'application/zip',
        dialogTitle: 'Export Resonance Markdown Vault',
        UTI: 'public.zip-archive',
      });
      shared = true;
    }
  } catch {
    // File remains written locally even if share sheet was cancelled/unavailable
  }

  return {
    path: destPath,
    sizeBytes: zipBytes.byteLength,
    fileCount: vault.files.length,
    mediaIncludedCount,
    entryCount: vault.stats.entryCount,
    highlightCount: vault.stats.highlightCount,
    bookmarkCount: vault.stats.bookmarkCount,
    shared,
  };
}

/**
 * Export a single combined Markdown file (`.md`) containing all journals,
 * highlights, notes, and bookmarks and open the OS Share Sheet.
 */
export async function exportCombinedMarkdownFile(): Promise<{
  path: string;
  sizeBytes: number;
  entryCount: number;
  highlightCount: number;
  shared: boolean;
}> {
  await ensureExportsDir();
  const [collected, bookLookup] = await Promise.all([
    collectLocalDurableState({
      includePersonalFiles: false,
      includeDiaryMedia: false,
      excludeGoogleDriveSyncedBooks: true,
    }),
    loadBookTitleLookup(),
  ]);

  const vault = buildMarkdownVaultFiles(collected.state, {
    includeMediaLinks: false,
    bookLookup,
  });

  // Concatenate cleanly into one readable document (stripping per-file YAML blocks after README)
  const sections: string[] = [];
  for (const f of vault.files) {
    if (f.relativePath === 'README.md') {
      sections.push(f.content.trim());
      continue;
    }
    const stripped = f.content.replace(/^---\n[\s\S]*?\n---\n+/, '').trim();
    if (stripped) {
      sections.push(stripped);
    }
  }
  const combined = `${sections.join('\n\n---\n\n')}\n`;
  const stamp = new Date().toISOString().slice(0, 10);
  const safeName = sanitizeVaultPathSegment(`Resonance-${stamp}`, 'Resonance');
  const destPath = `${EXPORTS_ROOT_DIR}${safeName}.md`;
  await FileSystem.writeAsStringAsync(destPath, combined, {
    encoding: FileSystem.EncodingType.UTF8,
  });

  let shared = false;
  try {
    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(destPath, {
        mimeType: 'text/markdown',
        dialogTitle: 'Share Resonance Markdown',
        UTI: 'net.daringfireball.markdown',
      });
      shared = true;
    }
  } catch {
    // non-fatal
  }

  return {
    path: destPath,
    sizeBytes: utf8Encoder.encode(combined).byteLength,
    entryCount: vault.stats.entryCount,
    highlightCount: vault.stats.highlightCount,
    shared,
  };
}
