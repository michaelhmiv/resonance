/**
 * DiaryVoiceRecorderStrip — active voice recording UI and `expo-audio` hook host,
 * split out of `DiaryCaptureBar.tsx` so `expo-audio` and `expo-keep-awake` are
 * never evaluated on initial Journal cold boot.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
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
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from 'expo-audio';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import {
  downsampleWaveformPeaks,
  normalizeMeteringDb,
} from '@resonance/core/editor-helpers';
import { hapticMedium, hapticSelection } from '@resonance/ui/haptics';
import { showToast } from '@resonance/ui/toastStore';
import { useKeepScreenAwake } from '@resonance/ui/keepAwake';
import {
  enqueueVoiceRecorderOp,
  useVoiceRecordingStore,
} from '../diary/voiceRecordingStore';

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

export function VoiceRecorderStrip({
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

function createStyles(colors: ThemeColors, isDark: boolean) {
  const pillSurface = isDark
    ? 'rgba(33, 30, 26, 0.96)'
    : 'rgba(249, 246, 239, 0.94)';
  return StyleSheet.create({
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
    pressed: {
      opacity: 0.55,
    },
  });
}
