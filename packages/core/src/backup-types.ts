/**
 * Shared types & constants for Resonance User-Owned Cloud Backup & Sync.
 *
 * Locked invariants (see BRIEF.md & neon-recommendations.md):
 *  - Zero user data on Resonance servers, ever.
 *  - No expo-secure-store credentials in backups, ever (Q4).
 *  - Word-tab durable facts included in core state (Q1).
 *  - Diary media metadata always included; binary media opt-in (Q2).
 *  - Personal library metadata always included; source files default-on Wi-Fi;
 *    OCR'd PDFs preserve extracted passage text (Q3).
 *  - Versioned format with hard reject on formatVersion > SUPPORTED (Q19).
 */

export const BACKUP_FORMAT_VERSION = 4;
export const SUPPORTED_BACKUP_FORMAT_VERSION = 4;

/** Retain tombstones for 90 days before pruning (Q7). */
export const TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

/** Retain at most 2 pre-restore local safety snapshots (Q12). */
export const MAX_PRE_RESTORE_SNAPSHOTS = 2;

/** Surface persistent auth/quota error indicator after 48 hours (Q18). */
export const BACKUP_ERROR_BADGE_THRESHOLD_MS = 48 * 60 * 60 * 1000;

/**
 * Explicit allowlist of portable `app_settings` keys (Q4).
 *
 * Strictly EXCLUDES:
 *  - `cross_references` (large seeded asset)
 *  - `personal_library_folder_uri` / `personal_library_folder_label` (device-specific Android SAF URIs)
 *  - `personal_batch_queue_v1` / `openrouter_reembed_pending_job_v1` (transient job state)
 *  - `or_wallet_meta_json` & all `expo-secure-store` credentials
 *  - `backup_*` local sync cursors/device IDs
 *  - device-local security/UI prefs (`privacy_screen_enabled`, `app_lock_grace_ms`, `reduce_motion`, `scroll_positions_json`, `recent_journal_searches_json`)
 */
export const PORTABLE_SETTINGS_ALLOWLIST: readonly string[] = [
  'reading_font_size',
  'reading_translation',
  'theme',
  'theme_schedule_enabled',
  'theme_night_start',
  'theme_night_end',
  'theme_night_mode',
  'text_scale',
  'smart_typography',
  'show_word_count',
  'collapse_long_entries',
  'startup_behavior',
  'binder_sort',
  'binder_view_mode',
  'reader_prefs_v2',
  'auto_embed_personal_files',
  'personal_auto_scan_frequency',
  'personal_auto_import_enabled',
  'or_quality_tier',
  'or_routing_mode',
  'or_features_json',
  'or_embedding_model',
  'or_reranker_model',
  'or_canonical_model',
  'or_transcription_model',
  'or_vision_model',
  'or_zdr_deny',
  'or_monthly_budget_usd',
] as const;

export const PORTABLE_SETTINGS_SET: ReadonlySet<string> = new Set(
  PORTABLE_SETTINGS_ALLOWLIST
);

// ── Encryption envelope types (Q8, Q9) ──────────────────────────────────────

export type BackupEncryptionMode = 'none' | 'passphrase-v1';

export interface WrappedKeySlot {
  /** Hex-encoded 16-byte random salt for PBKDF2-SHA256. */
  saltHex: string;
  /** PBKDF2 iteration count (e.g. 100_000). */
  iterations: number;
  /** Base64-encoded XChaCha20-Poly1305 ciphertext (24B nonce || 32B key || 16B tag). */
  wrappedKeyB64: string;
}

export interface BackupCryptoHeader {
  mode: 'passphrase-v1';
  cipher: 'xchacha20-poly1305';
  kdf: 'pbkdf2-sha256';
  passphraseSlot: WrappedKeySlot;
  recoverySlot: WrappedKeySlot;
}

// ── Durable table row shapes (mirroring SQLite schema v6–v11) ───────────────

