/**
 * Multimodal Life Diary Service & Store — local-first capture, offline-resilient
 * OpenRouter processing queue (Voice STT, Photo Vision/OCR + multimodal embed,
 * Smart Two-Tier Video analysis), and user-confirmed People directory.
 *
 * Every audio clip, photo, video, transcript, caption, and person link stays
 * stored locally in `FileSystem.documentDirectory/diary_media/` and SQLite.
 */

import { create } from 'zustand';
import * as FileSystem from 'expo-file-system/legacy';
import {
  createSegment,
  getSegmentJournalId,
  toParentDate,
} from '@resonance/core/segmentModel';
import {
  OPENROUTER_DIRECT_VIDEO_MAX_BYTES,
  modelSupportsDirectVideoInput,
} from '@resonance/core/embedding';
import {
  MAIN_JOURNAL_ID,
  type DiaryMediaItem,
  type DiaryMediaKind,
  type DiaryPerson,
  type DiaryProcessingStatus,
} from '@resonance/core/types';
import { getDatabase } from '../db/database';
import { recordTombstone } from '../db/queries/tombstoneQueries';
import { useJournalStore } from '../journal/journalStore';
import {
  isOpenRouterEnabledForFeature,
  useOpenRouterStore,
} from '../openrouter/openrouterStore';
import { notifyDurableDataChanged } from '../backup/backupDirtyNotifier';

const DIARY_MEDIA_ROOT = `${FileSystem.documentDirectory ?? ''}diary_media`;

async function ensureMediaDirs(): Promise<void> {
  for (const sub of ['', '/voice', '/photos', '/videos', '/thumbs']) {
    const dir = `${DIARY_MEDIA_ROOT}${sub}`;
    const info = await FileSystem.getInfoAsync(dir);
    if (!info.exists) {
      await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
    }
  }
}

function generateId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function guessAudioFormat(
  uri: string,
  mimeType: string
): 'm4a' | 'mp3' | 'wav' | 'mp4' | 'webm' | 'ogg' | 'flac' {
  const lower = `${uri} ${mimeType}`.toLowerCase();
  if (lower.includes('wav')) return 'wav';
  if (lower.includes('mp3') || lower.includes('mpeg')) return 'mp3';
  if (lower.includes('ogg')) return 'ogg';
  if (lower.includes('flac')) return 'flac';
  if (lower.includes('webm')) return 'webm';
  if (lower.includes('mp4')) return 'mp4';
  return 'm4a';
}

/** Build the rich searchable & embeddable text for a multimodal diary item. */
export function buildDiarySearchableText(item: {
  kind: DiaryMediaKind;
  caption?: string | null;
  transcript?: string | null;
  aiSummary?: string | null;
  ocrText?: string | null;
  locationLabel?: string | null;
  people?: Array<{ name: string }>;
}): string {
  const parts: string[] = [];
  if (item.caption?.trim()) parts.push(item.caption.trim());
  if (item.people && item.people.length > 0) {
    parts.push(`With ${item.people.map((p) => p.name).join(', ')}`);
  }
  if (item.locationLabel?.trim()) parts.push(`At ${item.locationLabel.trim()}`);
  if (item.transcript?.trim()) parts.push(item.transcript.trim());
  if (item.aiSummary?.trim()) parts.push(item.aiSummary.trim());
  if (item.ocrText?.trim()) parts.push(item.ocrText.trim());
  return parts.join('\n').trim();
}

export interface DiaryStorageStats {
  totalFiles: number;
  voiceCount: number;
  photoCount: number;
  videoCount: number;
  totalBytes: number;
  voiceBytes: number;
  photoBytes: number;
  videoBytes: number;
  thumbBytes: number;
  cacheBytes: number;
}

interface DiaryMediaStoreState {
  loaded: boolean;
  mediaBySegmentId: Record<string, DiaryMediaItem>;
  allMedia: DiaryMediaItem[];
  people: DiaryPerson[];
  processingQueueRunning: boolean;

  loadAll: () => Promise<void>;
  addVoiceNote: (params: {
    sourceUri: string;
    durationMs: number;
    mimeType?: string;
    parentDate?: string;
    waveformPeaks?: number[] | null;
  }) => Promise<DiaryMediaItem | null>;
  addPhotos: (params: {
    assets: Array<{
      uri: string;
      width?: number;
      height?: number;
      mimeType?: string | null;
      fileSize?: number;
    }>;
    parentDate?: string;
  }) => Promise<DiaryMediaItem[]>;
  addVideo: (params: {
    sourceUri: string;
    durationMs?: number | null;
    width?: number | null;
    height?: number | null;
    mimeType?: string | null;
    fileSize?: number | null;
    parentDate?: string;
  }) => Promise<DiaryMediaItem | null>;
  updateMediaFields: (
    mediaId: string,
    patch: {
      caption?: string | null;
      transcript?: string | null;
      aiSummary?: string | null;
      ocrText?: string | null;
      locationLabel?: string | null;
    }
  ) => Promise<boolean>;
  addPersonToMedia: (
    mediaId: string,
    name: string,
    relationship?: string | null
  ) => Promise<DiaryPerson | null>;
  linkPersonToSegment: (
    segmentId: string,
    name: string,
    relationship?: string | null
  ) => Promise<DiaryPerson | null>;
  removePersonFromMedia: (mediaId: string, personId: string) => Promise<void>;
  deleteMediaMemory: (mediaId: string) => Promise<void>;
  retryMediaProcessing: (mediaId: string) => Promise<void>;
  processPendingMediaQueue: (options?: { retryErrors?: boolean }) => Promise<void>;
  patchMediaItem: (mediaId: string, patch: Partial<DiaryMediaItem>) => void;
  processingPaused: boolean;
  pauseMediaQueue: () => void;
  resumeMediaQueue: () => void;
}

