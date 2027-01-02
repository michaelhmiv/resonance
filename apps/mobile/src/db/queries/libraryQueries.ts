/**
 * Library (voice-of-the-Church + Personal Library) data access — the Word
 * tab's Library surface.
 *
 * Library works are stored in `books` with `type = 'voice'`, grouped under a
 * `package_id` (a Book Package or a Personal Library collection shelf).
 * User-imported works carry `source = 'personal'` and rich editable metadata
 * in `personal_books`. Passages carry `translation IS NULL` and an optional
 * `division` chapter/section heading.
 *
 * (design spec §6.2, §3.3; chunking-spec.md §7)
 */

import * as FileSystem from 'expo-file-system/legacy';
import type {
  ChunkedPassage,
  LibraryBook,
  LibraryPackage,
  LibraryPassage,
  PersonalEmbeddingStatus,
  PersonalSourceFormat,
  PersonalSourceOrigin,
  PersonalSyncStatus,
  PersonalWorkMetadata,
  PersonalWorkMetadataPatch,
} from '@resonance/core';
import { getDatabase } from '../database';
import { recordTombstone } from './tombstoneQueries';

export type { LibraryBook, LibraryPackage, LibraryPassage };

interface BookJoinedRow {
  id: string;
  title: string | null;
  author: string | null;
  era: string | null;
  package_id: string | null;
  source: string | null;
  source_format: string | null;
  collection: string | null;
  tags_json: string | null;
  notes: string | null;
  include_in_resonance: number | null;
  embedding_status: string | null;
  embedded_chunks: number | null;
  total_chunks: number | null;
  ocr_required: number | null;
  sync_status?: string | null;
  source_origin?: string | null;
  cover_uri?: string | null;
  cover_color?: string | null;
}

interface PersonalBookFullRow extends BookJoinedRow {
  source_filename: string;
  local_file_path: string | null;
  file_size_bytes: number;
  file_hash: string;
  content_sha256?: string | null;
  source_uri?: string | null;
  source_mtime_ms?: number | null;
  embedding_model: string | null;
  last_error: string | null;
  warnings_json: string | null;
  imported_at: number;
  updated_at: number;
}

function safeParseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function personalPackageIdForCollection(collection: string): string {
  const slug = collection
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `personal_${slug || 'library'}`;
}

