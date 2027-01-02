/**
 * DiaryMediaPlayers — active `expo-audio` and `expo-video` playback components,
 * split out of `DiaryMediaCard.tsx` so native audio/video modules are only
 * evaluated when the user taps Play.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Pressable,
  Text,
  View,
  type GestureResponderEvent,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import {
  setAudioModeAsync,
  useAudioPlayer,
  useAudioPlayerStatus,
} from 'expo-audio';
import { VideoView, useVideoPlayer } from 'expo-video';
import { FONT_SCALE_CAPS, useTheme } from '@resonance/theme';
import { hapticSelection } from '@resonance/ui/haptics';

const PLAYBACK_SPEEDS = [1, 1.5, 2] as const;

export function ActiveVoicePlayer({
  mediaId: _mediaId,
  uri,
  durationMs,
  bars,
  styles,
  formatDurationSec,
  onDeactivate: _onDeactivate,
}: {
  mediaId: string;
  uri: string;
  durationMs: number | null;
  bars: number[];
  styles: Record<string, any>;
  formatDurationSec: (ms: number | null) => string;
  onDeactivate: () => void;
}): ReactNode {
  const { colors } = useTheme();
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
        // Lock-screen activation is best-effort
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

export function InlineVideoPlayer({
  uri,
  durationMs,
  styles,
  formatDurationSec,
}: {
  uri: string;
  durationMs?: number | null;
  styles: Record<string, any>;
  formatDurationSec: (ms: number | null) => string;
}): ReactNode {
  const { colors } = useTheme();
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