let queueInFlight = false;
let mediaQueuePaused = false;

async function queryAllDiaryMediaAndPeople(): Promise<{
  items: DiaryMediaItem[];
  bySeg: Record<string, DiaryMediaItem>;
  people: DiaryPerson[];
}> {
  const db = getDatabase();
  if (!db) return { items: [], bySeg: {}, people: [] };

  try {
    const [mediaRows, peopleRows, linkRows] = await Promise.all([
      db.getAllAsync<{
        id: string;
        segment_id: string;
        kind: DiaryMediaKind;
        local_uri: string;
        thumb_uri: string | null;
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
        waveform_json?: string | null;
        captured_at: number;
        processing_status: DiaryProcessingStatus;
        processing_error: string | null;
        ai_model_used: string | null;
        created_at: number;
        updated_at: number;
      }>(`SELECT * FROM diary_media ORDER BY captured_at DESC;`),
      db.getAllAsync<{
        id: string;
        name: string;
        relationship: string | null;
        created_at: number;
        memory_count: number;
      }>(
        `SELECT dp.id, dp.name, dp.relationship, dp.created_at,
                (SELECT COUNT(*) FROM diary_media_people dmp WHERE dmp.person_id = dp.id) +
                (SELECT COUNT(*) FROM journal_segment_people jsp WHERE jsp.person_id = dp.id)
                  AS memory_count
         FROM diary_people dp
         ORDER BY memory_count DESC, dp.name ASC;`
      ),
      db.getAllAsync<{ media_id: string; person_id: string }>(
        `SELECT media_id, person_id FROM diary_media_people;`
      ),
    ]);

    const people: DiaryPerson[] = peopleRows.map((p) => ({
      id: p.id,
      name: p.name,
      relationship: p.relationship,
      createdAt: p.created_at,
      memoryCount: p.memory_count,
    }));
    const personById = new Map(people.map((p) => [p.id, p]));
    const peopleByMedia = new Map<string, DiaryPerson[]>();
    for (const link of linkRows) {
      const person = personById.get(link.person_id);
      if (!person) continue;
      const list = peopleByMedia.get(link.media_id) ?? [];
      list.push(person);
      peopleByMedia.set(link.media_id, list);
    }

    const items: DiaryMediaItem[] = [];
    const bySeg: Record<string, DiaryMediaItem> = {};
    for (const r of mediaRows) {
      let waveformPeaks: number[] | null = null;
      if (r.waveform_json) {
        try {
          const parsed = JSON.parse(r.waveform_json);
          if (Array.isArray(parsed)) {
            waveformPeaks = parsed.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
          }
        } catch {
          waveformPeaks = null;
        }
      }
      const item: DiaryMediaItem = {
        id: r.id,
        segmentId: r.segment_id,
        kind: r.kind,
        localUri: r.local_uri,
        thumbUri: r.thumb_uri,
        mimeType: r.mime_type,
        byteSize: r.byte_size,
        durationMs: r.duration_ms,
        width: r.width,
        height: r.height,
        caption: r.caption,
        transcript: r.transcript,
        aiSummary: r.ai_summary,
        ocrText: r.ocr_text,
        momentType: r.moment_type,
        locationLabel: r.location_label,
        waveformPeaks,
        capturedAt: r.captured_at,
        processingStatus: r.processing_status,
        processingError: r.processing_error,
        aiModelUsed: r.ai_model_used,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        people: peopleByMedia.get(r.id) ?? [],
      };
      items.push(item);
      bySeg[item.segmentId] = item;
    }

    return { items, bySeg, people };
  } catch {
    return { items: [], bySeg: {}, people: [] };
  }
}

export async function createWorkingPhotoDataUri(
  localUri: string,
  maxWidth = 1280
): Promise<string> {
  const ImageManipulator = await import('expo-image-manipulator');
  const result = await ImageManipulator.manipulateAsync(
    localUri,
    [{ resize: { width: maxWidth } }],
    {
      compress: 0.78,
      format: ImageManipulator.SaveFormat.JPEG,
      base64: true,
    }
  );
  if (!result.base64) {
    throw new Error('Could not encode photo for OpenRouter Vision.');
  }
  return `data:image/jpeg;base64,${result.base64}`;
}

async function createPhotoThumbnail(localUri: string, mediaId: string): Promise<string> {
  try {
    const ImageManipulator = await import('expo-image-manipulator');
    const thumbDir = `${DIARY_MEDIA_ROOT}/thumbs`;
    await FileSystem.makeDirectoryAsync(thumbDir, { intermediates: true }).catch(() => {});
    const result = await ImageManipulator.manipulateAsync(
      localUri,
      [{ resize: { width: 480 } }],
      {
        compress: 0.72,
        format: ImageManipulator.SaveFormat.JPEG,
      }
    );
    const destThumb = `${thumbDir}/${mediaId}.jpg`;
    await FileSystem.copyAsync({ from: result.uri, to: destThumb });
    return destThumb;
  } catch {
    return localUri;
  }
}

const VOICE_UPLOAD_MAX_BYTES = 15 * 1024 * 1024;

async function readBase64WithinLimit(
  uri: string,
  maxBytes = VOICE_UPLOAD_MAX_BYTES
): Promise<string> {
  const info = await FileSystem.getInfoAsync(uri);
  const size = 'size' in info && typeof info.size === 'number' ? info.size : 0;
  if (size > maxBytes) {
    throw new Error(
      `Voice recording exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB transcription limit.`
    );
  }
  return FileSystem.readAsStringAsync(uri, {
    encoding: FileSystem.EncodingType.Base64,
  });
}