/** A friendly label for a package id, falling back to the raw id. */
function packageLabel(packageId: string, collectionName?: string | null): string {
  if (collectionName && collectionName.trim().length > 0) {
    return collectionName.trim();
  }
  const map: Record<string, string> = {
    seeded: 'Seed Library',
    fathers: 'The Fathers',
    'church-fathers': 'The Church Fathers',
    medieval: 'Medieval Voices',
    'medieval-mystics': 'Medieval & Contemplative Voices',
    reformation: 'Reformation',
    'reformation-puritans': 'Reformation & Devotional Classics',
    modern: 'Modern Voices',
    'modern-witnesses': 'Modern Witnesses',
    'witnesses-all': 'Voices of the Church',
    personal_library: 'Personal Library',
  };
  if (map[packageId]) return map[packageId];
  if (packageId.startsWith('personal_')) {
    return packageId
      .slice('personal_'.length)
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return packageId.replace(/[_-]+/g, ' ');
}

function normalizeSourceOrigin(raw: string | null | undefined): PersonalSourceOrigin {
  if (
    raw === 'google_drive_saf' ||
    raw === 'folder_sync' ||
    raw === 'paste' ||
    raw === 'local'
  ) {
    return raw;
  }
  return 'local';
}

function normalizeSyncStatus(raw: string | null | undefined): PersonalSyncStatus {
  return raw === 'needs_source_file' ? 'needs_source_file' : 'ready';
}

function rowToLibraryBook(r: BookJoinedRow): LibraryBook {
  const isPersonal = r.source === 'personal' || r.source_format !== null;
  return {
    id: r.id,
    title: r.title,
    author: r.author,
    era: r.era,
    package_id: r.package_id,
    source: r.source,
    isPersonal,
    sourceFormat: (r.source_format as PersonalSourceFormat | null) ?? null,
    collection: r.collection,
    tags: safeParseStringArray(r.tags_json),
    notes: r.notes,
    includeInResonance:
      r.include_in_resonance === null ? true : r.include_in_resonance !== 0,
    embeddingStatus: (r.embedding_status as PersonalEmbeddingStatus | null) ?? null,
    embeddedChunks: r.embedded_chunks ?? 0,
    totalChunks: r.total_chunks ?? 0,
    ocrRequired: r.ocr_required === 1,
    syncStatus: isPersonal ? normalizeSyncStatus(r.sync_status) : null,
    sourceOrigin: isPersonal ? normalizeSourceOrigin(r.source_origin) : null,
    coverUri: r.cover_uri ?? null,
    coverColor: r.cover_color ?? null,
  };
}

function rowToPersonalMeta(r: PersonalBookFullRow): PersonalWorkMetadata {
  return {
    bookId: r.id,
    title: r.title ?? r.source_filename,
    author: r.author ?? '',
    era: r.era ?? 'Personal',
    collection: r.collection ?? 'Personal Library',
    tags: safeParseStringArray(r.tags_json),
    notes: r.notes ?? '',
    sourceFormat: (r.source_format as PersonalSourceFormat) ?? 'txt',
    sourceFilename: r.source_filename,
    localFilePath: r.local_file_path,
    fileSizeBytes: r.file_size_bytes ?? 0,
    fileHash: r.file_hash,
    contentSha256: r.content_sha256 ?? null,
    sourceOrigin: normalizeSourceOrigin(r.source_origin),
    sourceUri: r.source_uri ?? null,
    sourceMtimeMs: r.source_mtime_ms ?? null,
    syncStatus: normalizeSyncStatus(r.sync_status),
    includeInResonance: r.include_in_resonance !== 0,
    embeddingStatus: (r.embedding_status as PersonalEmbeddingStatus) ?? 'pending',
    embeddedChunks: r.embedded_chunks ?? 0,
    totalChunks: r.total_chunks ?? 0,
    embeddingModel: r.embedding_model,
    lastError: r.last_error,
    ocrRequired: r.ocr_required === 1,
    warnings: safeParseStringArray(r.warnings_json),
    importedAt: r.imported_at,
    coverUri: r.cover_uri ?? null,
    coverColor: r.cover_color ?? null,
    updatedAt: r.updated_at,
  };
}

const PERSONAL_BOOK_SELECT_COLS = `
  b.id, b.title, b.author, b.era, b.package_id, b.source,
  pb.source_format, pb.source_filename, pb.local_file_path,
  pb.file_size_bytes, pb.file_hash, pb.content_sha256,
  pb.source_origin, pb.source_uri, pb.source_mtime_ms, pb.sync_status,
  pb.collection, pb.tags_json,
  pb.notes, pb.include_in_resonance, pb.embedding_status,
  pb.embedded_chunks, pb.total_chunks, pb.embedding_model,
  pb.last_error, pb.ocr_required, pb.warnings_json,
  pb.cover_uri, pb.cover_color,
  pb.imported_at, pb.updated_at
`;

/**
 * Returns all installed Library (voice + personal) works, grouped by package
 * or personal collection shelf. Personal shelves are listed first so newly
 * imported user works are immediately discoverable.
 */
export async function getLibraryPackages(): Promise<LibraryPackage[]> {
  const db = getDatabase();
  if (!db) return [];
  try {
    const rows = await db.getAllAsync<BookJoinedRow>(
      `SELECT b.id, b.title, b.author, b.era, b.package_id, b.source,
              pb.source_format, pb.collection, pb.tags_json, pb.notes,
              pb.include_in_resonance, pb.embedding_status,
              pb.embedded_chunks, pb.total_chunks, pb.ocr_required,
              pb.sync_status, pb.source_origin, pb.cover_uri, pb.cover_color
       FROM books b
       LEFT JOIN personal_books pb ON pb.book_id = b.id
       WHERE b.type = 'voice'
       ORDER BY COALESCE(b.package_id, 'zzz'), COALESCE(b.title, b.id);`
    );
    const groups = new Map<string, { label: string; isPersonal: boolean; books: LibraryBook[] }>();
    for (const r of rows) {
      const key = r.package_id ?? 'ungrouped';
      const isPersonal = r.source === 'personal' || key.startsWith('personal_');
      const existing = groups.get(key) ?? {
        label: packageLabel(key, r.collection),
        isPersonal,
        books: [],
      };
      existing.books.push(rowToLibraryBook(r));
      groups.set(key, existing);
    }
    return Array.from(groups.entries())
      .sort(([aKey, aVal], [bKey, bVal]) => {
        if (aVal.isPersonal !== bVal.isPersonal) return aVal.isPersonal ? -1 : 1;
        return aKey.localeCompare(bKey);
      })
      .map(([packageId, entry]) => ({
        package_id: packageId,
        label: entry.label,
        books: entry.books,
      }));
  } catch {
    return [];
  }
}

/** A single Library work by id, or null. */
export async function getLibraryBook(bookId: string): Promise<LibraryBook | null> {
  const db = getDatabase();
  if (!db) return null;
  try {
    const row = await db.getFirstAsync<BookJoinedRow>(
      `SELECT b.id, b.title, b.author, b.era, b.package_id, b.source,
              pb.source_format, pb.collection, pb.tags_json, pb.notes,
              pb.include_in_resonance, pb.embedding_status,
              pb.embedded_chunks, pb.total_chunks, pb.ocr_required,
              pb.sync_status, pb.source_origin, pb.cover_uri, pb.cover_color
       FROM books b
       LEFT JOIN personal_books pb ON pb.book_id = b.id
       WHERE b.id = ? AND b.type = 'voice';`,
      [bookId]
    );
    return row ? rowToLibraryBook(row) : null;
  } catch {
    return null;
  }
}

/** All passages for a Library work, ordered by their stable id/chunk. */
export async function getLibraryPassages(bookId: string): Promise<LibraryPassage[]> {
  const db = getDatabase();
  if (!db) return [];
  try {
    return await db.getAllAsync<LibraryPassage>(
      `SELECT id, book_id, chapter, verse_start, verse_end, text, translation, chunk_id, division
       FROM passages
       WHERE book_id = ?
       ORDER BY id;`,
      [bookId]
    );
  } catch {
    return [];
  }
}

// ── Personal Library CRUD & Vector Storage ──────────────────────────────────

export async function getPersonalWorks(): Promise<PersonalWorkMetadata[]> {
  const db = getDatabase();
  if (!db) return [];
  try {
    const rows = await db.getAllAsync<PersonalBookFullRow>(
      `SELECT ${PERSONAL_BOOK_SELECT_COLS}
       FROM personal_books pb
       JOIN books b ON b.id = pb.book_id
       WHERE pb.updated_at >= 0
       ORDER BY pb.updated_at DESC;`
    );
    return rows.map(rowToPersonalMeta);
  } catch {
    return [];
  }
}

export async function getPersonalWork(bookId: string): Promise<PersonalWorkMetadata | null> {
  const db = getDatabase();
  if (!db) return null;
  try {
    const row = await db.getFirstAsync<PersonalBookFullRow>(
      `SELECT ${PERSONAL_BOOK_SELECT_COLS}
       FROM personal_books pb
       JOIN books b ON b.id = pb.book_id
       WHERE pb.book_id = ?;`,
      [bookId]
    );
    return row ? rowToPersonalMeta(row) : null;
  } catch {
    return null;
  }
}

export async function findPersonalWorkByHash(
  fileHash: string
): Promise<PersonalWorkMetadata | null> {
  return findPersonalWorkByAnyHash({ fileHash });
}

/**
 * Find an existing personal work (including restored metadata stubs) by either
 * cryptographic SHA-256 (`content_sha256`) or legacy FNV64 (`file_hash`).
 */
export async function findPersonalWorkByAnyHash(params: {
  contentSha256?: string | null;
  fileHash?: string | null;
}): Promise<PersonalWorkMetadata | null> {
  const db = getDatabase();
  if (!db) return null;
  const sha = params.contentSha256?.trim().toLowerCase() || null;
  const fnv = params.fileHash?.trim() || null;
  if (!sha && !fnv) return null;

  try {
    if (sha && fnv) {
      const row = await db.getFirstAsync<PersonalBookFullRow>(
        `SELECT ${PERSONAL_BOOK_SELECT_COLS}
         FROM personal_books pb
         JOIN books b ON b.id = pb.book_id
         WHERE pb.content_sha256 = ? OR pb.file_hash = ? OR pb.file_hash = ?
         LIMIT 1;`,
        [sha, sha, fnv]
      );
      return row ? rowToPersonalMeta(row) : null;
    }
    if (sha) {
      const row = await db.getFirstAsync<PersonalBookFullRow>(
        `SELECT ${PERSONAL_BOOK_SELECT_COLS}
         FROM personal_books pb
         JOIN books b ON b.id = pb.book_id
         WHERE pb.content_sha256 = ? OR pb.file_hash = ?
         LIMIT 1;`,
        [sha, sha]
      );
      return row ? rowToPersonalMeta(row) : null;
    }
    const row = await db.getFirstAsync<PersonalBookFullRow>(
      `SELECT ${PERSONAL_BOOK_SELECT_COLS}
       FROM personal_books pb
       JOIN books b ON b.id = pb.book_id
       WHERE pb.file_hash = ?
       LIMIT 1;`,
      [fnv]
    );
    return row ? rowToPersonalMeta(row) : null;
  } catch {
    return null;
  }
}

export async function findPersonalWorkBySourceUri(
  sourceUri: string
): Promise<PersonalWorkMetadata | null> {
  const db = getDatabase();
  if (!db || !sourceUri) return null;
  try {
    const row = await db.getFirstAsync<PersonalBookFullRow>(
      `SELECT ${PERSONAL_BOOK_SELECT_COLS}
       FROM personal_books pb
       JOIN books b ON b.id = pb.book_id
       WHERE pb.source_uri = ?
       LIMIT 1;`,
      [sourceUri]
    );
    return row ? rowToPersonalMeta(row) : null;
  } catch {
    return null;
  }
}

/** Silently update the last known source URI/mtime/hash when a file moved or renamed in Drive. */
export async function updatePersonalWorkSourceLink(
  bookId: string,
  patch: {
    sourceUri?: string | null;
    sourceMtimeMs?: number | null;
    sourceOrigin?: PersonalSourceOrigin;
    contentSha256?: string | null;
    sourceFilename?: string | null;
  }
): Promise<void> {
  const db = getDatabase();
  if (!db) return;
  try {
    await db.runAsync(
      `UPDATE personal_books
       SET source_uri = COALESCE(?, source_uri),
           source_mtime_ms = COALESCE(?, source_mtime_ms),
           source_origin = COALESCE(?, source_origin),
           content_sha256 = COALESCE(?, content_sha256),
           source_filename = COALESCE(?, source_filename)
       WHERE book_id = ?;`,
      [
        patch.sourceUri ?? null,
        patch.sourceMtimeMs ?? null,
        patch.sourceOrigin ?? null,
        patch.contentSha256 ? patch.contentSha256.trim().toLowerCase() || null : null,
        patch.sourceFilename ?? null,
        bookId,
      ]
    );
  } catch {
    // Non-fatal bookkeeping
  }
}

export interface SavePersonalWorkInput {
  bookId: string;
  title: string;
  author: string;
  era: string;
  collection: string;
  tags: string[];
  notes: string;
  sourceFormat: PersonalSourceFormat;
  sourceFilename: string;
  localFilePath: string | null;
  fileSizeBytes: number;
  fileHash: string;
  contentSha256?: string | null;
  sourceOrigin?: PersonalSourceOrigin;
  sourceUri?: string | null;
  sourceMtimeMs?: number | null;
  syncStatus?: PersonalSyncStatus;
  includeInResonance: boolean;
  ocrRequired: boolean;
  warnings: string[];
  chunks: ChunkedPassage[];
  coverUri?: string | null;
  coverColor?: string | null;
  importedAt?: number;
  updatedAt?: number;
}

function sqlLiteral(value: string): string {
  return `'${value.replace(/\u0000/g, '').replace(/'/g, "''")}'`;
}

/**
 * Persist a newly imported (or stub-hydrated) personal work and all its chunks
 * into `books`, `passages`, and `personal_books` using 400-row batched
 * multi-value INSERTs so large books import in milliseconds without holding a
 * long SQLite lock.
 */
export async function savePersonalWork(
  input: SavePersonalWorkInput
): Promise<PersonalWorkMetadata> {
  const db = getDatabase();
  if (!db) throw new Error('Database not initialized');

  const now = Date.now();
  const importedAt = input.importedAt ?? now;
  const updatedAt = input.updatedAt ?? now;
  const packageId = personalPackageIdForCollection(input.collection);
  const syncStatus: PersonalSyncStatus = input.syncStatus ?? 'ready';
  const sourceOrigin: PersonalSourceOrigin = input.sourceOrigin ?? 'local';

  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `INSERT OR REPLACE INTO books (id, title, author, era, package_id, type, translation, source)
       VALUES (?, ?, ?, ?, ?, 'voice', NULL, 'personal');`,
      [
        input.bookId,
        input.title.trim() || input.sourceFilename,
        input.author.trim() || null,
        input.era.trim() || 'Personal',
        packageId,
      ]
    );

    // Clear old passages/vectors if replacing/hydrating an existing personal work ID
    await db.runAsync(`DELETE FROM passage_vectors WHERE book_id = ?;`, [input.bookId]);
    await db.runAsync(`DELETE FROM passages WHERE book_id = ?;`, [input.bookId]);

    const BATCH = 400;
    const bookIdSql = sqlLiteral(input.bookId);
    for (let start = 0; start < input.chunks.length; start += BATCH) {
      const slice = input.chunks.slice(start, start + BATCH);
      const values = slice
        .map((chunk) => {
          const ch = chunk.chapter ?? 1;
          const divSql = chunk.division ? sqlLiteral(chunk.division) : 'NULL';
          return `(${bookIdSql}, ${ch}, NULL, NULL, ${sqlLiteral(chunk.text)}, NULL, ${chunk.chunkIndex}, ${divSql})`;
        })
        .join(', ');
      await db.execAsync(
        `INSERT INTO passages (book_id, chapter, verse_start, verse_end, text, translation, chunk_id, division) VALUES ${values};`
      );
    }

    await db.runAsync(
      `INSERT OR REPLACE INTO personal_books (
         book_id, source_format, source_filename, local_file_path,
         file_size_bytes, file_hash, content_sha256, source_origin,
         source_uri, source_mtime_ms, sync_status,
         collection, tags_json, notes,
         include_in_resonance, embedding_status, embedded_chunks,
         total_chunks, embedding_model, last_error, ocr_required,
         warnings_json, cover_uri, cover_color, imported_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, NULL, NULL, ?, ?, ?, ?, ?, ?);`,
      [
        input.bookId,
        input.sourceFormat,
        input.sourceFilename,
        input.localFilePath,
        input.fileSizeBytes,
        input.fileHash,
        input.contentSha256 ? input.contentSha256.trim().toLowerCase() || null : null,
        sourceOrigin,
        input.sourceUri ?? null,
        input.sourceMtimeMs ?? null,
        syncStatus,
        input.collection.trim() || 'Personal Library',
        JSON.stringify(input.tags),
        input.notes.trim(),
        input.includeInResonance ? 1 : 0,
        input.chunks.length,
        input.ocrRequired ? 1 : 0,
        JSON.stringify(input.warnings),
        input.coverUri ?? null,
        input.coverColor ?? null,
        importedAt,
        updatedAt,
      ]
    );
  });

  const saved = await getPersonalWork(input.bookId);
  if (!saved) throw new Error('Failed to load saved personal work');
  return saved;
}

