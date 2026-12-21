/**
 * Settings store — every user preference, persisted to the local
 * `app_settings` key/value table. Nothing here ever leaves the device.
 *
 * The defaults are deliberately quiet and reverent: embeddings on (pure
 * local math), the reflection LLM off, cream paper, a calm medium serif
 * for reading.
 *
 * Accessibility options actually affect the app: `textScale` and
 * `readingFontSize` are consumed via `useReadingTextStyle()` by the
 * reading surfaces (Journal, Word) so the Settings choices are live.
 *
 * (design spec §8.2 — Settings; implementation plan Task 7.1)
 */

import { create } from 'zustand';
import type { TextStyle } from 'react-native';

import { getDatabase } from '../db/database';
import { notifyDurableDataChanged } from '../backup/backupDirtyNotifier';
import type { EmbeddingModelId } from '@resonance/core';
import type { LlmModelId } from '@resonance/core';
import { serifText, useThemeColors, type ThemePreference } from '@resonance/theme';

// ── Setting value types ───────────────────────────────────────────────────

export type TextScale = 'small' | 'medium' | 'large' | 'extra_large';
export type ReadingFontSize = 'small' | 'medium' | 'large';
export type ThemeMode = ThemePreference;
export type TranslationPref = 'WEB' | 'KJV';

export type StartupBehavior = 'resume_last' | 'always_today';
export type ThemeNightTarget = 'dark' | 'warm_night';

export interface Settings {
  /** Which embedding model is active for the resonance layer. */
  embeddingModel: EmbeddingModelId;
  /** Opt-in reflection (LLM) layer. Off by default. */
  llmEnabled: boolean;
  /** Which LLM model is used when llmEnabled. */
  llmModel: LlmModelId;
  /** Serif body size for reading surfaces. */
  readingFontSize: ReadingFontSize;
  /** Default Scripture translation in the Word tab. */
  readingTranslation: TranslationPref;
  /** 'auto' follows the system appearance; 'light', 'dark', and 'warm_night' override it. */
  theme: ThemeMode;
  /** Optional bedtime theme schedule. */
  themeScheduleEnabled: boolean;
  themeNightStart: string;
  themeNightEnd: string;
  themeNightTarget: ThemeNightTarget;
  /** Accessibility: system-wide text scale. */
  textScale: TextScale;
  /** Accessibility: dampen animations to plain fades. */
  reduceMotion: boolean;
  /** App lock (biometrics and/or 4-digit passcode). */
  appLockEnabled: boolean;
  /** Configurable App Lock grace period in ms (0, 60_000, 300_000, 900_000; default 5_000). */
  appLockGraceMs: number;
  /** Opt-in Android FLAG_SECURE privacy blur in Recents switcher. */
  privacyScreenEnabled: boolean;
  /** Opt-in smart quotes & em-dash typography replacement while typing (default off). */
  smartTypography: boolean;
  /** Show unobtrusive word counts on journal entries. */
  showWordCount: boolean;
  /** Optionally collapse older entries longer than 20 lines in stream view. */
  collapseLongEntries: boolean;
  /** Startup navigation preference: resume last journal/page or always open Today. */
  startupBehavior: StartupBehavior;
  /** Automatically embed newly added Personal Library files on-device (default on). */
  autoEmbedPersonalFiles: boolean;
  /** Opt-in Developer Options (BYOK API keys, model pickers, routing & diagnostics). */
  developerOptionsEnabled: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  embeddingModel: 'voyage-4-nano',
  llmEnabled: false,
  llmModel: 'none',
  readingFontSize: 'medium',
  readingTranslation: 'WEB',
  theme: 'auto',
  themeScheduleEnabled: false,
  themeNightStart: '21:00',
  themeNightEnd: '06:30',
  themeNightTarget: 'warm_night',
  textScale: 'medium',
  reduceMotion: false,
  appLockEnabled: false,
  appLockGraceMs: 60_000,
  privacyScreenEnabled: false,
  smartTypography: false,
  showWordCount: false,
  collapseLongEntries: false,
  startupBehavior: 'resume_last',
  autoEmbedPersonalFiles: true,
  developerOptionsEnabled: false,
};

// ── DB keys (columns are TEXT — primitives are serialized as strings) ─────