async function extractVideoKeyframeDataUris(
  localUri: string,
  durationMs: number | null
): Promise<string[]> {
  const VideoThumbnails = await import('expo-video-thumbnails');
  const totalMs = Math.max(3000, durationMs ?? 15000);
  const frameCount = totalMs > 30000 ? 6 : 4;
  const uris: string[] = [];

  for (let i = 0; i < frameCount; i++) {
    const ratio = i / (frameCount - 1);
    const time = Math.min(Math.max(200, Math.round(totalMs * ratio * 0.92)), totalMs);
    try {
      const thumb = await VideoThumbnails.getThumbnailAsync(localUri, {
        time,
        quality: 0.7,
      });
      const dataUri = await createWorkingPhotoDataUri(thumb.uri, 768);
      uris.push(dataUri);
    } catch {
      // Skip unreadable frame
    }
  }
  return uris;
}

async function getDirectoryBytes(dirUri: string): Promise<number> {
  try {
    const info = await FileSystem.getInfoAsync(dirUri);
    if (!info.exists || !info.isDirectory) return 0;
    const entries = await FileSystem.readDirectoryAsync(dirUri);
    let total = 0;
    for (const name of entries) {
      const childUri = dirUri.endsWith('/') ? `${dirUri}${name}` : `${dirUri}/${name}`;
      const child = await FileSystem.getInfoAsync(childUri);
      if (!child.exists) continue;
      if (child.isDirectory) {
        total += await getDirectoryBytes(childUri);
      } else if ('size' in child && typeof child.size === 'number') {
        total += child.size;
      }
    }
    return total;
  } catch {
    return 0;
  }
}

export async function getDiaryStorageStats(): Promise<DiaryStorageStats> {
  const empty: DiaryStorageStats = {
    totalFiles: 0,
    voiceCount: 0,
    photoCount: 0,
    videoCount: 0,
    totalBytes: 0,
    voiceBytes: 0,
    photoBytes: 0,
    videoBytes: 0,
    thumbBytes: 0,
    cacheBytes: 0,
  };
  const db = getDatabase();
  if (!db) return empty;
  try {
    const rows = await db.getAllAsync<{
      kind: DiaryMediaKind;
      cnt: number;
      bytes: number | null;
    }>(
      `SELECT kind, COUNT(*) AS cnt, SUM(byte_size) AS bytes
       FROM diary_media GROUP BY kind;`
    );
    let voiceCount = 0;
    let photoCount = 0;
    let videoCount = 0;
    let voiceBytes = 0;
    let photoBytes = 0;
    let videoBytes = 0;
    for (const r of rows) {
      const bytes = r.bytes ?? 0;
      if (r.kind === 'voice') {
        voiceCount = r.cnt;
        voiceBytes = bytes;
      } else if (r.kind === 'photo') {
        photoCount = r.cnt;
        photoBytes = bytes;
      } else if (r.kind === 'video') {
        videoCount = r.cnt;
        videoBytes = bytes;
      }
    }
    const [thumbBytes, cacheBytes] = await Promise.all([
      getDirectoryBytes(`${DIARY_MEDIA_ROOT}/thumbs`),
      FileSystem.cacheDirectory ? getDirectoryBytes(FileSystem.cacheDirectory) : Promise.resolve(0),
    ]);
    return {
      totalFiles: voiceCount + photoCount + videoCount,
      voiceCount,
      photoCount,
      videoCount,
      totalBytes: voiceBytes + photoBytes + videoBytes,
      voiceBytes,
      photoBytes,
      videoBytes,
      thumbBytes,
      cacheBytes,
    };
  } catch {
    return empty;
  }
}

/**
 * Safely clear temporary app cache files and orphaned video thumbnails ONLY.
 * Never touches durable voice, photo, or video files under `DIARY_MEDIA_ROOT`.
 */
export async function clearDiaryCaches(): Promise<{ freedBytes: number }> {
  let freedBytes = 0;

  if (FileSystem.cacheDirectory) {
    try {
      const entries = await FileSystem.readDirectoryAsync(FileSystem.cacheDirectory);
      for (const name of entries) {
        const uri = FileSystem.cacheDirectory.endsWith('/')
          ? `${FileSystem.cacheDirectory}${name}`
          : `${FileSystem.cacheDirectory}/${name}`;
        try {
          const info = await FileSystem.getInfoAsync(uri);
          if (!info.exists) continue;
          const size = info.isDirectory
            ? await getDirectoryBytes(uri)
            : 'size' in info && typeof info.size === 'number'
              ? info.size
              : 0;
          await FileSystem.deleteAsync(uri, { idempotent: true });
          freedBytes += size;
        } catch {
          // Skip locked cache entry
        }
      }
    } catch {
      // Cache directory unreadable
    }
  }

  // Delete orphaned thumbnails under DIARY_MEDIA_ROOT/thumbs only
  const db = getDatabase();
  if (db) {
    try {
      const thumbsDir = `${DIARY_MEDIA_ROOT}/thumbs`;
      const thumbsInfo = await FileSystem.getInfoAsync(thumbsDir);
      if (thumbsInfo.exists && thumbsInfo.isDirectory) {
        const rows = await db.getAllAsync<{ thumb_uri: string | null }>(
          `SELECT thumb_uri FROM diary_media WHERE thumb_uri IS NOT NULL;`
        );
        const liveNames = new Set<string>();
        for (const r of rows) {
          if (!r.thumb_uri) continue;
          const parts = r.thumb_uri.split('/');
          const base = parts[parts.length - 1];
          if (base) liveNames.add(base);
        }
        const entries = await FileSystem.readDirectoryAsync(thumbsDir);
        for (const name of entries) {
          if (liveNames.has(name)) continue;
          const uri = `${thumbsDir}/${name}`;
          try {
            const info = await FileSystem.getInfoAsync(uri);
            if (!info.exists) continue;
            const size = 'size' in info && typeof info.size === 'number' ? info.size : 0;
            await FileSystem.deleteAsync(uri, { idempotent: true });
            freedBytes += size;
          } catch {
            // Skip locked thumb
          }
        }
      }
    } catch {
      // Non-fatal
    }
  }

  return { freedBytes };
}