/**
 * Persist a lightweight metadata stub for a restored personal book whose source
 * binary lives in the user's Google Drive / connected folder. Preserves the
 * exact original `book_id` and hashes so folder sync hydrates it in place and
 * reconnects 100% of highlights, margin notes, bookmarks, and reading progress.
 */
export async function savePersonalWorkStub(
  input: Omit<SavePersonalWorkInput, 'chunks' | 'localFilePath' | 'syncStatus'>
): Promise<PersonalWorkMetadata> {
  return savePersonalWork({
    ...input,
    localFilePath: null,
    syncStatus: 'needs_source_file',
    chunks: [],
  });
}

/** Update user-editable metadata for an imported personal work. */
export async function updatePersonalWorkMetadata(
  bookId: string,
  patch: PersonalWorkMetadataPatch
): Promise<PersonalWorkMetadata | null> {
  const db = getDatabase();
  if (!db) return null;
  const existing = await getPersonalWork(bookId);
  if (!existing) return null;

  const nextTitle = patch.title !== undefined ? patch.title.trim() || existing.title : existing.title;
  const nextAuthor = patch.author !== undefined ? patch.author.trim() : existing.author;
  const nextEra = patch.era !== undefined ? patch.era.trim() || 'Personal' : existing.era;
  const nextCollection =
    patch.collection !== undefined
      ? patch.collection.trim() || 'Personal Library'
      : existing.collection;
  const nextTags = patch.tags !== undefined ? patch.tags : existing.tags;
  const nextNotes = patch.notes !== undefined ? patch.notes.trim() : existing.notes;
  const nextInclude =
    patch.includeInResonance !== undefined
      ? patch.includeInResonance
      : existing.includeInResonance;
  const nextCoverUri =
    patch.coverUri !== undefined ? patch.coverUri : (existing.coverUri ?? null);
  const nextCoverColor =
    patch.coverColor !== undefined ? patch.coverColor : (existing.coverColor ?? null);
  const nextPackageId = personalPackageIdForCollection(nextCollection);
  const now = Date.now();

  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `UPDATE books
       SET title = ?, author = ?, era = ?, package_id = ?
       WHERE id = ?;`,
      [nextTitle, nextAuthor || null, nextEra, nextPackageId, bookId]
    );
    await db.runAsync(
      `UPDATE personal_books
       SET collection = ?, tags_json = ?, notes = ?, include_in_resonance = ?,
           cover_uri = ?, cover_color = ?, updated_at = ?
       WHERE book_id = ?;`,
      [
        nextCollection,
        JSON.stringify(nextTags),
        nextNotes,
        nextInclude ? 1 : 0,
        nextCoverUri,
        nextCoverColor,
        now,
        bookId,
      ]
    );
  });

  return getPersonalWork(bookId);
}

