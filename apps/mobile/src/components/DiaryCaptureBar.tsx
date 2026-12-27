/**
 * DiaryCaptureBar — quiet cream-paper docked footer bar for Voice, Photo,
 * Video, and active-entry Echoes inside the Journal.
 *
 * Local Voice, Photo, Video capture and offline Echoes are available to all
 * users; cloud AI transcription, vision, and OCR run when OpenRouter is enabled.
 *
 * Mounts the native `useAudioRecorder` hook ONLY while actively recording so
 * idle Journal sessions never poll native Android audio.
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from 'expo-audio';
import * as ImagePicker from 'expo-image-picker';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  radii,
  spacing,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import {
  downsampleWaveformPeaks,
  formatCredits,
  normalizeMeteringDb,
} from '@resonance/core';
import {
  hapticLight,
  hapticMedium,
  hapticSelection,
  showToast,
  useKeepScreenAwake,
} from '@resonance/ui';
import { useOpenRouterStore } from '../openrouter/openrouterStore';
import { useDiaryMediaStore } from '../diary/diaryMediaService';
import {
  enqueueVoiceRecorderOp,
  useVoiceRecordingStore,
} from '../diary/voiceRecordingStore';
import { CreditPacksModal } from './CreditPacksModal';
import { BottomSheetModal } from './BottomSheetModal';

interface Props {
  activeEntryText?: string | null;
  onTriggerEchoes?: (text: string) => void;
  onMediaAdded?: () => void;
  autoStartVoiceNonce?: number;
}

const LIVE_BAR_COUNT = 24;

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

async function resetAudioModeSafe(): Promise<void> {
  try {
    await setAudioModeAsync({
      allowsRecording: false,
      playsInSilentMode: true,
    });
  } catch {
    // non-fatal
  }
}

// ── Active Voice Recorder Strip (mounted only while recording) ──────────────

function VoiceRecorderStrip({
  sessionId,
  onFinished,
  onCancel,
}: {
  sessionId: number;
  onFinished: (uri: string, durationMs: number, waveformPeaks: number[]) => Promise<void>;
  onCancel: () => void;
}): ReactNode {
  const { colors, isDark } = useTheme();
  const styles = useMemo(() => createStyles(colors, isDark), [colors, isDark]);
  useKeepScreenAwake(true, 'voice-recording');

  const recorder = useAudioRecorder({
    ...RecordingPresets.HIGH_QUALITY,
    isMeteringEnabled: true,
  });
  const recorderState = useAudioRecorderState(recorder, 100);
  const [saving, setSaving] = useState(false);
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  pausedRef.current = paused;
  const stoppedRef = useRef(false);
  const mountedRef = useRef(true);
  const recorderRef = useRef(recorder);
  recorderRef.current = recorder;
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  const onFinishedRef = useRef(onFinished);
  onFinishedRef.current = onFinished;

  const livePeaksRef = useRef<number[]>([]);
  const [liveBars, setLiveBars] = useState<number[]>(() => Array(LIVE_BAR_COUNT).fill(0.14));

  const stopRecorderOnce = useCallback(async () => {
    if (stoppedRef.current) return;
    stoppedRef.current = true;
    await enqueueVoiceRecorderOp(async () => {
      try {
        const rec = recorderRef.current;
        if (rec.isRecording || pausedRef.current) {
          await rec.stop();
        }
      } catch {
        // ignore double/late stop errors
      } finally {
        pausedRef.current = false;
        await resetAudioModeSafe();
      }
    });
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    stoppedRef.current = false;
    let active = true;

    void enqueueVoiceRecorderOp(async () => {
      if (!active || stoppedRef.current) return;
      try {
        await setAudioModeAsync({
          allowsRecording: true,
          playsInSilentMode: true,
        });
        if (!active || stoppedRef.current) {
          await resetAudioModeSafe();
          return;
        }
        await recorderRef.current.prepareToRecordAsync();
        if (!active || stoppedRef.current) {
          await resetAudioModeSafe();
          return;
        }
        recorderRef.current.record();
        useVoiceRecordingStore.getState().setPhaseForSession(sessionId, 'recording');
      } catch (err) {
        await resetAudioModeSafe();
        if (active) {
          Alert.alert(
            'Could not start recording',
            err instanceof Error ? err.message : 'Please try again.'
          );
          onCancelRef.current();
        }
      }
    });

    return () => {
      active = false;
      mountedRef.current = false;
      void stopRecorderOnce();
    };
  }, [sessionId, stopRecorderOnce]);

  useEffect(() => {
    if (paused || !recorderState.isRecording) return;
    const amp = normalizeMeteringDb(recorderState.metering);
    livePeaksRef.current.push(amp);
    setLiveBars((prev) => {
      const next = prev.slice(1);
      next.push(amp);
      return next;
    });
  }, [paused, recorderState.isRecording, recorderState.metering, recorderState.durationMillis]);

  const handleTogglePause = useCallback(() => {
    if (saving || stoppedRef.current) return;
    hapticSelection();
    const shouldResume = pausedRef.current;
    void enqueueVoiceRecorderOp(async () => {
      if (stoppedRef.current || !mountedRef.current) return;
      try {
        if (shouldResume) {
          recorderRef.current.record();
          pausedRef.current = false;
          if (mountedRef.current) setPaused(false);
          useVoiceRecordingStore.getState().setPhaseForSession(sessionId, 'recording');
        } else {
          recorderRef.current.pause();
          pausedRef.current = true;
          if (mountedRef.current) setPaused(true);
          useVoiceRecordingStore.getState().setPhaseForSession(sessionId, 'paused');
        }
      } catch (err) {
        showToast({
          message: err instanceof Error ? err.message : 'Could not toggle pause.',
          tone: 'warning',
        });
      }
    });
  }, [saving, sessionId]);

  const handleCancel = useCallback(async () => {
    if (saving) return;
    await stopRecorderOnce();
    onCancelRef.current();
  }, [saving, stopRecorderOnce]);

  const handleSave = useCallback(async () => {
    if (saving || stoppedRef.current) return;
    setSaving(true);
    useVoiceRecordingStore.getState().setPhaseForSession(sessionId, 'saving');
    const durationMs = recorderState.durationMillis ?? 0;
    const peaks = downsampleWaveformPeaks(livePeaksRef.current, 36);
    try {
      await stopRecorderOnce();
      hapticMedium();
      const rec = recorderRef.current;
      const uri = rec.uri ?? rec.getStatus()?.url ?? null;
      if (!uri) {
        showToast({ message: 'Recording unavailable. Please try again.', tone: 'warning' });
        onCancelRef.current();
        return;
      }
      await onFinishedRef.current(uri, Math.max(1000, durationMs), peaks);
    } catch (err) {
      showToast({
        message: err instanceof Error ? err.message : 'Could not save voice note.',
        tone: 'warning',
      });
      onCancelRef.current();
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  }, [saving, sessionId, recorderState.durationMillis, stopRecorderOnce]);

  return (
    <View style={styles.recordingFloatingWrap} pointerEvents="box-none">
      <View style={styles.recordingPill}>
        <View style={styles.recLeft}>
          <View style={[styles.recDot, paused && styles.recDotPaused]} />
          <View>
            <Text style={styles.recTimer} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
              {formatDuration(recorderState.durationMillis ?? 0)}
            </Text>
            {paused ? (
              <Text style={styles.recPausedLabel} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                Paused
              </Text>
            ) : null}
          </View>
        </View>

        <View
          style={[styles.liveWaveRow, paused && styles.liveWavePaused]}
          accessibilityLabel="Live audio waveform"
        >
          {liveBars.map((amp, idx) => (
            <View
              key={idx}
              style={[
                styles.liveWaveBar,
                {
                  height: Math.max(4, Math.round(amp * 24)),
                  backgroundColor: paused ? colors.textTertiary : colors.accent,
                },
              ]}
            />
          ))}
        </View>

        <View style={styles.recActions}>
          <Pressable
            onPress={handleTogglePause}
            disabled={saving}
            style={({ pressed }) => [styles.recIconBtn, pressed && styles.pressed]}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={paused ? 'Resume recording' : 'Pause recording'}
          >
            <Feather
              name={paused ? 'play' : 'pause'}
              size={16}
              color={colors.textPrimary}
            />
          </Pressable>
          <Pressable
            onPress={() => void handleCancel()}
            disabled={saving}
            style={({ pressed }) => [styles.recIconBtn, pressed && styles.pressed]}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Discard voice note"
          >
            <Feather name="trash-2" size={16} color={colors.textSecondary} />
          </Pressable>
          <Pressable
            onPress={() => void handleSave()}
            disabled={saving}
            style={({ pressed }) => [styles.recSaveCircle, pressed && styles.pressed]}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Save voice note"
          >
            {saving ? (
              <ActivityIndicator size="small" color={colors.surface} />
            ) : (
              <Feather name="check" size={16} color={colors.surface} />
            )}
          </Pressable>
        </View>
      </View>
    </View>
  );
}

// ── Persistent Voice Recorder Host (lives outside toolbar swap ternary) ────

export function VoiceRecorderHost({
  onMediaAdded,
}: {
  onMediaAdded?: () => void;
}): ReactNode {
  const phase = useVoiceRecordingStore((s) => s.phase);
  const sessionId = useVoiceRecordingStore((s) => s.sessionId);
  const autoStartNonce = useVoiceRecordingStore((s) => s.autoStartNonce);
  const addVoiceNote = useDiaryMediaStore((s) => s.addVoiceNote);
  const lastAutoStartNonceRef = useRef(0);

  const startFromPermission = useCallback(async () => {
    if (useVoiceRecordingStore.getState().phase !== 'idle') return;
    try {
      const perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) {
        Alert.alert(
          'Microphone permission needed',
          'Allow microphone access in device Settings to record voice diary notes.'
        );
        return;
      }
      hapticLight();
      useVoiceRecordingStore.getState().requestStart();
    } catch (err) {
      showToast({
        message: err instanceof Error ? err.message : 'Could not request microphone permission.',
        tone: 'warning',
      });
    }
  }, []);

  useEffect(() => {
    if (
      autoStartNonce > 0 &&
      autoStartNonce !== lastAutoStartNonceRef.current &&
      phase === 'idle'
    ) {
      lastAutoStartNonceRef.current = autoStartNonce;
      void startFromPermission();
    }
  }, [autoStartNonce, phase, startFromPermission]);

  const handleFinished = useCallback(
    async (uri: string, durationMs: number, waveformPeaks: number[]) => {
      try {
        await addVoiceNote({
          sourceUri: uri,
          durationMs,
          mimeType: 'audio/m4a',
          waveformPeaks,
        });
        showToast({ message: 'Voice note saved', tone: 'success' });
        onMediaAdded?.();
      } catch (err) {
        showToast({
          message: err instanceof Error ? err.message : 'Could not save voice note.',
          tone: 'warning',
        });
      } finally {
        useVoiceRecordingStore.getState().endSession(sessionId);
      }
    },
    [addVoiceNote, onMediaAdded, sessionId]
  );

  const handleCancel = useCallback(() => {
    useVoiceRecordingStore.getState().endSession(sessionId);
  }, [sessionId]);

  if (phase === 'idle') return null;

  return (
    <VoiceRecorderStrip
      key={sessionId}
      sessionId={sessionId}
      onFinished={handleFinished}
      onCancel={handleCancel}
    />
  );
}

// ── Main Floating Icon Dock ─────────────────────────────────────────────────

export const DiaryCaptureBar = memo(function DiaryCaptureBar({
  activeEntryText,
  onTriggerEchoes,
  onMediaAdded,
  autoStartVoiceNonce = 0,
}: Props): ReactNode {
  const { colors, isDark } = useTheme();
  const styles = useMemo(() => createStyles(colors, isDark), [colors, isDark]);

  const fundingSource = useOpenRouterStore((s) => s.fundingSource);
  const creditsExhausted = useOpenRouterStore((s) => s.creditsExhausted);
  const showCreditsEmptyPill =
    fundingSource === 'resonance_credits' && creditsExhausted;

  const isRecordingActive = useVoiceRecordingStore((s) => s.phase !== 'idle');
  const addPhotos = useDiaryMediaStore((s) => s.addPhotos);
  const addVideo = useDiaryMediaStore((s) => s.addVideo);

  const [pickerSheet, setPickerSheet] = useState<'photo' | 'video' | null>(null);
  const [topUpVisible, setTopUpVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const lastAutoStartNonceRef = useRef(0);

  const startVoiceRecording = useCallback(async () => {
    if (useVoiceRecordingStore.getState().phase !== 'idle') return;
    try {
      const perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) {
        Alert.alert(
          'Microphone permission needed',
          'Allow microphone access in device Settings to record voice diary notes.'
        );
        return;
      }
      hapticLight();
      useVoiceRecordingStore.getState().requestStart();
    } catch (err) {
      showToast({
        message: err instanceof Error ? err.message : 'Could not request microphone permission.',
        tone: 'warning',
      });
    }
  }, []);

  useEffect(() => {
    if (
      autoStartVoiceNonce > 0 &&
      autoStartVoiceNonce !== lastAutoStartNonceRef.current &&
      !isRecordingActive
    ) {
      lastAutoStartNonceRef.current = autoStartVoiceNonce;
      void startVoiceRecording();
    }
  }, [autoStartVoiceNonce, isRecordingActive, startVoiceRecording]);

  const pickPhotoFromCamera = useCallback(async () => {
    setPickerSheet(null);
    setBusy(true);
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        Alert.alert('Camera permission needed', 'Allow camera access to take a diary photo.');
        return;
      }
      const res = await ImagePicker.launchCameraAsync({
        mediaTypes: ['images'],
        quality: 0.88,
      });
      if (!res.canceled && res.assets.length > 0) {
        await addPhotos({ assets: res.assets });
        onMediaAdded?.();
      }
    } catch (err) {
      Alert.alert(
        'Could not add photo',
        err instanceof Error ? err.message : 'Please try again.'
      );
    } finally {
      setBusy(false);
    }
  }, [addPhotos, onMediaAdded]);

  const pickPhotosFromLibrary = useCallback(async () => {
    setPickerSheet(null);
    setBusy(true);
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert(
          'Photo library permission needed',
          'Allow photo access to attach photos to your diary.'
        );
        return;
      }
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsMultipleSelection: true,
        selectionLimit: 6,
        quality: 0.88,
      });
      if (!res.canceled && res.assets.length > 0) {
        await addPhotos({ assets: res.assets });
        onMediaAdded?.();
      }
    } catch (err) {
      Alert.alert(
        'Could not add photos',
        err instanceof Error ? err.message : 'Please try again.'
      );
    } finally {
      setBusy(false);
    }
  }, [addPhotos, onMediaAdded]);

  const recordVideoFromCamera = useCallback(async () => {
    setPickerSheet(null);
    setBusy(true);
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        Alert.alert('Camera permission needed', 'Allow camera access to record a diary video.');
        return;
      }
      const res = await ImagePicker.launchCameraAsync({
        mediaTypes: ['videos'],
        videoMaxDuration: 60,
        videoQuality: ImagePicker.UIImagePickerControllerQualityType?.Medium,
      });
      if (!res.canceled && res.assets[0]) {
        const a = res.assets[0];
        await addVideo({
          sourceUri: a.uri,
          durationMs: a.duration ?? null,
          width: a.width ?? null,
          height: a.height ?? null,
          mimeType: a.mimeType ?? 'video/mp4',
          fileSize: a.fileSize ?? null,
        });
        onMediaAdded?.();
      }
    } catch (err) {
      Alert.alert(
        'Could not add video',
        err instanceof Error ? err.message : 'Please try again.'
      );
    } finally {
      setBusy(false);
    }
  }, [addVideo, onMediaAdded]);

  const pickVideoFromLibrary = useCallback(async () => {
    setPickerSheet(null);
    setBusy(true);
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert(
          'Photo library permission needed',
          'Allow library access to attach a video to your diary.'
        );
        return;
      }
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['videos'],
        videoQuality: ImagePicker.UIImagePickerControllerQualityType?.Medium,
      });
      if (!res.canceled && res.assets[0]) {
        const a = res.assets[0];
        await addVideo({
          sourceUri: a.uri,
          durationMs: a.duration ?? null,
          width: a.width ?? null,
          height: a.height ?? null,
          mimeType: a.mimeType ?? 'video/mp4',
          fileSize: a.fileSize ?? null,
        });
        onMediaAdded?.();
      }
    } catch (err) {
      Alert.alert(
        'Could not add video',
        err instanceof Error ? err.message : 'Please try again.'
      );
    } finally {
      setBusy(false);
    }
  }, [addVideo, onMediaAdded]);

  const canEchoActive = Boolean(
    activeEntryText && activeEntryText.trim().length >= 12 && onTriggerEchoes
  );

  return (
    <>
      {!isRecordingActive ? (
        <View style={styles.floatingWrap} pointerEvents="box-none">
          {canEchoActive ? (
            <Pressable
              onPress={() => onTriggerEchoes?.(activeEntryText!.trim())}
              style={({ pressed }) => [styles.floatingCircle, pressed && styles.pressed]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Find echoes for current entry"
            >
              <Text style={styles.echoGlyph} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>✦</Text>
            </Pressable>
          ) : null}

          {showCreditsEmptyPill ? (
            <Pressable
              onPress={() => setTopUpVisible(true)}
              style={({ pressed }) => [styles.creditsEmptyPill, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Resonance Credits empty. Tap to top up."
            >
              <Feather name="alert-circle" size={13} color={colors.accent} />
              <Text style={styles.creditsEmptyText} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>Credits empty</Text>
            </Pressable>
          ) : null}

          <View style={styles.floatingCapsule}>
            <Pressable
              onPress={() => void startVoiceRecording()}
              disabled={busy}
              style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Record voice diary note"
            >
              <Feather name="mic" size={18} color={colors.accent} />
            </Pressable>
            <View style={styles.hairlineDivider} />
            <Pressable
              onPress={() => setPickerSheet('photo')}
              disabled={busy}
              style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Add diary photo"
            >
              <Feather name="camera" size={18} color={colors.accent} />
            </Pressable>
            <View style={styles.hairlineDivider} />
            <Pressable
              onPress={() => setPickerSheet('video')}
              disabled={busy}
              style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Add diary video"
            >
              <Feather name="video" size={18} color={colors.accent} />
            </Pressable>
            {busy ? (
              <View style={styles.busyWrap}>
                <ActivityIndicator size="small" color={colors.accent} />
              </View>
            ) : null}
          </View>
        </View>
      ) : null}

      {/* Photo / Video source chooser */}
      {pickerSheet !== null ? (
        <BottomSheetModal
          visible
          onClose={() => setPickerSheet(null)}
          height={undefined}
          maxHeight="50%"
          header={
            <View style={styles.sheetHeader}>
              <Text style={styles.sheetTitle} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                {pickerSheet === 'photo' ? 'Add Photo Memory' : 'Add Video Memory'}
              </Text>
              <Pressable
                onPress={() => setPickerSheet(null)}
                hitSlop={10}
                style={({ pressed }) => [styles.sheetCloseBtn, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel="Close chooser"
              >
                <Feather name="x" size={20} color={colors.textSecondary} />
              </Pressable>
            </View>
          }
        >
          <View style={styles.sheetBody}>
            <Pressable
              onPress={() => {
                hapticLight();
                void (pickerSheet === 'photo'
                  ? pickPhotoFromCamera()
                  : recordVideoFromCamera());
              }}
              style={({ pressed }) => [styles.sheetOption, pressed && styles.pressed]}
              accessibilityRole="button"
            >
              <Feather
                name={pickerSheet === 'photo' ? 'camera' : 'video'}
                size={18}
                color={colors.accent}
              />
              <Text style={styles.sheetOptionText} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                {pickerSheet === 'photo' ? 'Take a photo' : 'Record a short video'}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => {
                hapticLight();
                void (pickerSheet === 'photo'
                  ? pickPhotosFromLibrary()
                  : pickVideoFromLibrary());
              }}
              style={({ pressed }) => [styles.sheetOption, pressed && styles.pressed]}
              accessibilityRole="button"
            >
              <Feather name="image" size={18} color={colors.accent} />
              <Text style={styles.sheetOptionText} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                {pickerSheet === 'photo'
                  ? 'Choose from photo library'
                  : 'Choose video from library'}
              </Text>
            </Pressable>
          </View>
        </BottomSheetModal>
      ) : null}

      {topUpVisible ? (
        <CreditPacksModal
          visible
          isTopUp
          onClose={() => setTopUpVisible(false)}
          onPurchased={(res) => {
            setTopUpVisible(false);
            Alert.alert(
              'Credits added',
              `${formatCredits(res.creditsGranted)} added to your Resonance Cloud balance.`
            );
          }}
          onOpenRecoveryRestore={() => setTopUpVisible(false)}
        />
      ) : null}
    </>
  );
});