export interface BackupJournal {
  id: string;
  name: string;
  is_main: number;
  /** Layout mode (added in format v3; defaults to 'stream' on v1/v2 import). */
  layout_mode?: 'stream' | 'binder';
  archived_at: number | null;
  sort_order: number;
  /** Custom appearance (added in format v4). */
  accent_color?: string | null;
  icon?: string | null;
  created_at: number;
  updated_at: number;
}

export interface BackupJournalSection {
  id: string;
  journal_id: string;
  name: string;
  sort_order: number;
  /** Nested folder parent & soft-delete Trash timestamp (added in format v4). */
  parent_section_id?: string | null;
  deleted_at?: number | null;
  created_at: number;
  updated_at: number;
}

export interface BackupJournalPage {
  id: string;
  journal_id: string;
  section_id: string | null;
  title: string;
  sort_order: number;
  /** Pin & soft-delete Trash timestamp (added in format v4). */
  pinned?: number;
  deleted_at?: number | null;
  created_at: number;
  updated_at: number;
}

export interface BackupJournalSegment {
  id: string;
  /** Journal assignment (added in format v2; defaults to 'main' on v1 import). */
  journal_id?: string;
  /** Binder page assignment (added in format v3; null on stream journals / v1–v2 import). */
  page_id?: string | null;
  created_at: number;
  updated_at: number;
  segment_type:
    | 'text'
    | 'date_divider'
    | 'verse_day'
    | 'footnote'
    | 'resonance_cards'
    | 'voice'
    | 'photo'
    | 'video';
  text: string | null;
  position_index: number;
  parent_date: string | null;
  /** Star & soft-delete Trash timestamp (added in format v4). */
  starred?: number;
  deleted_at?: number | null;
}

export interface BackupHighlight {
  id: string;
  verse_ref: string;
  color: string;
  created_at: number;
  start_offset: number | null;
  end_offset: number | null;
  selected_text: string | null;
  note_text: string | null;
  note_updated_at: number | null;
  updated_at: number | null;
  book_id: string | null;
  chapter_id: string | null;
  quote_prefix: string | null;
  quote_suffix: string | null;
  tags_json: string;
  style: string;
}

export interface BackupAnnotation {
  id: string;
  verse_ref: string;
  translation: string;
  text: string;
  created_at: number;
}

export interface BackupBookmark {
  id: string;
  verse_ref: string;
  created_at: number;
  label: string | null;
  book_id: string | null;
  chapter_id: string | null;
}

export interface BackupReadingProgress {
  book_id: string;
  chapter_id: string | null;
  chapter_index: number;
  block_index: number;
  verse_number: number | null;
  scroll_pct: number;
  updated_at: number;
}

export interface BackupReadingEvent {
  id: string;
  book_id: string;
  chapter: number;
  verse_ref: string;
  created_at: number;
}

export interface BackupResonanceEvent {
  id: string;
  event_type: string;
  source_node_id: string | null;
  source_type: string | null;
  source_id: string | null;
  payload: string;
  created_at: number;
}

export interface BackupDiaryPerson {
  id: string;
  name: string;
  relationship: string | null;
  created_at: number;
}

export interface BackupDiaryMedia {
  id: string;
  segment_id: string;
  kind: 'voice' | 'photo' | 'video';
  /** Relative filename inside diary_media/{voice|photos|videos}/ (device-independent). */
  relative_path: string;
  thumb_relative_path: string | null;
  /** SHA-256 of the binary media file (for content-addressed blob matching). */
  file_sha256: string | null;
  thumb_sha256: string | null;
  mime_type: string;
  byte_size: number;
  duration_ms: number | null;
  width: number | null;
  height: number | null;
  caption: string | null;
  transcript: string | null;
  ai_summary: string | null;
  ocr_text: string | null;
  moment_type: string | null;
  location_label: string | null;
  captured_at: number;
  processing_status: 'queued' | 'processing' | 'ready' | 'error';
  ai_model_used: string | null;
  /** Downsampled waveform amplitude peaks JSON array (added in format v4). */
  waveform_json?: string | null;
  created_at: number;
  updated_at: number;
}

export interface BackupDiaryMediaPerson {
  media_id: string;
  person_id: string;
}

