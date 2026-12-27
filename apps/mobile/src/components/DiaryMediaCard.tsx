/**
 * DiaryMediaCard — warm cream-paper inline card rendered inside JournalScreen
 * for Voice notes, Photos, and Videos.
 *
 * Design rules (locked via /grill-me):
 *  - Voice notes stay as tactile audio cards with editable verbatim transcript underneath.
 *  - Photos & Videos display user's own caption + People chips upfront, while AI
 *    scene summary & handwritten OCR live in a collapsible, editable "Memory details" drawer.
 *  - Supports tapping People chips to filter, adding people with autocomplete,
 *    full-screen photo lightbox, inline `expo-video` playback, and `✦ Echoes`.
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { create } from 'zustand';
import {
  ActivityIndicator,
  Alert,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type GestureResponderEvent,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useKeyboardHeight } from '../utils/useKeyboardHeight';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  setAudioModeAsync,
  useAudioPlayer,
  useAudioPlayerStatus,
} from 'expo-audio';
import { VideoView, useVideoPlayer } from 'expo-video';
import type { DiaryMediaItem, DiaryPerson } from '@resonance/core';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  radii,
  spacing,
  useReducedMotion,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import {
  copyTextToClipboard,
  hapticLight,
  hapticSelection,
  showToast,
} from '@resonance/ui';
import {
  buildDiarySearchableText,
  useDiaryMediaStore,
} from '../diary/diaryMediaService';

interface Props {
  item: DiaryMediaItem;
  onSelectPerson?: (person: DiaryPerson) => void;
  onTriggerEchoes?: (queryText: string) => void;
  onLongPress?: () => void;
  selectionMode?: boolean;
  onToggleSelect?: () => void;
  onOpenPhotoGallery?: (item: DiaryMediaItem) => void;
  onInsertTextBelow?: (text: string) => void;
}

const PLAYBACK_SPEEDS = [1, 1.5, 2] as const;

function buildWaveformBars(seed: string, peaks?: number[] | null, targetCount = 32): number[] {
  if (peaks && peaks.length >= 4) {
    if (peaks.length <= 36) return peaks.map((p) => Math.max(0.12, Math.min(1, p)));
    const step = peaks.length / 36;
    return Array.from({ length: 36 }, (_, i) => {
      const v = peaks[Math.min(peaks.length - 1, Math.floor(i * step))] ?? 0.25;
      return Math.max(0.12, Math.min(1, v));
    });
  }
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Array.from({ length: targetCount }, (_, i) => {
    const wave = 0.34 + 0.24 * Math.sin((i / targetCount) * Math.PI * 3.1 + (hash & 7));
    hash = Math.imul(hash ^ (i + 17), 16777619);
    const jitter = ((hash >>> 0) % 100) / 100 * 0.24 - 0.12;
    return Math.max(0.14, Math.min(0.88, wave + jitter));
  });
}

function formatDurationSec(ms: number | null): string {
  if (ms == null || ms <= 0) return '0:00';
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatTimeShort(ts: number): string {
  return new Date(ts).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });
}

// ── Inline Audio Player Strip ───────────────────────────────────────────────

const stylesCache = new WeakMap<ThemeColors, ReturnType<typeof createStyles>>();
function getStyles(colors: ThemeColors) {
  let cached = stylesCache.get(colors);
  if (!cached) {
    cached = createStyles(colors);
    stylesCache.set(colors, cached);
  }
  return cached;
}

const useActiveVoicePlayerStore = create<{
  activeVoiceMediaId: string | null;
  setActiveVoiceMediaId: (id: string | null) => void;
}>((set) => ({
  activeVoiceMediaId: null,
  setActiveVoiceMediaId: (id) => set({ activeVoiceMediaId: id }),
}));

function VoicePlayerStrip({
  mediaId,
  uri,
  durationMs,
  waveformPeaks,
}: {
  mediaId: string;
  uri: string;
  durationMs: number | null;
  waveformPeaks?: number[] | null;
}): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const isActive = useActiveVoicePlayerStore((s) => s.activeVoiceMediaId === mediaId);
  const setActive = useActiveVoicePlayerStore((s) => s.setActiveVoiceMediaId);
  const bars = useMemo(
    () => buildWaveformBars(uri, waveformPeaks, 32),
    [uri, waveformPeaks]
  );

  if (isActive) {
    return (
      <ActiveVoicePlayer
        mediaId={mediaId}
        uri={uri}
        durationMs={durationMs}
        bars={bars}
        onDeactivate={() => {
          if (useActiveVoicePlayerStore.getState().activeVoiceMediaId === mediaId) {
            setActive(null);
          }
        }}
      />
    );
  }

  return (
    <View style={styles.audioRow}>
      <Pressable
        onPress={() => {
          hapticSelection();
          setActive(mediaId);
        }}
        style={({ pressed }) => [styles.playCircle, pressed && styles.pressed]}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel="Play voice note"
      >
        <Feather name="play" size={16} color={colors.surface} />
      </Pressable>
      <View style={styles.audioTrackWrap}>
        <Pressable
          onPress={() => {
            hapticSelection();
            setActive(mediaId);
          }}
          style={styles.waveformScrubArea}
          accessibilityRole="button"
          accessibilityLabel="Activate voice note playback"
        >
          <View style={styles.waveformRow}>
            {bars.map((amp, i) => (
              <View
                key={i}
                style={[
                  styles.waveformBar,
                  {
                    height: Math.max(4, Math.round(amp * 28)),
                    backgroundColor: colors.border,
                  },
                ]}
              />
            ))}
          </View>
        </Pressable>
        <View style={styles.audioTimeRow}>
          <Text style={styles.audioTime} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
            {formatDurationSec(0)}
          </Text>
          <Text style={styles.audioTime} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
            {formatDurationSec(durationMs ?? 0)}
          </Text>
        </View>
      </View>
      <View style={styles.speedPill}>
        <Text style={styles.speedPillText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
          1x
        </Text>
      </View>
    </View>
  );
}

function ActiveVoicePlayer({
  mediaId: _mediaId,
  uri,
  durationMs,
  bars,
  onDeactivate: _onDeactivate,
}: {
  mediaId: string;
  uri: string;
  durationMs: number | null;
  bars: number[];
  onDeactivate: () => void;
}): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const player = useAudioPlayer(uri, { updateInterval: 120 });
  const status = useAudioPlayerStatus(player);
  const trackWidthRef = useRef(0);
  const [speedIdx, setSpeedIdx] = useState(0);
  const playbackRate = PLAYBACK_SPEEDS[speedIdx];
  const [scrubPct, setScrubPct] = useState<number | null>(null);
  const autoPlayedRef = useRef(false);

  const totalSec = status.duration > 0 ? status.duration : (durationMs ?? 0) / 1000;
  const currentSec = scrubPct != null ? scrubPct * totalSec : (status.currentTime ?? 0);
  const pct = totalSec > 0 ? Math.min(1, Math.max(0, currentSec / totalSec)) : 0;

  useEffect(() => {
    if (autoPlayedRef.current) return;
    autoPlayedRef.current = true;
    void (async () => {
      try {
        await setAudioModeAsync({
          allowsRecording: false,
          playsInSilentMode: true,
          shouldPlayInBackground: true,
          interruptionMode: 'doNotMix',
        });
        player.setActiveForLockScreen(
          true,
          {
            title: 'Voice note',
            artist: 'Resonance',
            albumTitle: 'Resonance Journal',
          },
          { showSeekForward: true, showSeekBackward: true }
        );
      } catch {
        // Best-effort lock-screen activation
      }
      player.play();
    })();
  }, [player]);

  const applyPlaybackRate = useCallback(
    (rate: number) => {
      try {
        player.shouldCorrectPitch = true;
        player.setPlaybackRate(rate);
      } catch {
        // Best-effort on older Android media decoders
      }
    },
    [player]
  );

  const cycleSpeed = useCallback(() => {
    hapticSelection();
    const nextIdx = (speedIdx + 1) % PLAYBACK_SPEEDS.length;
    setSpeedIdx(nextIdx);
    applyPlaybackRate(PLAYBACK_SPEEDS[nextIdx]);
  }, [speedIdx, applyPlaybackRate]);

  const togglePlay = useCallback(() => {
    if (status.playing) {
      player.pause();
      return;
    }
    void (async () => {
      // Background / lock-screen playback (mediaPlayback FGS): expo-audio
      // only publishes system media controls — the QS-panel player and
      // the lock-screen player — for a player that has been made active
      // for the lock screen, with a background-capable audio mode whose
      // interruption mode is doNotMix. Without this the media session
      // stayed PLAYING with null metadata (measured in the run
      // 47170695105 dumpsys: "metadata: size=2, description=null") and
      // SystemUI rendered no controls in the shade or on the lock
      // screen, so the FGS demo video showed a bare clock / QS tiles.
      try {
        await setAudioModeAsync({
          allowsRecording: false,
          playsInSilentMode: true,
          shouldPlayInBackground: true,
          interruptionMode: 'doNotMix',
        });
        player.setActiveForLockScreen(
          true,
          {
            title: 'Voice note',
            artist: 'Resonance',
            albumTitle: 'Resonance Journal',
          },
          { showSeekForward: true, showSeekBackward: true }
        );
      } catch {
        // Lock-screen activation is best-effort: in-app playback must
        // still start if the system rejects the mode change.
      }
      if (totalSec > 0 && currentSec >= totalSec - 0.2) {
        await player.seekTo(0);
      }
      applyPlaybackRate(playbackRate);
      player.play();
    })();
  }, [player, status.playing, currentSec, totalSec, applyPlaybackRate, playbackRate]);

  const ratioFromEvent = useCallback((e: GestureResponderEvent) => {
    const w = trackWidthRef.current;
    if (w <= 0) return null;
    return Math.max(0, Math.min(1, e.nativeEvent.locationX / w));
  }, []);

  const handleScrubRelease = useCallback(
    (e: GestureResponderEvent) => {
      const frac = ratioFromEvent(e) ?? scrubPct;
      setScrubPct(null);
      if (frac != null && totalSec > 0) {
        void player.seekTo(frac * totalSec);
      }
    },
    [ratioFromEvent, scrubPct, totalSec, player]
  );

  return (
    <View style={styles.audioRow}>
      <Pressable
        onPress={togglePlay}
        style={({ pressed }) => [styles.playCircle, pressed && styles.pressed]}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel={status.playing ? 'Pause voice note' : 'Play voice note'}
      >
        <Feather
          name={status.playing ? 'pause' : 'play'}
          size={16}
          color={colors.surface}
        />
      </Pressable>
      <View style={styles.audioTrackWrap}>
        <View
          onLayout={(e) => {
            trackWidthRef.current = e.nativeEvent.layout.width;
          }}
          onStartShouldSetResponder={() => true}
          onMoveShouldSetResponder={() => true}
          onResponderGrant={(e) => {
            const frac = ratioFromEvent(e);
            if (frac != null) setScrubPct(frac);
          }}
          onResponderMove={(e) => {
            const frac = ratioFromEvent(e);
            if (frac != null) setScrubPct(frac);
          }}
          onResponderRelease={handleScrubRelease}
          onResponderTerminate={() => setScrubPct(null)}
          style={styles.waveformScrubArea}
          accessibilityRole="adjustable"
          accessibilityLabel="Scrub voice note waveform"
        >
          <View style={styles.waveformRow}>
            {bars.map((amp, i) => {
              const barFrac = (i + 0.5) / bars.length;
              const active = barFrac <= pct;
              return (
                <View
                  key={i}
                  style={[
                    styles.waveformBar,
                    {
                      height: Math.max(4, Math.round(amp * 28)),
                      backgroundColor: active ? colors.accent : colors.border,
                    },
                  ]}
                />
              );
            })}
          </View>
        </View>
        <View style={styles.audioTimeRow}>
          <Text style={styles.audioTime} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
            {formatDurationSec(currentSec * 1000)}
          </Text>
          <Text style={styles.audioTime} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
            {formatDurationSec(totalSec * 1000)}
          </Text>
        </View>
      </View>
      <Pressable
        onPress={cycleSpeed}
        hitSlop={6}
        style={({ pressed }) => [styles.speedPill, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel={`Playback speed ${playbackRate}x. Tap to change.`}
      >
        <Text style={styles.speedPillText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
          {playbackRate}x
        </Text>
      </Pressable>
    </View>
  );
}

// ── Inline Video Player ─────────────────────────────────────────────────────

function InlineVideoPlayer({
  uri,
  durationMs,
}: {
  uri: string;
  durationMs?: number | null;
}): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const player = useVideoPlayer(uri, (p) => {
    p.loop = false;
    p.timeUpdateEventInterval = 0.25;
    p.play();
  });

  const [muted, setMuted] = useState(false);
  const [currentSec, setCurrentSec] = useState(0);
  const [scrubSec, setScrubSec] = useState<number | null>(null);
  const trackWidthRef = useRef(0);

  const durationSec = player.duration > 0 ? player.duration : (durationMs ?? 0) / 1000;
  const shownSec = scrubSec ?? currentSec;
  const progressPct = durationSec > 0 ? Math.min(100, Math.max(0, (shownSec / durationSec) * 100)) : 0;

  useEffect(() => {
    const timeSub = player.addListener?.('timeUpdate', (payload) => {
      if (typeof payload?.currentTime === 'number') {
        setCurrentSec(payload.currentTime);
      }
    });
    const muteSub = player.addListener?.('mutedChange', (payload) => {
      if (typeof payload?.muted === 'boolean') {
        setMuted(payload.muted);
      }
    });
    return () => {
      timeSub?.remove?.();
      muteSub?.remove?.();
    };
  }, [player]);

  const toggleMute = useCallback(() => {
    hapticSelection();
    const next = !muted;
    setMuted(next);
    try {
      player.muted = next;
    } catch {
      // Best-effort
    }
  }, [muted, player]);

  const secFromEvent = useCallback(
    (e: GestureResponderEvent) => {
      const w = trackWidthRef.current;
      if (w <= 0 || durationSec <= 0) return null;
      const frac = Math.max(0, Math.min(1, e.nativeEvent.locationX / w));
      return frac * durationSec;
    },
    [durationSec]
  );

  const handleVideoScrubEnd = useCallback(
    (e: GestureResponderEvent) => {
      const target = secFromEvent(e) ?? scrubSec;
      setScrubSec(null);
      if (target != null && durationSec > 0) {
        const delta = target - currentSec;
        try {
          player.seekBy(delta);
          setCurrentSec(target);
        } catch {
          // ignore
        }
      }
    },
    [secFromEvent, scrubSec, durationSec, currentSec, player]
  );

  return (
    <View style={styles.videoPlayerOuter}>
      <View style={styles.videoPlayerBox}>
        <VideoView
          player={player}
          style={styles.videoView}
          nativeControls
          contentFit="contain"
        />
      </View>
      <View style={styles.videoControlsRow}>
        <Pressable
          onPress={toggleMute}
          hitSlop={6}
          style={({ pressed }) => [styles.videoMuteBtn, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel={muted ? 'Unmute video' : 'Mute video'}
        >
          <Feather
            name={muted ? 'volume-x' : 'volume-2'}
            size={15}
            color={muted ? colors.danger : colors.textPrimary}
          />
        </Pressable>

        <View style={styles.videoScrubWrap}>
          {scrubSec != null ? (
            <View style={styles.videoPreviewPill}>
              <Text style={styles.videoPreviewText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                {formatDurationSec(scrubSec * 1000)}
              </Text>
            </View>
          ) : null}
          <View
            onLayout={(e) => {
              trackWidthRef.current = e.nativeEvent.layout.width;
            }}
            onStartShouldSetResponder={() => true}
            onMoveShouldSetResponder={() => true}
            onResponderGrant={(e) => {
              const s = secFromEvent(e);
              if (s != null) setScrubSec(s);
            }}
            onResponderMove={(e) => {
              const s = secFromEvent(e);
              if (s != null) setScrubSec(s);
            }}
            onResponderRelease={handleVideoScrubEnd}
            onResponderTerminate={() => setScrubSec(null)}
            style={styles.audioTrackHitArea}
            accessibilityRole="adjustable"
            accessibilityLabel="Scrub video position"
          >
            <View style={styles.audioTrack}>
              <View style={[styles.audioFill, { width: `${progressPct}%` }]} />
            </View>
          </View>
        </View>

        <Text style={styles.videoTimeReadout} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
          {formatDurationSec(shownSec * 1000)} / {formatDurationSec(durationSec * 1000)}
        </Text>
      </View>
    </View>
  );
}

// ── Lazy-mounted modals (zero overhead while closed) ────────────────────────

type CardStyles = ReturnType<typeof createStyles>;

const MediaLightboxModal = memo(function MediaLightboxModal({
  uri,
  caption,
  styles,
  onClose,
}: {
  uri: string;
  caption: string | null;
  styles: CardStyles;
  onClose: () => void;
}): ReactNode {
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();

  return (
    <Modal
      visible
      transparent
      statusBarTranslucent
      animationType={reducedMotion ? 'none' : 'fade'}
      onRequestClose={onClose}
    >
      <Pressable
        style={[
          styles.lightboxBackdrop,
          {
            paddingTop: insets.top + spacing.xl,
            paddingBottom: Math.max(insets.bottom, spacing.lg),
          },
        ]}
        onPress={onClose}
      >
        <Pressable
          onPress={onClose}
          style={({ pressed }) => [
            styles.lightboxClose,
            { top: insets.top + 12 },
            pressed && styles.pressed,
          ]}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="Close photo"
        >
          <Feather name="x" size={22} color="#ffffff" />
        </Pressable>
        <Image
          source={{ uri }}
          style={styles.lightboxImage}
          resizeMode="contain"
        />
        {caption ? <Text style={styles.lightboxCaption}>{caption}</Text> : null}
      </Pressable>
    </Modal>
  );
});

const PersonTagModal = memo(function PersonTagModal({
  linkedPeople,
  colors,
  styles,
  onAddPerson,
  onClose,
}: {
  linkedPeople: DiaryPerson[];
  colors: ThemeColors;
  styles: CardStyles;
  onAddPerson: (name: string) => Promise<void>;
  onClose: () => void;
}): ReactNode {
  const allPeople = useDiaryMediaStore((s) => s.people);
  const personModalKbHeight = useKeyboardHeight(true);
  const reducedMotion = useReducedMotion();
  const [personQuery, setPersonQuery] = useState('');

  const suggestedPeople = useMemo(() => {
    const linkedIds = new Set(linkedPeople.map((p) => p.id));
    const q = personQuery.trim().toLowerCase();
    return allPeople.filter((p) => {
      if (linkedIds.has(p.id)) return false;
      return !q || p.name.toLowerCase().includes(q);
    });
  }, [allPeople, linkedPeople, personQuery]);

  return (
    <Modal
      visible
      transparent
      statusBarTranslucent
      animationType={reducedMotion ? 'none' : 'fade'}
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ flex: 1, paddingBottom: Platform.OS === 'android' ? personModalKbHeight : 0 }}
      >
        <Pressable style={styles.modalBackdrop} onPress={onClose}>
          <Pressable style={styles.personModal} onPress={() => {}}>
            <Text style={styles.personModalTitle}>Tag a person</Text>
            <View style={styles.personInputRow}>
              <TextInput
                value={personQuery}
                onChangeText={setPersonQuery}
                placeholder="Name (e.g. Sarah, Mom, Small Group)"
                placeholderTextColor={colors.placeholder}
                style={styles.personInput}
                autoFocus
                returnKeyType="done"
                onSubmitEditing={() => void onAddPerson(personQuery)}
              />
              <Pressable
                onPress={() => void onAddPerson(personQuery)}
                disabled={!personQuery.trim()}
                style={({ pressed }) => [
                  styles.addBtn,
                  !personQuery.trim() && { opacity: 0.45 },
                  pressed && styles.pressed,
                ]}
                accessibilityRole="button"
                accessibilityLabel="Add person tag"
              >
                <Text style={styles.addBtnText}>Add</Text>
              </Pressable>
            </View>
            {suggestedPeople.length > 0 ? (
              <ScrollView
                style={{ maxHeight: 180 }}
                keyboardShouldPersistTaps="handled"
              >
                {suggestedPeople.map((p) => (
                  <Pressable
                    key={p.id}
                    onPress={() => void onAddPerson(p.name)}
                    style={({ pressed }) => [
                      styles.suggestRow,
                      pressed && styles.pressed,
                    ]}
                    accessibilityRole="button"
                  >
                    <Feather name="user" size={14} color={colors.accent} />
                    <Text style={styles.suggestName}>{p.name}</Text>
                    <Text style={styles.suggestCount}>
                      {p.memoryCount ?? 0} memories
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
            ) : null}
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
});

// ── Main Card ───────────────────────────────────────────────────────────────

export const DiaryMediaCard = memo(function DiaryMediaCard({
  item,
  onSelectPerson,
  onTriggerEchoes,
  onLongPress,
  selectionMode = false,
  onToggleSelect,
  onOpenPhotoGallery,
  onInsertTextBelow,
}: Props): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);

  const updateMediaFields = useDiaryMediaStore((s) => s.updateMediaFields);
  const addPersonToMedia = useDiaryMediaStore((s) => s.addPersonToMedia);
  const removePersonFromMedia = useDiaryMediaStore((s) => s.removePersonFromMedia);
  const deleteMediaMemory = useDiaryMediaStore((s) => s.deleteMediaMemory);
  const retryMediaProcessing = useDiaryMediaStore((s) => s.retryMediaProcessing);

  const [captionDraft, setCaptionDraft] = useState(item.caption ?? '');
  const [transcriptDraft, setTranscriptDraft] = useState(item.transcript ?? '');
  const [summaryDraft, setSummaryDraft] = useState(item.aiSummary ?? '');
  const [ocrDraft, setOcrDraft] = useState(item.ocrText ?? '');
  const [locationDraft, setLocationDraft] = useState(item.locationLabel ?? '');
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [playingVideo, setPlayingVideo] = useState(false);
  const [personModalOpen, setPersonModalOpen] = useState(false);

  type MediaDraftField = 'caption' | 'transcript' | 'summary' | 'ocr' | 'location';
  const dirtyFieldsRef = useRef<Record<MediaDraftField, boolean>>({
    caption: false,
    transcript: false,
    summary: false,
    ocr: false,
    location: false,
  });
  const focusedFieldRef = useRef<MediaDraftField | null>(null);
  const draftsRef = useRef({
    caption: item.caption ?? '',
    transcript: item.transcript ?? '',
    summary: item.aiSummary ?? '',
    ocr: item.ocrText ?? '',
    location: item.locationLabel ?? '',
  });
  draftsRef.current = {
    caption: captionDraft,
    transcript: transcriptDraft,
    summary: summaryDraft,
    ocr: ocrDraft,
    location: locationDraft,
  };
  const itemRef = useRef(item);
  itemRef.current = item;

  // Sync each field independently so an incoming background transcript/summary/OCR
  // update NEVER clobbers an unrelated dirty or focused draft.
  useEffect(() => {
    if (!dirtyFieldsRef.current.caption && focusedFieldRef.current !== 'caption') {
      setCaptionDraft(item.caption ?? '');
    }
  }, [item.caption]);

  useEffect(() => {
    if (!dirtyFieldsRef.current.transcript && focusedFieldRef.current !== 'transcript') {
      setTranscriptDraft(item.transcript ?? '');
    }
  }, [item.transcript]);

  useEffect(() => {
    if (!dirtyFieldsRef.current.summary && focusedFieldRef.current !== 'summary') {
      setSummaryDraft(item.aiSummary ?? '');
    }
  }, [item.aiSummary]);

  useEffect(() => {
    if (!dirtyFieldsRef.current.ocr && focusedFieldRef.current !== 'ocr') {
      setOcrDraft(item.ocrText ?? '');
    }
  }, [item.ocrText]);

  useEffect(() => {
    if (!dirtyFieldsRef.current.location && focusedFieldRef.current !== 'location') {
      setLocationDraft(item.locationLabel ?? '');
    }
  }, [item.locationLabel]);

  const handleFieldChange = useCallback((field: MediaDraftField, value: string) => {
    dirtyFieldsRef.current[field] = true;
    switch (field) {
      case 'caption':
        setCaptionDraft(value);
        break;
      case 'transcript':
        setTranscriptDraft(value);
        break;
      case 'summary':
        setSummaryDraft(value);
        break;
      case 'ocr':
        setOcrDraft(value);
        break;
      case 'location':
        setLocationDraft(value);
        break;
    }
  }, []);

  const handleSaveCaption = useCallback(async () => {
    if (focusedFieldRef.current === 'caption') focusedFieldRef.current = null;
    const trimmed = draftsRef.current.caption.trim();
    const current = itemRef.current.caption ?? '';
    if (trimmed === current) {
      dirtyFieldsRef.current.caption = false;
      return;
    }
    try {
      const ok = await updateMediaFields(itemRef.current.id, { caption: trimmed || null });
      if (!ok) {
        showToast({ message: 'Could not save caption. Please retry.', tone: 'warning' });
        return;
      }
      if (draftsRef.current.caption.trim() === trimmed) {
        dirtyFieldsRef.current.caption = false;
      }
      showToast({ message: 'Caption saved', tone: 'success' });
    } catch {
      showToast({ message: 'Could not save caption. Please retry.', tone: 'warning' });
    }
  }, [updateMediaFields]);

  const handleSaveTranscript = useCallback(async () => {
    if (focusedFieldRef.current === 'transcript') focusedFieldRef.current = null;
    const trimmed = draftsRef.current.transcript.trim();
    const current = itemRef.current.transcript ?? '';
    if (trimmed === current) {
      dirtyFieldsRef.current.transcript = false;
      return;
    }
    try {
      const ok = await updateMediaFields(itemRef.current.id, { transcript: trimmed || null });
      if (!ok) {
        showToast({ message: 'Could not save transcript. Please retry.', tone: 'warning' });
        return;
      }
      if (draftsRef.current.transcript.trim() === trimmed) {
        dirtyFieldsRef.current.transcript = false;
      }
      showToast({ message: 'Transcript saved & re-indexed', tone: 'success' });
    } catch {
      showToast({ message: 'Could not save transcript. Please retry.', tone: 'warning' });
    }
  }, [updateMediaFields]);

  const handleCopyOcr = useCallback(async (text: string) => {
    const cleaned = text.trim();
    if (!cleaned) return;
    hapticLight();
    const ok = await copyTextToClipboard(cleaned);
    showToast({
      message: ok ? 'OCR text copied' : 'Could not copy text',
      tone: ok ? 'success' : 'warning',
    });
  }, []);

  const handleSaveMemoryDetails = useCallback(
    async (blurredField?: MediaDraftField) => {
      if (blurredField && focusedFieldRef.current === blurredField) {
        focusedFieldRef.current = null;
      }
      const nextSummary = draftsRef.current.summary.trim();
      const nextOcr = draftsRef.current.ocr.trim();
      const nextLocation = draftsRef.current.location.trim();
      const cur = itemRef.current;

      const patch: {
        aiSummary?: string | null;
        ocrText?: string | null;
        locationLabel?: string | null;
      } = {};
      if (nextSummary !== (cur.aiSummary ?? '')) patch.aiSummary = nextSummary || null;
      if (nextOcr !== (cur.ocrText ?? '')) patch.ocrText = nextOcr || null;
      if (nextLocation !== (cur.locationLabel ?? '')) patch.locationLabel = nextLocation || null;

      if (Object.keys(patch).length === 0) {
        dirtyFieldsRef.current.summary = false;
        dirtyFieldsRef.current.ocr = false;
        dirtyFieldsRef.current.location = false;
        return;
      }
      try {
        const ok = await updateMediaFields(cur.id, patch);
        if (!ok) {
          showToast({ message: 'Could not save memory details. Please retry.', tone: 'warning' });
          return;
        }
        if (patch.aiSummary !== undefined && draftsRef.current.summary.trim() === nextSummary) {
          dirtyFieldsRef.current.summary = false;
        }
        if (patch.ocrText !== undefined && draftsRef.current.ocr.trim() === nextOcr) {
          dirtyFieldsRef.current.ocr = false;
        }
        if (
          patch.locationLabel !== undefined &&
          draftsRef.current.location.trim() === nextLocation
        ) {
          dirtyFieldsRef.current.location = false;
        }
        showToast({ message: 'Details saved', tone: 'success' });
      } catch {
        showToast({ message: 'Could not save memory details. Please retry.', tone: 'warning' });
      }
    },
    [updateMediaFields]
  );

  // Flush any dirty drafts if unmounted before blur.
  useEffect(() => {
    return () => {
      const d = dirtyFieldsRef.current;
      if (d.caption) void handleSaveCaption();
      if (d.transcript) void handleSaveTranscript();
      if (d.summary || d.ocr || d.location) void handleSaveMemoryDetails();
    };
  }, [handleSaveCaption, handleSaveTranscript, handleSaveMemoryDetails]);

  const handleAddPerson = useCallback(
    async (name: string) => {
      const cleaned = name.trim();
      if (!cleaned) return;
      await addPersonToMedia(item.id, cleaned);
      setPersonModalOpen(false);
    },
    [addPersonToMedia, item.id]
  );

  const handleCloseLightbox = useCallback(() => {
    setLightboxOpen(false);
  }, []);

  const handleClosePersonModal = useCallback(() => {
    setPersonModalOpen(false);
  }, []);

  const handleRequestRemovePerson = useCallback(
    (person: DiaryPerson) => {
      Alert.alert(
        `Remove "${person.name}"?`,
        'This only removes the tag from this memory.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Remove',
            style: 'destructive',
            onPress: () => void removePersonFromMedia(item.id, person.id),
          },
        ]
      );
    },
    [item.id, removePersonFromMedia]
  );

  const handleDelete = useCallback(() => {
    Alert.alert(
      'Delete memory?',
      'This removes the media file and its journal card from your device.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => void deleteMediaMemory(item.id),
        },
      ]
    );
  }, [deleteMediaMemory, item.id]);

  const echoText = useMemo(() => buildDiarySearchableText(item), [item]);
  const hasMemoryDetails = Boolean(
    item.aiSummary || item.ocrText || item.locationLabel || (item.kind === 'video' && item.transcript)
  );

  return (
    <Pressable
      onPress={selectionMode ? onToggleSelect : undefined}
      onLongPress={!selectionMode ? onLongPress : undefined}
      delayLongPress={240}
      style={({ pressed }) => [
        styles.card,
        selectionMode && pressed && styles.pressed,
      ]}
    >
      {/* In selection mode, block inner inputs/buttons so tapping anywhere on the card toggles selection */}
      <View
        pointerEvents={selectionMode ? 'none' : 'auto'}
        style={styles.cardInner}
      >
        {/* Top quiet meta bar */}
        <View style={styles.headerRow}>
          <View style={styles.kindRow}>
            <Feather
              name={
                item.kind === 'voice'
                  ? 'mic'
                  : item.kind === 'photo'
                    ? 'camera'
                    : 'video'
              }
              size={13}
              color={colors.accent}
            />
            <Text style={styles.kindLabel}>
              {item.kind === 'voice'
                ? 'Voice note'
                : item.kind === 'photo'
                  ? 'Photo'
                  : 'Video'}{' '}
              · {formatTimeShort(item.capturedAt)}
            </Text>
            {item.locationLabel ? (
              <Text style={styles.locationText} numberOfLines={1}>
                · {item.locationLabel}
              </Text>
            ) : null}
          </View>
          <View style={styles.headerActions}>
            {echoText.length >= 12 && onTriggerEchoes ? (
              <Pressable
                onPress={() => onTriggerEchoes(echoText)}
                style={({ pressed }) => [styles.echoBtn, pressed && styles.pressed]}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Find echoes for this memory"
              >
                <Text style={styles.echoBtnText}>✦ Echoes</Text>
              </Pressable>
            ) : null}
            <Pressable
              onPress={handleDelete}
              hitSlop={10}
              style={({ pressed }) => [styles.deleteIconBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Delete memory"
            >
              <Feather name="trash-2" size={15} color={colors.textTertiary} />
            </Pressable>
          </View>
        </View>

        {/* Modality body */}
        {item.kind === 'voice' ? (
          <>
            <VoicePlayerStrip
              mediaId={item.id}
              uri={item.localUri}
              durationMs={item.durationMs}
              waveformPeaks={item.waveformPeaks}
            />
            <TextInput
              value={transcriptDraft}
              onFocus={() => {
                focusedFieldRef.current = 'transcript';
              }}
              onChangeText={(val) => handleFieldChange('transcript', val)}
              onBlur={() => void handleSaveTranscript()}
              multiline
              placeholder={
                item.processingStatus === 'processing'
                  ? 'Transcribing voice note…'
                  : item.processingStatus === 'queued'
                    ? 'Queued for OpenRouter transcription…'
                    : 'Tap to add or edit transcript…'
              }
              placeholderTextColor={colors.placeholder}
              style={styles.transcriptInput}
            />
            {transcriptDraft.trim().length > 0 && onInsertTextBelow ? (
              <View style={styles.inlineActionRow}>
                <Pressable
                  onPress={() => {
                    hapticLight();
                    onInsertTextBelow(transcriptDraft.trim());
                  }}
                  style={({ pressed }) => [styles.inlineActionPill, pressed && styles.pressed]}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel="Insert transcript as editable text"
                >
                  <Feather name="corner-down-right" size={12} color={colors.accent} />
                  <Text
                    style={styles.inlineActionText}
                    maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                  >
                    Insert transcript as text
                  </Text>
                </Pressable>
              </View>
            ) : null}
          </>
        ) : null}

        {item.kind === 'photo' ? (
          <Pressable
            onPress={() => (onOpenPhotoGallery ? onOpenPhotoGallery(item) : setLightboxOpen(true))}
            style={({ pressed }) => [pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="View photo full screen"
          >
            <Image
              source={{ uri: item.thumbUri ?? item.localUri }}
              style={styles.photoPreview}
              resizeMode="cover"
            />
          </Pressable>
        ) : null}

        {item.kind === 'video' ? (
          playingVideo ? (
            <InlineVideoPlayer uri={item.localUri} durationMs={item.durationMs} />
          ) : (
            <Pressable
              onPress={() => setPlayingVideo(true)}
              style={({ pressed }) => [styles.videoPosterWrap, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Play video"
            >
              {item.thumbUri ? (
                <Image
                  source={{ uri: item.thumbUri }}
                  style={styles.photoPreview}
                  resizeMode="cover"
                />
              ) : (
                <View style={[styles.photoPreview, styles.videoPlaceholder]}>
                  <Feather name="film" size={32} color={colors.textTertiary} />
                </View>
              )}
              <View style={styles.videoOverlay}>
                <View style={styles.videoPlayCircle}>
                  <Feather name="play" size={22} color="#ffffff" />
                </View>
                {item.durationMs ? (
                  <View style={styles.durationBadge}>
                    <Text style={styles.durationBadgeText}>
                      {formatDurationSec(item.durationMs)}
                    </Text>
                  </View>
                ) : null}
              </View>
            </Pressable>
          )
        ) : null}

        {/* User's own caption upfront (for Photo & Video) */}
        {item.kind !== 'voice' ? (
          <TextInput
            value={captionDraft}
            onFocus={() => {
              focusedFieldRef.current = 'caption';
            }}
            onChangeText={(val) => handleFieldChange('caption', val)}
            onBlur={() => void handleSaveCaption()}
            multiline
            placeholder="Add a note or caption about this moment…"
            placeholderTextColor={colors.placeholder}
            style={styles.captionInput}
          />
        ) : null}

        {/* People chips upfront */}
        <View style={styles.peopleRow}>
          {item.people.map((person) => (
            <Pressable
              key={person.id}
              onPress={() => onSelectPerson?.(person)}
              onLongPress={() => handleRequestRemovePerson(person)}
              style={({ pressed }) => [styles.personChip, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel={`Filter by ${person.name}. Long press to remove tag.`}
            >
              <Feather name="user" size={11} color={colors.accent} />
              <Text style={styles.personChipText}>{person.name}</Text>
            </Pressable>
          ))}
          <Pressable
            onPress={() => setPersonModalOpen(true)}
            style={({ pressed }) => [styles.addPersonChip, pressed && styles.pressed]}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Tag a person"
          >
            <Feather name="plus" size={11} color={colors.textSecondary} />
            <Text style={styles.addPersonText}>Person</Text>
          </Pressable>
        </View>

        {/* Processing status indicator */}
        {item.processingStatus !== 'ready' ? (
          <View style={styles.statusRow}>
            {item.processingStatus === 'processing' ? (
              <ActivityIndicator size="small" color={colors.accent} />
            ) : (
              <Feather
                name={item.processingStatus === 'error' ? 'alert-circle' : 'clock'}
                size={13}
                color={item.processingStatus === 'error' ? colors.danger : colors.textTertiary}
              />
            )}
            <Text
              style={[
                styles.statusText,
                item.processingStatus === 'error' && styles.errorText,
              ]}
              numberOfLines={2}
            >
              {item.processingStatus === 'processing'
                ? item.kind === 'voice'
                  ? 'Transcribing via OpenRouter…'
                  : 'Indexing memory via OpenRouter…'
                : item.processingError || 'Queued — will process automatically when online'}
            </Text>
            {item.processingStatus === 'error' || item.processingStatus === 'queued' ? (
              <Pressable
                onPress={() => void retryMediaProcessing(item.id)}
                style={({ pressed }) => [styles.retryPill, pressed && styles.pressed]}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="Retry processing memory"
              >
                <Text style={styles.retryText}>Retry</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {/* Collapsed 1-line OCR quick-action bar when scanned text is available */}
        {item.kind !== 'voice' && item.ocrText?.trim() ? (
          <View style={styles.inlineActionRow}>
            <Pressable
              onPress={() => void handleCopyOcr(item.ocrText!)}
              style={({ pressed }) => [styles.inlineActionPill, pressed && styles.pressed]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Copy OCR text"
            >
              <Feather name="copy" size={12} color={colors.accent} />
              <Text
                style={styles.inlineActionText}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
              >
                Copy OCR
              </Text>
            </Pressable>
            {onInsertTextBelow ? (
              <Pressable
                onPress={() => {
                  hapticLight();
                  onInsertTextBelow(item.ocrText!.trim());
                }}
                style={({ pressed }) => [styles.inlineActionPill, pressed && styles.pressed]}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="Insert OCR text into journal"
              >
                <Feather name="corner-down-right" size={12} color={colors.accent} />
                <Text
                  style={styles.inlineActionText}
                  maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                >
                  Insert OCR
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {/* Collapsible, editable "Memory details" drawer (AI summary / OCR / video transcript / place) */}
        {item.kind !== 'voice' && (hasMemoryDetails || item.processingStatus === 'ready') ? (
          <View style={styles.detailsWrap}>
            <Pressable
              onPress={() => setDetailsOpen((v) => !v)}
              style={({ pressed }) => [styles.detailsToggle, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel={detailsOpen ? 'Hide memory details' : 'Show memory details'}
            >
              <Text style={styles.detailsToggleText}>
                Memory details{item.ocrText ? ' · OCR' : ''}
                {item.kind === 'video' && item.transcript ? ' · Transcript' : ''}
              </Text>
              <Feather
                name={detailsOpen ? 'chevron-up' : 'chevron-down'}
                size={14}
                color={colors.textTertiary}
              />
            </Pressable>

            {detailsOpen ? (
              <View style={styles.detailsBody}>
                <Text style={styles.detailLabel}>Place / Location</Text>
                <TextInput
                  value={locationDraft}
                  onFocus={() => {
                    focusedFieldRef.current = 'location';
                  }}
                  onChangeText={(val) => handleFieldChange('location', val)}
                  onBlur={() => void handleSaveMemoryDetails('location')}
                  placeholder="e.g. Front porch, Lake Trail, St. Jude's"
                  placeholderTextColor={colors.placeholder}
                  style={styles.detailInput}
                />

                <Text style={styles.detailLabel}>Visual summary (searchable)</Text>
                <TextInput
                  value={summaryDraft}
                  onFocus={() => {
                    focusedFieldRef.current = 'summary';
                  }}
                  onChangeText={(val) => handleFieldChange('summary', val)}
                  onBlur={() => void handleSaveMemoryDetails('summary')}
                  multiline
                  placeholder="No visual summary yet"
                  placeholderTextColor={colors.placeholder}
                  style={styles.detailInput}
                />

                {item.kind === 'video' ? (
                  <>
                    <Text style={styles.detailLabel}>Spoken transcript</Text>
                    <TextInput
                      value={transcriptDraft}
                      onFocus={() => {
                        focusedFieldRef.current = 'transcript';
                      }}
                      onChangeText={(val) => handleFieldChange('transcript', val)}
                      onBlur={() => void handleSaveTranscript()}
                      multiline
                      placeholder="No speech detected"
                      placeholderTextColor={colors.placeholder}
                      style={styles.detailInput}
                    />
                  </>
                ) : null}

                <Text style={styles.detailLabel}>Handwritten / visible text (OCR)</Text>
                <TextInput
                  value={ocrDraft}
                  onFocus={() => {
                    focusedFieldRef.current = 'ocr';
                  }}
                  onChangeText={(val) => handleFieldChange('ocr', val)}
                  onBlur={() => void handleSaveMemoryDetails('ocr')}
                  multiline
                  placeholder="No visible text extracted"
                  placeholderTextColor={colors.placeholder}
                  style={styles.detailInput}
                />
                {ocrDraft.trim().length > 0 ? (
                  <View style={styles.inlineActionRow}>
                    <Pressable
                      onPress={() => void handleCopyOcr(ocrDraft)}
                      style={({ pressed }) => [styles.inlineActionPill, pressed && styles.pressed]}
                      hitSlop={6}
                      accessibilityRole="button"
                    >
                      <Feather name="copy" size={12} color={colors.accent} />
                      <Text
                        style={styles.inlineActionText}
                        maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                      >
                        Copy OCR
                      </Text>
                    </Pressable>
                    {onInsertTextBelow ? (
                      <Pressable
                        onPress={() => {
                          hapticLight();
                          onInsertTextBelow(ocrDraft.trim());
                        }}
                        style={({ pressed }) => [styles.inlineActionPill, pressed && styles.pressed]}
                        hitSlop={6}
                        accessibilityRole="button"
                      >
                        <Feather name="corner-down-right" size={12} color={colors.accent} />
                        <Text
                          style={styles.inlineActionText}
                          maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                        >
                          Insert OCR
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}
              </View>
            ) : null}
          </View>
        ) : null}
      </View>

      {/* Full-screen Photo Lightbox (lazy-mounted only when open) */}
      {lightboxOpen ? (
        <MediaLightboxModal
          uri={item.localUri}
          caption={item.caption}
          styles={styles}
          onClose={handleCloseLightbox}
        />
      ) : null}

      {/* Tag a Person modal with autocomplete (lazy-mounted only when open) */}
      {personModalOpen ? (
        <PersonTagModal
          linkedPeople={item.people}
          colors={colors}
          styles={styles}
          onAddPerson={handleAddPerson}
          onClose={handleClosePersonModal}
        />
      ) : null}
    </Pressable>
  );
});

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    card: {
      marginVertical: spacing.sm,
      backgroundColor: colors.surface,
      borderRadius: radii.md,
      borderWidth: 1,
      borderColor: colors.border,
      padding: spacing.md,
      overflow: 'hidden',
    },
    cardInner: {
      gap: spacing.sm,
    },
    pressed: {
      opacity: 0.65,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.xs,
    },
    kindRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      flex: 1,
      minWidth: 0,
    },
    kindLabel: {
      flexShrink: 1,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textSecondary,
    },
    locationText: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.textTertiary,
      flexShrink: 1,
    },
    headerActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      flexShrink: 0,
    },
    echoBtn: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 999,
      backgroundColor: colors.accentSoft,
    },
    echoBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11.5,
      color: colors.accent,
    },
    deleteIconBtn: {
      width: 40,
      height: 40,
      borderRadius: 15,
      alignItems: 'center',
      justifyContent: 'center',
    },
    audioRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      backgroundColor: colors.background,
      borderRadius: radii.sm,
      padding: spacing.sm,
      borderWidth: 1,
      borderColor: colors.border,
    },
    playCircle: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: colors.accent,
      alignItems: 'center',
      justifyContent: 'center',
    },
    audioTrackWrap: {
      flex: 1,
      gap: 2,
    },
    waveformScrubArea: {
      paddingVertical: 6,
      justifyContent: 'center',
    },
    waveformRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      height: 30,
      gap: 2,
    },
    waveformBar: {
      flex: 1,
      maxWidth: 4,
      minWidth: 2,
      borderRadius: 2,
    },
    speedPill: {
      minWidth: 40,
      height: 30,
      paddingHorizontal: 8,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    speedPillText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11.5,
      color: colors.accent,
      fontVariant: ['tabular-nums'],
    },
    inlineActionRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    inlineActionPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 999,
      backgroundColor: colors.accentSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    inlineActionText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11.5,
      color: colors.accent,
    },
    audioTrackHitArea: {
      paddingVertical: 8,
      justifyContent: 'center',
    },
    audioTrack: {
      height: 5,
      borderRadius: 3,
      backgroundColor: colors.border,
      overflow: 'hidden',
    },
    audioFill: {
      height: 5,
      backgroundColor: colors.accent,
    },
    audioTimeRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
    },
    audioTime: {
      fontFamily: fontFamilies.sans,
      fontSize: 11,
      color: colors.textTertiary,
      fontVariant: ['tabular-nums'],
    },
    transcriptInput: {
      fontFamily: fontFamilies.serif,
      fontSize: 17,
      lineHeight: 26,
      color: colors.textPrimary,
      padding: 0,
    },
    photoPreview: {
      width: '100%',
      height: 220,
      borderRadius: radii.sm,
      backgroundColor: colors.surfaceElevated,
    },
    videoPosterWrap: {
      position: 'relative',
      borderRadius: radii.sm,
      overflow: 'hidden',
    },
    videoPlaceholder: {
      alignItems: 'center',
      justifyContent: 'center',
    },
    videoOverlay: {
      position: 'absolute',
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'rgba(28, 25, 21, 0.22)',
    },
    videoPlayCircle: {
      width: 52,
      height: 52,
      borderRadius: 26,
      backgroundColor: 'rgba(28, 25, 21, 0.65)',
      alignItems: 'center',
      justifyContent: 'center',
    },
    durationBadge: {
      position: 'absolute',
      right: 10,
      bottom: 10,
      backgroundColor: 'rgba(28, 25, 21, 0.72)',
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: radii.sm,
    },
    durationBadgeText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11,
      color: '#ffffff',
    },
    videoPlayerOuter: {
      borderRadius: radii.sm,
      overflow: 'hidden',
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.background,
    },
    videoPlayerBox: {
      width: '100%',
      height: 240,
      overflow: 'hidden',
      backgroundColor: '#1a1816',
    },
    videoView: {
      width: '100%',
      height: '100%',
    },
    videoControlsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 8,
      paddingVertical: 6,
      backgroundColor: colors.background,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    videoMuteBtn: {
      width: 34,
      height: 34,
      borderRadius: 17,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    videoScrubWrap: {
      flex: 1,
      position: 'relative',
      justifyContent: 'center',
    },
    videoPreviewPill: {
      position: 'absolute',
      top: -22,
      alignSelf: 'center',
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: 6,
      backgroundColor: colors.textPrimary,
      zIndex: 5,
    },
    videoPreviewText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 10,
      color: colors.surface,
      fontVariant: ['tabular-nums'],
    },
    videoTimeReadout: {
      fontFamily: fontFamilies.sans,
      fontSize: 11,
      color: colors.textTertiary,
      fontVariant: ['tabular-nums'],
    },
    captionInput: {
      fontFamily: fontFamilies.serif,
      fontSize: 16,
      lineHeight: 24,
      color: colors.textPrimary,
      padding: 0,
    },
    peopleRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
    },
    personChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      maxWidth: '100%',
      minHeight: 38,
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 999,
      backgroundColor: colors.accentSoft,
      borderWidth: 1,
      borderColor: colors.border,
    },
    personChipText: {
      flexShrink: 1,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textPrimary,
    },
    addPersonChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 3,
      minHeight: 38,
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 999,
      borderWidth: 1,
      borderStyle: 'dashed',
      borderColor: colors.border,
    },
    addPersonText: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.textSecondary,
    },
    statusRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingTop: 2,
    },
    statusText: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.textTertiary,
    },
    errorText: {
      color: colors.danger,
    },
    retryPill: {
      minHeight: 38,
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: radii.sm,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.background,
      justifyContent: 'center',
    },
    retryText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11.5,
      color: colors.accent,
    },
    detailsWrap: {
      borderTopWidth: 1,
      borderColor: colors.border,
      paddingTop: spacing.xs,
    },
    detailsToggle: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      minHeight: 44,
      paddingVertical: 6,
    },
    detailsToggleText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12.5,
      color: colors.textTertiary,
    },
    detailsBody: {
      gap: 6,
      marginTop: spacing.xs,
    },
    detailLabel: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11,
      letterSpacing: 0.4,
      color: colors.textTertiary,
      textTransform: 'uppercase',
    },
    detailInput: {
      backgroundColor: colors.background,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radii.sm,
      paddingHorizontal: spacing.sm,
      paddingVertical: 8,
      fontFamily: fontFamilies.sans,
      fontSize: 13.5,
      color: colors.textPrimary,
    },
    lightboxBackdrop: {
      flex: 1,
      backgroundColor: 'rgba(18, 16, 14, 0.95)',
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.xxl,
    },
    lightboxClose: {
      position: 'absolute',
      right: 16,
      zIndex: 10,
      width: 44,
      height: 44,
      borderRadius: 22,
      backgroundColor: 'rgba(255, 255, 255, 0.14)',
      alignItems: 'center',
      justifyContent: 'center',
    },
    lightboxImage: {
      flex: 1,
      width: '100%',
    },
    lightboxCaption: {
      marginTop: spacing.md,
      fontFamily: fontFamilies.serif,
      fontSize: 17,
      lineHeight: 23,
      color: '#f7f4ee',
      textAlign: 'center',
    },
    modalBackdrop: {
      flex: 1,
      backgroundColor: colors.overlayBackdrop,
      justifyContent: 'center',
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.xxl,
    },
    personModal: {
      backgroundColor: colors.background,
      borderRadius: radii.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      padding: spacing.lg,
      gap: spacing.sm,
      maxHeight: '85%',
      overflow: 'hidden',
    },
    personModalTitle: {
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 20,
      color: colors.textPrimary,
    },
    personInputRow: {
      flexDirection: 'row',
      gap: spacing.xs,
    },
    personInput: {
      flex: 1,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radii.sm,
      paddingHorizontal: spacing.sm,
      paddingVertical: 10,
      fontFamily: fontFamilies.sans,
      fontSize: 14,
      color: colors.textPrimary,
    },
    addBtn: {
      backgroundColor: colors.accent,
      paddingHorizontal: 16,
      minHeight: 40,
      borderRadius: radii.sm,
      justifyContent: 'center',
    },
    addBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13.5,
      color: colors.surface,
    },
    suggestRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      minHeight: 44,
      paddingVertical: 10,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    suggestName: {
      flex: 1,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 14,
      color: colors.textPrimary,
    },
    suggestCount: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.textTertiary,
    },
  });
}