async function persistSegmentRowImmediately(seg: {
  id: string;
  journal_id?: string;
  page_id?: string | null;
  created_at: number;
  updated_at: number;
  segment_type: string;
  text: string | null;
  position_index: number;
  parent_date: string | null;
}): Promise<void> {
  const db = getDatabase();
  if (!db) return;
  await db.runAsync(
    `INSERT INTO journal_segments
       (id, journal_id, page_id, created_at, updated_at, segment_type, text, position_index, parent_date)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       journal_id = excluded.journal_id,
       page_id = excluded.page_id,
       updated_at = excluded.updated_at,
       segment_type = excluded.segment_type,
       text = excluded.text,
       position_index = excluded.position_index,
       parent_date = excluded.parent_date;`,
    [
      seg.id,
      seg.journal_id || MAIN_JOURNAL_ID,
      seg.page_id ?? null,
      seg.created_at,
      seg.updated_at,
      seg.segment_type,
      seg.text,
      seg.position_index,
      seg.parent_date,
    ]
  );
}

/** Resolve the currently active writable journal & optional binder page (falls back to Main if archived). */
function getActiveCaptureTarget(): { journalId: string; pageId: string | null } {
  const state = useJournalStore.getState();
  const active = state.journals.find((j) => j.id === state.activeJournalId);
  if (!active || active.archived_at != null) {
    return { journalId: MAIN_JOURNAL_ID, pageId: null };
  }
  const pageId =
    active.layout_mode === 'binder' && state.activePageId
      ? state.activePageId
      : null;
  return { journalId: active.id, pageId };
}