/** Delete a personal work, its passages, vectors, and managed local file copy. */
export async function deletePersonalWork(bookId: string): Promise<boolean> {
  const db = getDatabase();
  if (!db) return false;
  const existing = await getPersonalWork(bookId);

  try {
    await db.withTransactionAsync(async () => {
      await db.runAsync(`DELETE FROM passage_vectors WHERE book_id = ?;`, [bookId]);
      await db.runAsync(`DELETE FROM passages WHERE book_id = ?;`, [bookId]);
      await db.runAsync(`DELETE FROM personal_books WHERE book_id = ?;`, [bookId]);
      await db.runAsync(`DELETE FROM books WHERE id = ?;`, [bookId]);
      await recordTombstone('personal_book', bookId, db);
    });

    if (existing?.localFilePath) {
      try {
        const info = await FileSystem.getInfoAsync(existing.localFilePath);
        if (info.exists) {
          await FileSystem.deleteAsync(existing.localFilePath, { idempotent: true });
        }
      } catch {
        // non-fatal file cleanup
      }
    }
    if (existing?.coverUri && existing.coverUri.includes('personal_library/covers/')) {
      try {
        const info = await FileSystem.getInfoAsync(existing.coverUri);
        if (info.exists) {
          await FileSystem.deleteAsync(existing.coverUri, { idempotent: true });
        }
      } catch {
        // non-fatal cover cleanup
      }
    }
    return true;
  } catch {
    return false;
  }
}