export interface BackupJournalSegmentPerson {
  segment_id: string;
  person_id: string;
}

export interface BackupOcrPassage {
  chapter: number;
  chunk_id: number;
  division: string | null;
  text: string;
}

export interface BackupPersonalBook {
  book_id: string;
  title: string;
  author: string | null;
  era: string | null;
  package_id: string | null;
  source_format: string;
  source_filename: string;
  file_size_bytes: number;
  /** Legacy FNV64 content fingerprint (never overwritten by SHA-256). */
  file_hash: string;
  /** Cryptographic SHA-256 hex of raw source bytes for move/restore re-linking. */
  content_sha256?: string | null;
  /** Origin (`'local' | 'folder_sync' | 'google_drive_saf' | 'paste'`). */
  source_origin?: string | null;
  collection: string;
  tags_json: string;
  notes: string;
  include_in_resonance: number;
  ocr_required: number;
  warnings_json: string;
  imported_at: number;
  updated_at: number;
  /** Personal library cover customization (added in format v4). */
  cover_uri?: string | null;
  cover_color?: string | null;
  /**
   * Preserved extracted passage text for `ocr_required = 1` scanned PDFs (Q3)
   * so users never pay twice for cloud OCR after restore.
   */
  ocr_passages?: BackupOcrPassage[];
}

export interface BackupPinnedEcho {
  id: string;
  source_kind: string;
  source_id: string;
  source_excerpt: string;
  target_kind: string;
  target_id: string;
  target_ref: string;
  target_book_id: string | null;
  target_chapter: number | null;
  target_verse: number | null;
  target_passage_id: number | null;
  target_text: string;
  why_summary: string | null;
  created_at: number;
  updated_at: number;
}

export type TombstoneEntityType =
  | 'journal'
  | 'journal_section'
  | 'journal_page'
  | 'journal_segment'
  | 'highlight'
  | 'annotation'
  | 'bookmark'
  | 'personal_book'
  | 'diary_media'
  | 'diary_person'
  | 'pinned_echo';

export interface BackupTombstone {
  entity_type: TombstoneEntityType;
  entity_id: string;
  deleted_at: number;
}

export interface BackupDurableState {
  formatVersion: number;
  schemaVersion: number;
  exportedAt: number;
  deviceId: string;
  /** Journal records (added in format v2; omitted in v1 backups). */
  journals?: BackupJournal[];
  /** Quiet Binder section records (added in format v3; omitted in v1–v2 backups). */
  journalSections?: BackupJournalSection[];
  /** Quiet Binder page records (added in format v3; omitted in v1–v2 backups). */
  journalPages?: BackupJournalPage[];
  journalSegments: BackupJournalSegment[];
  highlights: BackupHighlight[];
  annotations: BackupAnnotation[];
  bookmarks: BackupBookmark[];
  readingProgress: BackupReadingProgress[];
  readingEvents: BackupReadingEvent[];
  resonanceEvents: BackupResonanceEvent[];
  diaryPeople: BackupDiaryPerson[];
  diaryMedia: BackupDiaryMedia[];
  diaryMediaPeople: BackupDiaryMediaPerson[];
  journalSegmentPeople: BackupJournalSegmentPerson[];
  personalBooks: BackupPersonalBook[];
  /** Pinned / saved favorite Echo connections (added in format v4). */
  pinnedEchoes?: BackupPinnedEcho[];
  portableSettings: Record<string, string>;
  tombstones: BackupTombstone[];
}

// ── Manifest & Blob Descriptors ─────────────────────────────────────────────

export type BackupBlobKind = 'personal_book' | 'diary_media' | 'diary_thumb';

export interface BackupBlobDescriptor {
  sha256: string;
  kind: BackupBlobKind;
  /** Archive entry path (e.g. `blobs/personal/<sha256>.pdf` or `.enc`). */
  archivePath: string;
  /** Extension without dot (e.g. `pdf`, `epub`, `m4a`, `jpg`). */
  ext: string;
  bytes: number;
  encrypted: boolean;
  /** Associated entity ID (book_id or media_id). */
  entityId: string;
}