export const AUTO_EMBED_PERSONAL_FILES_KEY = 'auto_embed_personal_files';

const KEYS = {
  embeddingModel: 'embedding_model',
  llmEnabled: 'llm_enabled',
  llmModel: 'llm_model',
  readingFontSize: 'reading_font_size',
  readingTranslation: 'reading_translation',
  theme: 'theme',
  themeScheduleEnabled: 'theme_schedule_enabled',
  themeNightStart: 'theme_night_start',
  themeNightEnd: 'theme_night_end',
  themeNightTarget: 'theme_night_mode',
  textScale: 'text_scale',
  reduceMotion: 'reduce_motion',
  appLockEnabled: 'app_lock_enabled',
  appLockGraceMs: 'app_lock_grace_ms',
  privacyScreenEnabled: 'privacy_screen_enabled',
  smartTypography: 'smart_typography',
  showWordCount: 'show_word_count',
  collapseLongEntries: 'collapse_long_entries',
  startupBehavior: 'startup_behavior',
  autoEmbedPersonalFiles: AUTO_EMBED_PERSONAL_FILES_KEY,
  developerOptionsEnabled: 'developer_options_enabled',
} as const;

// ── Store ─────────────────────────────────────────────────────────────────

interface SettingsStoreState extends Settings {
  /** True once settings have been read from SQLite. */
  loaded: boolean;

  /** Read every row from `app_settings` and merge into state. */
  load: () => Promise<void>;

  setEmbeddingModel: (id: EmbeddingModelId) => void;
  setLlmEnabled: (enabled: boolean) => void;
  setReadingFontSize: (s: ReadingFontSize) => void;
  setReadingTranslation: (t: TranslationPref) => void;
  setTheme: (t: ThemeMode) => void;
  setThemeScheduleEnabled: (v: boolean) => void;
  setThemeNightStart: (hhmm: string) => void;
  setThemeNightEnd: (hhmm: string) => void;
  setThemeNightTarget: (target: ThemeNightTarget) => void;
  setTextScale: (s: TextScale) => void;
  setReduceMotion: (v: boolean) => void;
  setAppLockEnabled: (v: boolean) => void;
  setAppLockGraceMs: (ms: number) => void;
  setPrivacyScreenEnabled: (v: boolean) => void;
  setSmartTypography: (v: boolean) => void;
  setShowWordCount: (v: boolean) => void;
  setCollapseLongEntries: (v: boolean) => void;
  setStartupBehavior: (v: StartupBehavior) => void;
  setAutoEmbedPersonalFiles: (v: boolean) => void;
  setDeveloperOptionsEnabled: (v: boolean) => void;
}

// ── Persistence helpers ───────────────────────────────────────────────────