function createStyles(colors: ThemeColors, isDark: boolean) {
  const pillSurface = isDark
    ? 'rgba(33, 30, 26, 0.96)'
    : 'rgba(249, 246, 239, 0.94)';
  return StyleSheet.create({
    floatingWrap: {
      position: 'absolute',
      right: 16,
      bottom: 14,
      zIndex: 20,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    floatingCapsule: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: pillSurface,
      borderRadius: 999,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      paddingHorizontal: 5,
      paddingVertical: 4,
      shadowColor: '#000000',
      shadowOffset: { width: 0, height: 3 },
      shadowOpacity: isDark ? 0.3 : 0.09,
      shadowRadius: 10,
      elevation: 4,
    },
    floatingCircle: {
      width: 46,
      height: 46,
      borderRadius: 23,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: pillSurface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      shadowColor: '#000000',
      shadowOffset: { width: 0, height: 3 },
      shadowOpacity: isDark ? 0.3 : 0.09,
      shadowRadius: 10,
      elevation: 4,
    },
    echoGlyph: {
      fontSize: 17,
      color: colors.accent,
    },
    iconBtn: {
      width: 46,
      height: 44,
      borderRadius: 22,
      alignItems: 'center',
      justifyContent: 'center',
    },
    hairlineDivider: {
      width: StyleSheet.hairlineWidth,
      height: 18,
      backgroundColor: colors.border,
    },
    busyWrap: {
      paddingHorizontal: 8,
    },
    pressed: {
      opacity: 0.55,
    },
    recordingFloatingWrap: {
      position: 'absolute',
      left: 16,
      right: 16,
      bottom: 14,
      zIndex: 20,
      alignItems: 'flex-end',
    },
    recordingPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      maxWidth: '100%',
      backgroundColor: pillSurface,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: colors.dangerBorder,
      paddingLeft: 14,
      paddingRight: 6,
      paddingVertical: 6,
      shadowColor: '#000000',
      shadowOffset: { width: 0, height: 3 },
      shadowOpacity: isDark ? 0.32 : 0.12,
      shadowRadius: 10,
      elevation: 5,
    },
    recLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      flexShrink: 0,
    },
    recDot: {
      width: 9,
      height: 9,
      borderRadius: 4.5,
      backgroundColor: colors.danger,
    },
    recDotPaused: {
      backgroundColor: colors.textTertiary,
    },
    recTimer: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13.5,
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    recPausedLabel: {
      fontFamily: fontFamilies.sans,
      fontSize: 10,
      color: colors.textTertiary,
      lineHeight: 12,
    },
    liveWaveRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-end',
      gap: 2,
      height: 28,
      flexShrink: 1,
      overflow: 'hidden',
    },
    liveWavePaused: {
      opacity: 0.45,
    },
    liveWaveBar: {
      width: 2.5,
      borderRadius: 2,
    },
    recActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 2,
      flexShrink: 0,
    },
    recIconBtn: {
      width: 44,
      height: 44,
      borderRadius: 22,
      alignItems: 'center',
      justifyContent: 'center',
    },
    recSaveCircle: {
      width: 44,
      height: 44,
      borderRadius: 22,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.accent,
    },
    sheetHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingBottom: spacing.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    sheetTitle: {
      flex: 1,
      minWidth: 0,
      marginRight: spacing.sm,
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 20,
      color: colors.textPrimary,
    },
    sheetCloseBtn: {
      width: 44,
      height: 44,
      borderRadius: 22,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    sheetBody: {
      paddingTop: spacing.md,
      paddingBottom: spacing.md,
      gap: spacing.sm,
    },
    sheetOption: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      minHeight: 50,
      paddingVertical: 14,
      paddingHorizontal: spacing.md,
      borderRadius: radii.md,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    sheetOptionText: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 15,
      color: colors.textPrimary,
    },
    creditsEmptyPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      height: 42,
      paddingHorizontal: 14,
      borderRadius: 21,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      shadowColor: '#000000',
      shadowOpacity: isDark ? 0.25 : 0.08,
      shadowRadius: 8,
      shadowOffset: { width: 0, height: 2 },
      elevation: 3,
    },
    creditsEmptyText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12.5,
      color: colors.accent,
    },
  });
}