export interface BackupCounts {
  journals?: number;
  journalSections?: number;
  journalPages?: number;
  journalSegments: number;
  highlights: number;
  annotations: number;
  bookmarks: number;
  personalBooks: number;
  diaryMedia: number;
  blobs: number;
  totalBlobBytes: number;
}

export interface BackupManifest {
  formatVersion: number;
  appVersion: string;
  schemaVersion: number;
  createdAt: number;
  deviceId: string;
  encryption: BackupEncryptionMode;
  crypto?: BackupCryptoHeader;
  /** Filename of the state entry in the archive (`state.json` or `state.json.enc`). */
  stateEntry: string;
  /** SHA-256 hex of the plaintext JSON state bytes (verified after decrypt). */
  stateSha256: string;
  counts: BackupCounts;
  blobs: BackupBlobDescriptor[];
}

/** Remote manifest stored in Google Drive `appDataFolder` (Q16 split layout). */
export interface DriveRemoteManifest {
  formatVersion: number;
  appVersion: string;
  schemaVersion: number;
  revision: number;
  updatedAt: number;
  deviceId: string;
  encryption: BackupEncryptionMode;
  crypto?: BackupCryptoHeader;
  stateFileId: string;
  stateSha256: string;
  counts: BackupCounts;
  /** Content-addressed map: sha256 -> Drive fileId + metadata. */
  blobIndex: Record<
    string,
    {
      fileId: string;
      kind: BackupBlobKind;
      ext: string;
      bytes: number;
      encrypted: boolean;
      entityId: string;
    }
  >;
}

// ── Options, Results & Provider Interface ───────────────────────────────────

export interface BackupScopeOptions {
  includePersonalFiles: boolean;
  includeDiaryMedia: boolean;
  /** Whether to encrypt this export/backup. */
  encrypt: boolean;
}

export interface RestoreOptions {
  /** Apply portable settings from the backup (Q11). */
  applySettings: boolean;
  /** Honor sync tombstones (false for manual restore, true for two-way sync; Q7). */
  honorTombstones: boolean;
  /** Last synced timestamp on this device (used for Q6 conflict detection). */
  lastSyncedAt?: number | null;
}

export interface MergeConflict {
  entityType: 'journal_segment';
  originalId: string;
  conflictCopyId: string;
  parentDate: string | null;
}

export interface RestoreSummary {
  journalAdded: number;
  journalUpdated: number;
  journalConflictsPreserved: number;
  highlightsMerged: number;
  annotationsMerged: number;
  bookmarksMerged: number;
  personalBooksAdded: number;
  personalBooksRestoredFiles: number;
  /** Count of restored personal books saved as metadata stubs awaiting connected folder re-hydration. */
  personalBooksStubbed?: number;
  diaryMediaRestoredFiles: number;
  settingsApplied: boolean;
  snapshotPath: string | null;
  conflicts: MergeConflict[];
}

export interface BackupProviderAccount {
  email: string | null;
  displayName?: string | null;
}

/**
 * Pluggable cloud backup provider contract (Google Drive first; iCloud Drive later).
 */
export interface BackupProvider {
  readonly id: 'google_drive' | 'icloud_drive';
  readonly label: string;
  connect(): Promise<BackupProviderAccount>;
  disconnect(): Promise<void>;
  getConnectedAccount(): Promise<BackupProviderAccount | null>;
  getRemoteManifest(): Promise<DriveRemoteManifest | null>;
  uploadState(
    bytes: Uint8Array,
    existingFileId?: string | null
  ): Promise<{ fileId: string }>;
  downloadState(fileId: string): Promise<Uint8Array>;
  uploadBlobFromFile(params: {
    sha256: string;
    localPath: string;
    mimeType?: string;
  }): Promise<{ fileId: string }>;
  downloadBlobToFile(params: {
    fileId: string;
    destPath: string;
  }): Promise<void>;
  uploadManifest(
    manifest: DriveRemoteManifest,
    existingFileId?: string | null
  ): Promise<{ fileId: string }>;
  deleteRemoteBackup(): Promise<void>;
}