/** Upsert a single setting row. Fire-and-forget — UI updates immediately. */
function persist(key: string, value: string): void {
  const db = getDatabase();
  if (!db) return;
  db.runAsync(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value;`,
    [key, value]
  ).catch(() => {
    // Swallow — preferences are best-effort; the UI already reflects the
    // new value in memory and a retry on next change is harmless.
  });
}

function parseBool(v: string | undefined, fallback: boolean): boolean {
  if (v === undefined || v === null) return fallback;
  return v === 'true';
}

function coerce<T extends string>(
  v: string | undefined,
  allowed: readonly T[],
  fallback: T
): T {
  return allowed.includes(v as T) ? (v as T) : fallback;
}

// ── Font scale math ───────────────────────────────────────────────────────

const READING_FONT_BASE: Record<ReadingFontSize, number> = {
  small: 16,
  medium: 18,
  large: 20,
};

const TEXT_SCALE_MULTIPLIER: Record<TextScale, number> = {
  small: 0.9,
  medium: 1.0,
  large: 1.12,
  extra_large: 1.25,
};

/**
 * Live reading-text style derived from the user's font-size and accessibility
 * scale. Reading surfaces call this instead of hardcoding fontSize so the
 * Settings choices take effect immediately.
 */
export function useReadingTextStyle(): TextStyle {
  const readingFontSize = useSettingsStore((s) => s.readingFontSize);
  const textScale = useSettingsStore((s) => s.textScale);
  const themeColors = useThemeColors();

  const base = READING_FONT_BASE[readingFontSize];
  const mult = TEXT_SCALE_MULTIPLIER[textScale];
  const fontSize = Math.round(base * mult);
  const lineHeight = Math.round(fontSize * 1.55);

  return {
    ...serifText,
    fontSize,
    lineHeight,
    color: themeColors.textPrimary,
  };
}

// ── Store implementation ──────────────────────────────────────────────────

export const useSettingsStore = create<SettingsStoreState>((set, get) => ({
  ...DEFAULT_SETTINGS,
  loaded: false,

  async load() {
    const db = getDatabase();
    if (!db) return;
    try {
      const rows = await db.getAllAsync<{ key: string; value: string }>(
        `SELECT key, value FROM app_settings;`
      );
      const map = new Map<string, string>();
      for (const r of rows) map.set(r.key, r.value);

      set({
        embeddingModel: coerce<EmbeddingModelId>(
          map.get(KEYS.embeddingModel),
          ['voyage-4-nano', 'gte-small', 'bge-small-en', 'all-minilm-l6'],
          DEFAULT_SETTINGS.embeddingModel
        ),
        llmEnabled: parseBool(
          map.get(KEYS.llmEnabled),
          DEFAULT_SETTINGS.llmEnabled
        ),
        llmModel: coerce<LlmModelId>(
          map.get(KEYS.llmModel),
          ['qwen-2.5-1.5b', 'none'],
          DEFAULT_SETTINGS.llmModel
        ),
        readingFontSize: coerce<ReadingFontSize>(
          map.get(KEYS.readingFontSize),
          ['small', 'medium', 'large'],
          DEFAULT_SETTINGS.readingFontSize
        ),
        readingTranslation: coerce<TranslationPref>(
          map.get(KEYS.readingTranslation),
          ['WEB', 'KJV'],
          DEFAULT_SETTINGS.readingTranslation
        ),
        theme: coerce<ThemeMode>(
          map.get(KEYS.theme),
          ['auto', 'light', 'dark', 'warm_night'],
          DEFAULT_SETTINGS.theme
        ),
        themeScheduleEnabled: parseBool(
          map.get(KEYS.themeScheduleEnabled),
          DEFAULT_SETTINGS.themeScheduleEnabled
        ),
        themeNightStart: map.get(KEYS.themeNightStart) || DEFAULT_SETTINGS.themeNightStart,
        themeNightEnd: map.get(KEYS.themeNightEnd) || DEFAULT_SETTINGS.themeNightEnd,
        themeNightTarget: coerce<ThemeNightTarget>(
          map.get(KEYS.themeNightTarget),
          ['dark', 'warm_night'],
          DEFAULT_SETTINGS.themeNightTarget
        ),
        textScale: coerce<TextScale>(
          map.get(KEYS.textScale),
          ['small', 'medium', 'large', 'extra_large'],
          DEFAULT_SETTINGS.textScale
        ),
        reduceMotion: parseBool(
          map.get(KEYS.reduceMotion),
          DEFAULT_SETTINGS.reduceMotion
        ),
        appLockEnabled: parseBool(
          map.get(KEYS.appLockEnabled),
          DEFAULT_SETTINGS.appLockEnabled
        ),
        appLockGraceMs: (() => {
          const parsed = Number(map.get(KEYS.appLockGraceMs));
          return Number.isFinite(parsed) && parsed >= 0
            ? parsed
            : DEFAULT_SETTINGS.appLockGraceMs;
        })(),
        privacyScreenEnabled: parseBool(
          map.get(KEYS.privacyScreenEnabled),
          DEFAULT_SETTINGS.privacyScreenEnabled
        ),
        smartTypography: parseBool(
          map.get(KEYS.smartTypography),
          DEFAULT_SETTINGS.smartTypography
        ),
        showWordCount: parseBool(
          map.get(KEYS.showWordCount),
          DEFAULT_SETTINGS.showWordCount
        ),
        collapseLongEntries: parseBool(
          map.get(KEYS.collapseLongEntries),
          DEFAULT_SETTINGS.collapseLongEntries
        ),
        startupBehavior: coerce<StartupBehavior>(
          map.get(KEYS.startupBehavior),
          ['resume_last', 'always_today'],
          DEFAULT_SETTINGS.startupBehavior
        ),
        autoEmbedPersonalFiles: parseBool(
          map.get(KEYS.autoEmbedPersonalFiles),
          DEFAULT_SETTINGS.autoEmbedPersonalFiles
        ),
        developerOptionsEnabled: parseBool(
          map.get(KEYS.developerOptionsEnabled),
          map.get('or_funding_source') === 'byok'
            ? true
            : DEFAULT_SETTINGS.developerOptionsEnabled
        ),
        loaded: true,
      });
    } catch {
      // If the table isn't there yet, keep defaults in memory.
      set({ loaded: true });
    }
  },

  setEmbeddingModel(id) {
    set({ embeddingModel: id });
    persist(KEYS.embeddingModel, id);
  },
  setLlmEnabled(enabled) {
    set({ llmEnabled: enabled });
    persist(KEYS.llmEnabled, enabled ? 'true' : 'false');
  },
  setReadingFontSize(s) {
    set({ readingFontSize: s });
    persist(KEYS.readingFontSize, s);
    notifyDurableDataChanged('settings');
  },
  setReadingTranslation(t) {
    set({ readingTranslation: t });
    persist(KEYS.readingTranslation, t);
    notifyDurableDataChanged('settings');
  },
  setTheme(t) {
    set({ theme: t });
    persist(KEYS.theme, t);
    notifyDurableDataChanged('settings');
  },
  setThemeScheduleEnabled(v) {
    set({ themeScheduleEnabled: v });
    persist(KEYS.themeScheduleEnabled, v ? 'true' : 'false');
    notifyDurableDataChanged('settings');
  },
  setThemeNightStart(hhmm) {
    set({ themeNightStart: hhmm });
    persist(KEYS.themeNightStart, hhmm);
    notifyDurableDataChanged('settings');
  },
  setThemeNightEnd(hhmm) {
    set({ themeNightEnd: hhmm });
    persist(KEYS.themeNightEnd, hhmm);
    notifyDurableDataChanged('settings');
  },
  setThemeNightTarget(target) {
    set({ themeNightTarget: target });
    persist(KEYS.themeNightTarget, target);
    notifyDurableDataChanged('settings');
  },
  setTextScale(s) {
    set({ textScale: s });
    persist(KEYS.textScale, s);
    notifyDurableDataChanged('settings');
  },
  setReduceMotion(v) {
    set({ reduceMotion: v });
    persist(KEYS.reduceMotion, v ? 'true' : 'false');
  },
  setAppLockEnabled(v) {
    set({ appLockEnabled: v });
    persist(KEYS.appLockEnabled, v ? 'true' : 'false');
  },
  setAppLockGraceMs(ms) {
    set({ appLockGraceMs: ms });
    persist(KEYS.appLockGraceMs, String(ms));
  },
  setPrivacyScreenEnabled(v) {
    set({ privacyScreenEnabled: v });
    persist(KEYS.privacyScreenEnabled, v ? 'true' : 'false');
  },
  setSmartTypography(v) {
    set({ smartTypography: v });
    persist(KEYS.smartTypography, v ? 'true' : 'false');
    notifyDurableDataChanged('settings');
  },
  setShowWordCount(v) {
    set({ showWordCount: v });
    persist(KEYS.showWordCount, v ? 'true' : 'false');
    notifyDurableDataChanged('settings');
  },
  setCollapseLongEntries(v) {
    set({ collapseLongEntries: v });
    persist(KEYS.collapseLongEntries, v ? 'true' : 'false');
    notifyDurableDataChanged('settings');
  },
  setStartupBehavior(v) {
    set({ startupBehavior: v });
    persist(KEYS.startupBehavior, v);
    notifyDurableDataChanged('settings');
  },
  setAutoEmbedPersonalFiles(v) {
    set({ autoEmbedPersonalFiles: v });
    persist(KEYS.autoEmbedPersonalFiles, v ? 'true' : 'false');
    notifyDurableDataChanged('settings');
  },
  setDeveloperOptionsEnabled(v) {
    set({ developerOptionsEnabled: v });
    persist(KEYS.developerOptionsEnabled, v ? 'true' : 'false');
  },
}));