export async function updatePersonalEmbeddingState(
  bookId: string,
  state: {
    status: PersonalEmbeddingStatus;
    embeddedChunks: number;
    totalChunks?: number;
    modelId?: string | null;
    error?: string | null;
  }
): Promise<void> {
  const db = getDatabase();
  if (!db) return;
  await db.runAsync(
    `UPDATE personal_books
     SET embedding_status = ?,
         embedded_chunks = ?,
         total_chunks = COALESCE(?, total_chunks),
         embedding_model = COALESCE(?, embedding_model),
         last_error = ?,
         updated_at = ?
     WHERE book_id = ?;`,
    [
      state.status,
      state.embeddedChunks,
      state.totalChunks ?? null,
      state.modelId ?? null,
      state.error ?? null,
      Date.now(),
      bookId,
    ]
  );
}

export async function savePassageVectorInt8(params: {
  passageId: number;
  bookId: string;
  modelId: string;
  dim: number;
  scale: number;
  quantized: Int8Array;
}): Promise<void> {
  const db = getDatabase();
  if (!db) return;
  const blob = new Uint8Array(
    params.quantized.buffer,
    params.quantized.byteOffset,
    params.quantized.byteLength
  );
  await db.runAsync(
    `INSERT OR REPLACE INTO passage_vectors (passage_id, book_id, model_id, dim, scale, vector_int8, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?);`,
    [
      params.passageId,
      params.bookId,
      params.modelId,
      params.dim,
      params.scale,
      blob,
      Date.now(),
    ]
  );
}