export const useDiaryMediaStore = create<DiaryMediaStoreState>((set, get) => ({
  loaded: false,
  mediaBySegmentId: {},
  allMedia: [],
  people: [],
  processingQueueRunning: false,
  processingPaused: false,

  pauseMediaQueue() {
    mediaQueuePaused = true;
    set({ processingPaused: true });
  },

  resumeMediaQueue() {
    mediaQueuePaused = false;
    set({ processingPaused: false });
    void get().processPendingMediaQueue();
  },

  async loadAll() {
    const { items, bySeg, people } = await queryAllDiaryMediaAndPeople();
    set({
      loaded: true,
      allMedia: items,
      mediaBySegmentId: bySeg,
      people,
    });
  },

  patchMediaItem(mediaId, patch) {
    set((state) => {
      let updated: DiaryMediaItem | null = null;
      const nextAll = state.allMedia.map((it) => {
        if (it.id !== mediaId) return it;
        updated = { ...it, ...patch };
        return updated;
      });
      if (!updated) return state;
      const item = updated as DiaryMediaItem;
      return {
        allMedia: nextAll,
        mediaBySegmentId: {
          ...state.mediaBySegmentId,
          [item.segmentId]: item,
        },
      };
    });
  },

  async addVoiceNote({ sourceUri, durationMs, mimeType = 'audio/m4a', parentDate, waveformPeaks = null }) {
    const db = getDatabase();
    if (!db) return null;
    await ensureMediaDirs();

    const mediaId = generateId('dm');
    const ext = guessAudioFormat(sourceUri, mimeType);
    const destUri = `${DIARY_MEDIA_ROOT}/voice/${mediaId}.${ext}`;
    await FileSystem.copyAsync({ from: sourceUri, to: destUri });
    const info = await FileSystem.getInfoAsync(destUri);
    const byteSize = 'size' in info && typeof info.size === 'number' ? info.size : 0;

    const now = Date.now();
    const dateStr = parentDate ?? toParentDate(new Date(now));
    const journalState = useJournalStore.getState();
    const { journalId: targetJournalId, pageId: targetPageId } =
      getActiveCaptureTarget();
    const nextPos = journalState.segments.filter(
      (s) => getSegmentJournalId(s) === targetJournalId
    ).length;
    const seg = createSegment('voice', '', nextPos, dateStr, {
      journal_id: targetJournalId,
      page_id: targetPageId,
    });
    journalState.insertSegment(seg);
    // Flush segment row immediately so diary_media FK constraint succeeds under PRAGMA foreign_keys = ON
    await persistSegmentRowImmediately(seg);

    const orState = useOpenRouterStore.getState();
    const cloudVoiceReady =
      orState.hasKey &&
      orState.routingMode === 'cloud_with_fallback' &&
      !orState.creditsExhausted &&
      isOpenRouterEnabledForFeature('voice', 'journal');
    const initialStatus: DiaryProcessingStatus = cloudVoiceReady ? 'queued' : 'ready';
    const waveformJson =
      waveformPeaks && waveformPeaks.length > 0 ? JSON.stringify(waveformPeaks) : null;

    await db.runAsync(
      `INSERT INTO diary_media (
         id, segment_id, kind, local_uri, thumb_uri, mime_type, byte_size,
         duration_ms, waveform_json, captured_at, processing_status, created_at, updated_at
       ) VALUES (?, ?, 'voice', ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        mediaId,
        seg.id,
        destUri,
        mimeType,
        byteSize,
        Math.round(durationMs),
        waveformJson,
        now,
        initialStatus,
        now,
        now,
      ]
    );

    await get().loadAll();
    notifyDurableDataChanged('diary_media');
    if (cloudVoiceReady) {
      void get().processPendingMediaQueue();
    }
    return get().mediaBySegmentId[seg.id] ?? null;
  },

  async addPhotos({ assets, parentDate }) {
    const db = getDatabase();
    if (!db || assets.length === 0) return [];
    await ensureMediaDirs();

    const orState = useOpenRouterStore.getState();
    const cloudVisualReady =
      orState.hasKey &&
      orState.routingMode === 'cloud_with_fallback' &&
      !orState.creditsExhausted &&
      isOpenRouterEnabledForFeature('photosAndVideos', 'journal');
    const initialStatus: DiaryProcessingStatus = cloudVisualReady ? 'queued' : 'ready';

    const insertedSegIds: string[] = [];
    for (const asset of assets) {
      const mediaId = generateId('dm');
      const extMatch = asset.uri.match(/\.([a-zA-Z0-9]+)(?:\?|$)/);
      const ext = (extMatch?.[1] ?? 'jpg').toLowerCase();
      const destUri = `${DIARY_MEDIA_ROOT}/photos/${mediaId}.${ext}`;
      await FileSystem.copyAsync({ from: asset.uri, to: destUri });
      const info = await FileSystem.getInfoAsync(destUri);
      const byteSize =
        'size' in info && typeof info.size === 'number'
          ? info.size
          : (asset.fileSize ?? 0);
      const thumbUri = await createPhotoThumbnail(destUri, mediaId);

      const now = Date.now();
      const dateStr = parentDate ?? toParentDate(new Date(now));
      const journalState = useJournalStore.getState();
      const { journalId: targetJournalId, pageId: targetPageId } =
        getActiveCaptureTarget();
      const nextPos = journalState.segments.filter(
        (s) => getSegmentJournalId(s) === targetJournalId
      ).length;
      const seg = createSegment('photo', '', nextPos, dateStr, {
        journal_id: targetJournalId,
        page_id: targetPageId,
      });
      journalState.insertSegment(seg);
      await persistSegmentRowImmediately(seg);

      await db.runAsync(
        `INSERT INTO diary_media (
           id, segment_id, kind, local_uri, thumb_uri, mime_type, byte_size,
           width, height, captured_at, processing_status, created_at, updated_at
         ) VALUES (?, ?, 'photo', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [
          mediaId,
          seg.id,
          destUri,
          thumbUri,
          asset.mimeType ?? 'image/jpeg',
          byteSize,
          asset.width ?? null,
          asset.height ?? null,
          now,
          initialStatus,
          now,
          now,
        ]
      );
      insertedSegIds.push(seg.id);
    }

    const created: DiaryMediaItem[] = [];
    if (insertedSegIds.length > 0) {
      await get().loadAll();
      const bySeg = get().mediaBySegmentId;
      for (const segId of insertedSegIds) {
        const item = bySeg[segId];
        if (item) created.push(item);
      }
      notifyDurableDataChanged('diary_media');
    }
    if (cloudVisualReady) {
      void get().processPendingMediaQueue();
    }
    return created;
  },

  async addVideo({
    sourceUri,
    durationMs = null,
    width = null,
    height = null,
    mimeType = 'video/mp4',
    fileSize = null,
    parentDate,
  }) {
    const db = getDatabase();
    if (!db) return null;
    await ensureMediaDirs();

    const mediaId = generateId('dm');
    const extMatch = sourceUri.match(/\.([a-zA-Z0-9]+)(?:\?|$)/);
    const ext = (extMatch?.[1] ?? 'mp4').toLowerCase();
    const destUri = `${DIARY_MEDIA_ROOT}/videos/${mediaId}.${ext}`;
    await FileSystem.copyAsync({ from: sourceUri, to: destUri });
    const info = await FileSystem.getInfoAsync(destUri);
    const byteSize =
      'size' in info && typeof info.size === 'number'
        ? info.size
        : (fileSize ?? 0);

    let thumbUri: string | null = null;
    try {
      const VideoThumbnails = await import('expo-video-thumbnails');
      const thumb = await VideoThumbnails.getThumbnailAsync(destUri, {
        time: 500,
        quality: 0.75,
      });
      const destThumb = `${DIARY_MEDIA_ROOT}/thumbs/${mediaId}.jpg`;
      await FileSystem.copyAsync({ from: thumb.uri, to: destThumb });
      thumbUri = destThumb;
    } catch {
      thumbUri = null;
    }

    const now = Date.now();
    const dateStr = parentDate ?? toParentDate(new Date(now));
    const journalState = useJournalStore.getState();
    const { journalId: targetJournalId, pageId: targetPageId } =
      getActiveCaptureTarget();
    const nextPos = journalState.segments.filter(
      (s) => getSegmentJournalId(s) === targetJournalId
    ).length;
    const seg = createSegment('video', '', nextPos, dateStr, {
      journal_id: targetJournalId,
      page_id: targetPageId,
    });
    journalState.insertSegment(seg);
    await persistSegmentRowImmediately(seg);

    const orState = useOpenRouterStore.getState();
    const cloudVisualReady =
      orState.hasKey &&
      orState.routingMode === 'cloud_with_fallback' &&
      !orState.creditsExhausted &&
      isOpenRouterEnabledForFeature('photosAndVideos', 'journal');
    const initialStatus: DiaryProcessingStatus = cloudVisualReady ? 'queued' : 'ready';

    await db.runAsync(
      `INSERT INTO diary_media (
         id, segment_id, kind, local_uri, thumb_uri, mime_type, byte_size,
         duration_ms, width, height, captured_at, processing_status, created_at, updated_at
       ) VALUES (?, ?, 'video', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        mediaId,
        seg.id,
        destUri,
        thumbUri,
        mimeType ?? 'video/mp4',
        byteSize,
        durationMs != null ? Math.round(durationMs) : null,
        width,
        height,
        now,
        initialStatus,
        now,
        now,
      ]
    );

    await get().loadAll();
    notifyDurableDataChanged('diary_media');
    if (cloudVisualReady) {
      void get().processPendingMediaQueue();
    }
    return get().mediaBySegmentId[seg.id] ?? null;
  },

  async updateMediaFields(mediaId, patch) {
    const db = getDatabase();
    if (!db) return false;
    const current = get().allMedia.find((m) => m.id === mediaId);
    if (!current) return false;

    const next = {
      caption: patch.caption !== undefined ? patch.caption : current.caption,
      transcript: patch.transcript !== undefined ? patch.transcript : current.transcript,
      aiSummary: patch.aiSummary !== undefined ? patch.aiSummary : current.aiSummary,
      ocrText: patch.ocrText !== undefined ? patch.ocrText : current.ocrText,
      locationLabel:
        patch.locationLabel !== undefined ? patch.locationLabel : current.locationLabel,
    };

    const now = Date.now();
    await db.runAsync(
      `UPDATE diary_media
       SET caption = ?, transcript = ?, ai_summary = ?, ocr_text = ?,
           location_label = ?, updated_at = ?
       WHERE id = ?;`,
      [
        next.caption,
        next.transcript,
        next.aiSummary,
        next.ocrText,
        next.locationLabel,
        now,
        mediaId,
      ]
    );

    const searchable = buildDiarySearchableText({
      kind: current.kind,
      ...next,
      people: current.people,
    });
    useJournalStore.getState().updateSegmentText(current.segmentId, searchable);
    await get().loadAll();
    notifyDurableDataChanged('diary_media');

    if (searchable.length >= 12) {
      void import('../embedding/resonanceService').then(({ storeSegmentVector }) =>
        storeSegmentVector(current.segmentId, searchable)
      );
    }
    return true;
  },

  async addPersonToMedia(mediaId, name, relationship = null) {
    const db = getDatabase();
    if (!db) return null;
    const cleaned = name.trim();
    if (!cleaned) return null;

    const current = get().allMedia.find((m) => m.id === mediaId);
    if (!current) return null;

    let person = await db.getFirstAsync<{
      id: string;
      name: string;
      relationship: string | null;
      created_at: number;
    }>(`SELECT * FROM diary_people WHERE name = ? COLLATE NOCASE;`, [cleaned]);

    if (!person) {
      const id = generateId('per');
      const now = Date.now();
      await db.runAsync(
        `INSERT INTO diary_people (id, name, relationship, created_at)
         VALUES (?, ?, ?, ?);`,
        [id, cleaned, relationship?.trim() || null, now]
      );
      person = {
        id,
        name: cleaned,
        relationship: relationship?.trim() || null,
        created_at: now,
      };
    }

    await db.runAsync(
      `INSERT OR IGNORE INTO diary_media_people (media_id, person_id) VALUES (?, ?);`,
      [mediaId, person.id]
    );
    await db.runAsync(
      `INSERT OR IGNORE INTO journal_segment_people (segment_id, person_id) VALUES (?, ?);`,
      [current.segmentId, person.id]
    );

    await get().loadAll();
    const updated = get().allMedia.find((m) => m.id === mediaId);
    if (updated) {
      const searchable = buildDiarySearchableText(updated);
      useJournalStore.getState().updateSegmentText(updated.segmentId, searchable);
      if (searchable.length >= 12) {
        void import('../embedding/resonanceService').then(({ storeSegmentVector }) =>
          storeSegmentVector(updated.segmentId, searchable)
        );
      }
    }
    notifyDurableDataChanged('diary_media');

    return {
      id: person.id,
      name: person.name,
      relationship: person.relationship,
      createdAt: person.created_at,
    };
  },

  async linkPersonToSegment(segmentId, name, relationship = null) {
    const db = getDatabase();
    if (!db) return null;
    const cleaned = name.trim();
    if (!cleaned) return null;

    let person = await db.getFirstAsync<{
      id: string;
      name: string;
      relationship: string | null;
      created_at: number;
    }>(`SELECT * FROM diary_people WHERE name = ? COLLATE NOCASE;`, [cleaned]);

    if (!person) {
      const id = generateId('per');
      const now = Date.now();
      await db.runAsync(
        `INSERT INTO diary_people (id, name, relationship, created_at)
         VALUES (?, ?, ?, ?);`,
        [id, cleaned, relationship?.trim() || null, now]
      );
      person = {
        id,
        name: cleaned,
        relationship: relationship?.trim() || null,
        created_at: now,
      };
    }

    await db.runAsync(
      `INSERT OR IGNORE INTO journal_segment_people (segment_id, person_id) VALUES (?, ?);`,
      [segmentId, person.id]
    );
    await get().loadAll();
    notifyDurableDataChanged('diary_media');

    return {
      id: person.id,
      name: person.name,
      relationship: person.relationship,
      createdAt: person.created_at,
    };
  },

  async removePersonFromMedia(mediaId, personId) {
    const db = getDatabase();
    if (!db) return;
    const current = get().allMedia.find((m) => m.id === mediaId);
    if (!current) return;

    await db.runAsync(
      `DELETE FROM diary_media_people WHERE media_id = ? AND person_id = ?;`,
      [mediaId, personId]
    );
    await db.runAsync(
      `DELETE FROM journal_segment_people WHERE segment_id = ? AND person_id = ?;`,
      [current.segmentId, personId]
    );
    await get().loadAll();

    const updated = get().allMedia.find((m) => m.id === mediaId);
    if (updated) {
      const searchable = buildDiarySearchableText(updated);
      useJournalStore.getState().updateSegmentText(updated.segmentId, searchable);
    }
    notifyDurableDataChanged('diary_media');
  },

  async deleteMediaMemory(mediaId) {
    const db = getDatabase();
    if (!db) return;
    const current = get().allMedia.find((m) => m.id === mediaId);
    if (!current) return;

    // Clean local files
    await FileSystem.deleteAsync(current.localUri, { idempotent: true }).catch(() => {});
    if (current.thumbUri && current.thumbUri !== current.localUri) {
      await FileSystem.deleteAsync(current.thumbUri, { idempotent: true }).catch(() => {});
    }

    await db.runAsync(`DELETE FROM diary_media WHERE id = ?;`, [mediaId]);
    await recordTombstone('diary_media', mediaId, db);
    useJournalStore.getState().deleteSegment(current.segmentId);
    await get().loadAll();
    notifyDurableDataChanged('diary_media');
  },

  async retryMediaProcessing(mediaId) {
    const db = getDatabase();
    if (!db) return;
    await db.runAsync(
      `UPDATE diary_media
       SET processing_status = 'queued', processing_error = NULL, updated_at = ?
       WHERE id = ?;`,
      [Date.now(), mediaId]
    );
    await get().loadAll();
    void get().processPendingMediaQueue({ retryErrors: true });
  },

  async processPendingMediaQueue(options) {
    if (queueInFlight || mediaQueuePaused) return;
    const db = getDatabase();
    if (!db) return;

    const orState = useOpenRouterStore.getState();
    if (!orState.hasKey || orState.routingMode !== 'cloud_with_fallback' || orState.creditsExhausted) {
      return;
    }

    queueInFlight = true;
    set({ processingQueueRunning: true });

    try {
      const { items } = await queryAllDiaryMediaAndPeople();
      const pending = items.filter((m) => {
        if (m.processingStatus === 'queued' || m.processingStatus === 'processing') {
          return true;
        }
        return Boolean(options?.retryErrors && m.processingStatus === 'error');
      });

      const [
        {
          OpenRouterApiError,
          analyzePhotoViaOpenRouter,
          analyzeVideoViaOpenRouter,
          transcribeAudioViaOpenRouter,
        },
        { embedMultimodalMemory },
        { storeSegmentVector },
      ] = await Promise.all([
        import('../openrouter/openrouterClient'),
        import('../embedding/embeddingService'),
        import('../embedding/resonanceService'),
      ]);

      for (const item of pending) {
        if (mediaQueuePaused) break;
        // Respect per-feature OpenRouter toggles
        if (item.kind === 'voice' && !isOpenRouterEnabledForFeature('voice', 'journal')) {
          continue;
        }
        if (
          (item.kind === 'photo' || item.kind === 'video') &&
          !isOpenRouterEnabledForFeature('photosAndVideos', 'journal')
        ) {
          continue;
        }

        const processingAt = Date.now();
        await db.runAsync(
          `UPDATE diary_media
           SET processing_status = 'processing', processing_error = NULL, updated_at = ?
           WHERE id = ?;`,
          [processingAt, item.id]
        );
        get().patchMediaItem(item.id, {
          processingStatus: 'processing',
          processingError: null,
          updatedAt: processingAt,
        });

        try {
          if (item.kind === 'voice') {
            const base64Audio = await readBase64WithinLimit(item.localUri);
            const format = guessAudioFormat(item.localUri, item.mimeType);
            const { text, modelUsed } = await transcribeAudioViaOpenRouter({
              base64Audio,
              format,
            });
            const now = Date.now();
            await db.runAsync(
              `UPDATE diary_media
               SET transcript = ?, ai_model_used = ?, processing_status = 'ready',
                   processing_error = NULL, updated_at = ?
               WHERE id = ?;`,
              [text, modelUsed, now, item.id]
            );
            get().patchMediaItem(item.id, {
              transcript: text,
              aiModelUsed: modelUsed,
              processingStatus: 'ready',
              processingError: null,
              updatedAt: now,
            });
            const searchable = buildDiarySearchableText({
              ...item,
              transcript: text,
            });
            useJournalStore.getState().updateSegmentText(item.segmentId, searchable);
            if (searchable.length >= 12) {
              await storeSegmentVector(item.segmentId, searchable);
            }
          } else if (item.kind === 'photo') {
            const imageDataUri = await createWorkingPhotoDataUri(item.localUri, 1280);
            const analysis = await analyzePhotoViaOpenRouter({
              imageDataUri,
              userCaption: item.caption,
              peopleNames: item.people.map((p) => p.name),
            });
            const now = Date.now();
            await db.runAsync(
              `UPDATE diary_media
               SET ai_summary = ?, ocr_text = ?, moment_type = ?, ai_model_used = ?,
                   processing_status = 'ready', processing_error = NULL, updated_at = ?
               WHERE id = ?;`,
              [
                analysis.sceneSummary || null,
                analysis.visibleTextOcr || null,
                analysis.momentType || null,
                analysis.modelUsed,
                now,
                item.id,
              ]
            );
            get().patchMediaItem(item.id, {
              aiSummary: analysis.sceneSummary || null,
              ocrText: analysis.visibleTextOcr || null,
              momentType: analysis.momentType || null,
              aiModelUsed: analysis.modelUsed,
              processingStatus: 'ready',
              processingError: null,
              updatedAt: now,
            });
            const searchable = buildDiarySearchableText({
              ...item,
              aiSummary: analysis.sceneSummary,
              ocrText: analysis.visibleTextOcr,
            });
            useJournalStore.getState().updateSegmentText(item.segmentId, searchable);
            if (searchable.length >= 4 || imageDataUri) {
              const { modelId, vector } = await embedMultimodalMemory({
                text: searchable,
                imageDataUri,
              });
              if (vector) {
                await storeSegmentVector(item.segmentId, searchable, {
                  modelId,
                  vector,
                });
              }
            }
          } else if (item.kind === 'video') {
            const visionModel = useOpenRouterStore.getState().visionModel;
            const useDirectVideo =
              item.byteSize > 0 &&
              item.byteSize <= OPENROUTER_DIRECT_VIDEO_MAX_BYTES &&
              modelSupportsDirectVideoInput(visionModel);

            let analysis;
            if (useDirectVideo) {
              try {
                const videoB64 = await FileSystem.readAsStringAsync(item.localUri, {
                  encoding: FileSystem.EncodingType.Base64,
                });
                const mime = item.mimeType || 'video/mp4';
                analysis = await analyzeVideoViaOpenRouter({
                  videoDataUri: `data:${mime};base64,${videoB64}`,
                  userCaption: item.caption,
                  peopleNames: item.people.map((p) => p.name),
                });
              } catch {
                // Automatic fallback to local keyframes if provider rejects direct video
                const frames = await extractVideoKeyframeDataUris(
                  item.localUri,
                  item.durationMs
                );
                analysis = await analyzeVideoViaOpenRouter({
                  frameDataUris: frames,
                  userCaption: item.caption,
                  peopleNames: item.people.map((p) => p.name),
                });
              }
            } else {
              const frames = await extractVideoKeyframeDataUris(
                item.localUri,
                item.durationMs
              );
              analysis = await analyzeVideoViaOpenRouter({
                frameDataUris: frames,
                userCaption: item.caption,
                peopleNames: item.people.map((p) => p.name),
              });
            }

            const now = Date.now();
            await db.runAsync(
              `UPDATE diary_media
               SET ai_summary = ?, transcript = ?, ocr_text = ?, moment_type = ?,
                   ai_model_used = ?, processing_status = 'ready',
                   processing_error = NULL, updated_at = ?
               WHERE id = ?;`,
              [
                analysis.sceneSummary || null,
                analysis.spokenTranscript || null,
                analysis.visibleTextOcr || null,
                analysis.momentType || null,
                analysis.modelUsed,
                now,
                item.id,
              ]
            );
            get().patchMediaItem(item.id, {
              aiSummary: analysis.sceneSummary || null,
              transcript: analysis.spokenTranscript || null,
              ocrText: analysis.visibleTextOcr || null,
              momentType: analysis.momentType || null,
              aiModelUsed: analysis.modelUsed,
              processingStatus: 'ready',
              processingError: null,
              updatedAt: now,
            });
            const searchable = buildDiarySearchableText({
              ...item,
              aiSummary: analysis.sceneSummary,
              transcript: analysis.spokenTranscript,
              ocrText: analysis.visibleTextOcr,
            });
            useJournalStore.getState().updateSegmentText(item.segmentId, searchable);
            if (searchable.length >= 12) {
              await storeSegmentVector(item.segmentId, searchable);
            }
          }
        } catch (err) {
          if (err instanceof OpenRouterApiError && err.code === 'network') {
            // Stay queued offline so we auto-process seamlessly on reconnect!
            const now = Date.now();
            await db.runAsync(
              `UPDATE diary_media
               SET processing_status = 'queued',
                   processing_error = 'Waiting for connection…',
                   updated_at = ?
               WHERE id = ?;`,
              [now, item.id]
            );
            get().patchMediaItem(item.id, {
              processingStatus: 'queued',
              processingError: 'Waiting for connection…',
              updatedAt: now,
            });
            break;
          }
          if (err instanceof OpenRouterApiError && err.code === 'insufficient_credits') {
            const now = Date.now();
            await db.runAsync(
              `UPDATE diary_media
               SET processing_status = 'queued',
                   processing_error = 'Paused — OpenRouter credits exhausted.',
                   updated_at = ?
               WHERE id = ?;`,
              [now, item.id]
            );
            get().patchMediaItem(item.id, {
              processingStatus: 'queued',
              processingError: 'Paused — OpenRouter credits exhausted.',
              updatedAt: now,
            });
            break;
          }
          const msg = err instanceof Error ? err.message : 'Processing failed.';
          const now = Date.now();
          await db.runAsync(
            `UPDATE diary_media
             SET processing_status = 'error', processing_error = ?, updated_at = ?
             WHERE id = ?;`,
            [msg, now, item.id]
          );
          get().patchMediaItem(item.id, {
            processingStatus: 'error',
            processingError: msg,
            updatedAt: now,
          });
        }

        notifyDurableDataChanged('diary_media');
      }
    } finally {
      queueInFlight = false;
      set({ processingQueueRunning: false });
    }
  },
}));