export interface PassageVectorBatchItem {
  passageId: number;
  dim: number;
  scale: number;
  quantized: Int8Array;
}

/**
 * Persist up to 32 passage vectors in a single SQLite transaction so Stage 2
 * embedding commits in O(chunks / 32) transactions instead of one per passage.
 */
export async function savePassageVectorsBatchInt8(
  bookId: string,
  modelId: string,
  items: PassageVectorBatchItem[]
): Promise<void> {
  if (items.length === 0) return;
  const db = getDatabase();
  if (!db) return;
  const now = Date.now();
  await db.withTransactionAsync(async () => {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const blob = new Uint8Array(
        item.quantized.buffer,
        item.quantized.byteOffset,
        item.quantized.byteLength
      );
      await db.runAsync(
        `INSERT OR REPLACE INTO passage_vectors (passage_id, book_id, model_id, dim, scale, vector_int8, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?);`,
        [item.passageId, bookId, modelId, item.dim, item.scale, blob, now]
      );
    }
  });
}

export async function clearPersonalWorkVectors(bookId: string): Promise<void> {
  const db = getDatabase();
  if (!db) return;
  await db.withTransactionAsync(async () => {
    await db.runAsync(`DELETE FROM passage_vectors WHERE book_id = ?;`, [bookId]);
    await db.runAsync(
      `UPDATE personal_books
       SET embedding_status = 'pending', embedded_chunks = 0, last_error = NULL, updated_at = ?
       WHERE book_id = ?;`,
      [Date.now(), bookId]
    );
  });
}

/** Return the set of passage IDs already embedded for a book + model so embedding resumes from checkpoint. */
export async function getEmbeddedPassageIdsForBook(
  bookId: string,
  modelId: string
): Promise<Set<number>> {
  const db = getDatabase();
  if (!db) return new Set();
  try {
    const rows = await db.getAllAsync<{ passage_id: number }>(
      `SELECT passage_id FROM passage_vectors WHERE book_id = ? AND model_id = ?;`,
      [bookId, modelId]
    );
    return new Set(rows.map((r) => r.passage_id));
  } catch {
    return new Set();
  }
}

/**
 * Return only passages missing a vector for `bookId` + `modelId` using an indexed
 * `LEFT JOIN` so resuming a large book never loads already-embedded passage text into RAM.
 */
export async function getUnembeddedPassagesForBook(
  bookId: string,
  modelId: string
): Promise<{
  unembedded: LibraryPassage[];
  embeddedCount: number;
  totalCount: number;
}> {
  const db = getDatabase();
  if (!db) return { unembedded: [], embeddedCount: 0, totalCount: 0 };
  try {
    const [countRow, embeddedRow, unembedded] = await Promise.all([
      db.getFirstAsync<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM passages WHERE book_id = ?;`,
        [bookId]
      ),
      db.getFirstAsync<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM passage_vectors WHERE book_id = ? AND model_id = ?;`,
        [bookId, modelId]
      ),
      db.getAllAsync<LibraryPassage>(
        `SELECT p.id, p.book_id, p.chapter, p.verse_start, p.verse_end, p.text, p.translation, p.chunk_id, p.division
         FROM passages p
         LEFT JOIN passage_vectors pv
           ON pv.book_id = p.book_id AND pv.model_id = ? AND pv.passage_id = p.id
         WHERE p.book_id = ? AND pv.passage_id IS NULL
         ORDER BY p.id;`,
        [modelId, bookId]
      ),
    ]);
    return {
      unembedded,
      embeddedCount: embeddedRow?.cnt ?? 0,
      totalCount: countRow?.cnt ?? unembedded.length,
    };
  } catch {
    return { unembedded: [], embeddedCount: 0, totalCount: 0 };
  }
}

