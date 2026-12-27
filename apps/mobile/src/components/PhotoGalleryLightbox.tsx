/**
 * PhotoGalleryLightbox — full-screen calm-dark gallery for viewing day photos
 * with pinch-to-zoom (1x–3.5x), double-tap zoom (1x ↔ 2.5x), pan while zoomed,
 * horizontal swipe paging across the day's photos, OCR copy, and share.
 *
 * Uses react-native-gesture-handler `.runOnJS(true)` + RN `Animated` (no Reanimated).
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Animated,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { DiaryMediaItem } from '@resonance/core';
import { FONT_SCALE_CAPS, fontFamilies, spacing, useReducedMotion } from '@resonance/theme';
import { hapticLight, shareTextNative, showToast } from '@resonance/ui';

export interface PhotoGalleryLightboxProps {
  visible: boolean;
  photos: DiaryMediaItem[];
  initialIndex: number;
  onClose: () => void;
  onCopyOcr?: (text: string) => void;
}

const MIN_SCALE = 1;
const MAX_SCALE = 3.5;
const DOUBLE_TAP_SCALE = 2.5;

function formatTimeShort(ts: number): string {
  return new Date(ts).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });
}

function ZoomablePhotoSlide({
  item,
  width,
  height,
  isActive,
  reducedMotion,
  onZoomChange,
}: {
  item: DiaryMediaItem;
  width: number;
  height: number;
  isActive: boolean;
  reducedMotion: boolean;
  onZoomChange: (zoomed: boolean) => void;
}): ReactNode {
  const scaleAnim = useRef(new Animated.Value(1)).current;
  const txAnim = useRef(new Animated.Value(0)).current;
  const tyAnim = useRef(new Animated.Value(0)).current;

  const scaleRef = useRef(1);
  const startScaleRef = useRef(1);
  const txRef = useRef(0);
  const tyRef = useRef(0);
  const startTxRef = useRef(0);
  const startTyRef = useRef(0);
  const [isZoomed, setIsZoomed] = useState(false);
  const isZoomedRef = useRef(false);

  const updateZoomedState = useCallback((zoomed: boolean) => {
    if (isZoomedRef.current === zoomed) return;
    isZoomedRef.current = zoomed;
    setIsZoomed(zoomed);
    onZoomChangeRef.current(zoomed);
  }, []);

  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;

  const clampTranslate = useCallback(
    (x: number, y: number, scale: number) => {
      const maxX = Math.max(0, ((width * scale) - width) / 2);
      const maxY = Math.max(0, ((height * scale) - height) / 2);
      return {
        x: Math.max(-maxX, Math.min(maxX, x)),
        y: Math.max(-maxY, Math.min(maxY, y)),
      };
    },
    [width, height]
  );

  const animateTo = useCallback(
    (nextScale: number, nextX: number, nextY: number) => {
      scaleRef.current = nextScale;
      txRef.current = nextX;
      tyRef.current = nextY;
      updateZoomedState(nextScale > 1.04);
      if (reducedMotionRef.current) {
        scaleAnim.setValue(nextScale);
        txAnim.setValue(nextX);
        tyAnim.setValue(nextY);
        return;
      }
      Animated.parallel([
        Animated.spring(scaleAnim, {
          toValue: nextScale,
          useNativeDriver: true,
          bounciness: 0,
          speed: 22,
        }),
        Animated.spring(txAnim, {
          toValue: nextX,
          useNativeDriver: true,
          bounciness: 0,
          speed: 22,
        }),
        Animated.spring(tyAnim, {
          toValue: nextY,
          useNativeDriver: true,
          bounciness: 0,
          speed: 22,
        }),
      ]).start();
    },
    [scaleAnim, txAnim, tyAnim, updateZoomedState]
  );

  useEffect(() => {
    if (!isActive && scaleRef.current > 1.01) {
      scaleRef.current = 1;
      txRef.current = 0;
      tyRef.current = 0;
      scaleAnim.setValue(1);
      txAnim.setValue(0);
      tyAnim.setValue(0);
      updateZoomedState(false);
    }
  }, [isActive, scaleAnim, txAnim, tyAnim, updateZoomedState]);

  const gesture = useMemo(() => {
    const doubleTap = Gesture.Tap()
      .numberOfTaps(2)
      .onEnd(() => {
        if (scaleRef.current > 1.05) {
          animateTo(1, 0, 0);
        } else {
          animateTo(DOUBLE_TAP_SCALE, 0, 0);
        }
      })
      .runOnJS(true);

    const pinch = Gesture.Pinch()
      .onStart(() => {
        startScaleRef.current = scaleRef.current;
      })
      .onUpdate((e) => {
        const next = Math.max(MIN_SCALE, Math.min(MAX_SCALE, startScaleRef.current * e.scale));
        scaleRef.current = next;
        scaleAnim.setValue(next);
        updateZoomedState(next > 1.04);
      })
      .onEnd(() => {
        if (scaleRef.current <= 1.05) {
          animateTo(1, 0, 0);
        } else {
          const clamped = clampTranslate(txRef.current, tyRef.current, scaleRef.current);
          animateTo(scaleRef.current, clamped.x, clamped.y);
        }
      })
      .runOnJS(true);

    const pan = Gesture.Pan()
      .enabled(isZoomed)
      .maxPointers(2)
      .onStart(() => {
        startTxRef.current = txRef.current;
        startTyRef.current = tyRef.current;
      })
      .onUpdate((e) => {
        if (!isZoomedRef.current || scaleRef.current <= 1.04) return;
        const clamped = clampTranslate(
          startTxRef.current + e.translationX,
          startTyRef.current + e.translationY,
          scaleRef.current
        );
        txRef.current = clamped.x;
        tyRef.current = clamped.y;
        txAnim.setValue(clamped.x);
        tyAnim.setValue(clamped.y);
      })
      .runOnJS(true);

    return Gesture.Exclusive(doubleTap, Gesture.Simultaneous(pinch, pan));
  }, [animateTo, clampTranslate, isZoomed, scaleAnim, txAnim, tyAnim, updateZoomedState]);

  return (
    <GestureDetector gesture={gesture}>
      <View style={[styles.slide, { width, height }]}>
        <Animated.View
          style={[
            styles.imageWrap,
            {
              width,
              height,
              transform: [
                { translateX: txAnim },
                { translateY: tyAnim },
                { scale: scaleAnim },
              ],
            },
          ]}
        >
          <Image
            source={{ uri: item.localUri }}
            style={{ width, height }}
            resizeMode="contain"
          />
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

export function PhotoGalleryLightbox(props: PhotoGalleryLightboxProps): ReactNode {
  if (!props.visible || props.photos.length === 0) return null;
  return <PhotoGalleryLightboxInner {...props} />;
}

function PhotoGalleryLightboxInner({
  visible,
  photos,
  initialIndex,
  onClose,
  onCopyOcr,
}: PhotoGalleryLightboxProps): ReactNode {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const scrollRef = useRef<ScrollView>(null);

  const safeInitial = Math.max(0, Math.min(Math.max(0, photos.length - 1), initialIndex));
  const [activeIndex, setActiveIndex] = useState(safeInitial);
  const [isZoomed, setIsZoomed] = useState(false);

  useEffect(() => {
    if (!visible) return;
    const nextIdx = Math.max(0, Math.min(Math.max(0, photos.length - 1), initialIndex));
    setActiveIndex(nextIdx);
    setIsZoomed(false);
    const id = requestAnimationFrame(() => {
      scrollRef.current?.scrollTo({ x: nextIdx * width, animated: false });
    });
    return () => cancelAnimationFrame(id);
  }, [visible, initialIndex, photos.length, width]);

  const activePhoto = photos[activeIndex] ?? photos[0] ?? null;

  const handleMomentumScrollEnd = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (width <= 0) return;
      const idx = Math.round(e.nativeEvent.contentOffset.x / width);
      const clamped = Math.max(0, Math.min(Math.max(0, photos.length - 1), idx));
      setActiveIndex(clamped);
      setIsZoomed(false);
    },
    [width, photos.length]
  );

  const handleShare = useCallback(async () => {
    if (!activePhoto) return;
    hapticLight();
    const parts = [
      activePhoto.caption?.trim(),
      activePhoto.aiSummary?.trim(),
      activePhoto.ocrText?.trim(),
    ].filter(Boolean);
    const body =
      parts.length > 0
        ? parts.join('\n\n')
        : `Journal photo · ${formatTimeShort(activePhoto.capturedAt)}`;
    const ok = await shareTextNative(body, 'Journal photo');
    if (!ok) {
      showToast({ message: 'Could not open share sheet.', tone: 'warning' });
    }
  }, [activePhoto]);

  const handleCopyOcr = useCallback(() => {
    const ocr = activePhoto?.ocrText?.trim();
    if (!ocr || !onCopyOcr) return;
    hapticLight();
    onCopyOcr(ocr);
  }, [activePhoto, onCopyOcr]);

  if (!visible || photos.length === 0) return null;

  const slideHeight = Math.max(240, height - insets.top - insets.bottom - 140);

  return (
    <Modal
      visible={visible}
      transparent
      statusBarTranslucent
      animationType={reducedMotion ? 'none' : 'fade'}
      onRequestClose={onClose}
    >
      <GestureHandlerRootView style={styles.root}>
        <View style={styles.backdrop}>
          {/* Top chrome */}
          <View style={[styles.topBar, { paddingTop: insets.top + 8 }]}>
            <Pressable
              onPress={onClose}
              hitSlop={10}
              style={({ pressed }) => [styles.circleBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Close photo gallery"
            >
              <Feather name="x" size={20} color="#f7f4ee" />
            </Pressable>

            <View style={styles.counterWrap}>
              <Text style={styles.counterText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                {activeIndex + 1} / {photos.length}
              </Text>
              {activePhoto ? (
                <Text style={styles.timeText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                  {formatTimeShort(activePhoto.capturedAt)}
                </Text>
              ) : null}
            </View>

            <View style={styles.topActions}>
              {activePhoto?.ocrText?.trim() && onCopyOcr ? (
                <Pressable
                  onPress={handleCopyOcr}
                  hitSlop={8}
                  style={({ pressed }) => [styles.pillBtn, pressed && styles.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel="Copy extracted OCR text"
                >
                  <Feather name="file-text" size={14} color="#f7f4ee" />
                  <Text style={styles.pillText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                    Copy OCR
                  </Text>
                </Pressable>
              ) : null}
              <Pressable
                onPress={() => void handleShare()}
                hitSlop={8}
                style={({ pressed }) => [styles.circleBtn, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel="Share photo notes"
              >
                <Feather name="share-2" size={18} color="#f7f4ee" />
              </Pressable>
            </View>
          </View>

          {/* Paged zoomable photos */}
          <ScrollView
            ref={scrollRef}
            horizontal
            pagingEnabled
            scrollEnabled={!isZoomed && photos.length > 1}
            showsHorizontalScrollIndicator={false}
            onMomentumScrollEnd={handleMomentumScrollEnd}
            style={styles.pager}
          >
            {photos.map((photo, idx) =>
              Math.abs(idx - activeIndex) <= 1 ? (
                <ZoomablePhotoSlide
                  key={photo.id}
                  item={photo}
                  width={width}
                  height={slideHeight}
                  isActive={idx === activeIndex}
                  reducedMotion={reducedMotion}
                  onZoomChange={(zoomed) => {
                    if (idx === activeIndex) setIsZoomed(zoomed);
                  }}
                />
              ) : (
                <View key={photo.id} style={[styles.slide, { width, height: slideHeight }]} />
              )
            )}
          </ScrollView>

          {/* Bottom caption & hint */}
          <View
            style={[
              styles.bottomBar,
              { paddingBottom: Math.max(insets.bottom, spacing.lg) },
            ]}
          >
            {activePhoto?.caption?.trim() ? (
              <Text
                style={styles.caption}
                numberOfLines={3}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}
              >
                {activePhoto.caption.trim()}
              </Text>
            ) : null}
            <Text style={styles.hint} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
              Pinch or double-tap to zoom
              {photos.length > 1 ? ' · Swipe for more' : ''}
            </Text>
          </View>
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(14, 12, 10, 0.97)',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
    gap: spacing.sm,
    zIndex: 10,
  },
  counterWrap: {
    flex: 1,
    alignItems: 'center',
  },
  counterText: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 13.5,
    color: '#f7f4ee',
    fontVariant: ['tabular-nums'],
  },
  timeText: {
    fontFamily: fontFamilies.sans,
    fontSize: 11.5,
    color: 'rgba(247, 244, 238, 0.68)',
  },
  topActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  circleBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 36,
    paddingHorizontal: 11,
    borderRadius: 18,
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
  },
  pillText: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 12,
    color: '#f7f4ee',
  },
  pager: {
    flex: 1,
  },
  slide: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  imageWrap: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  bottomBar: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    alignItems: 'center',
    gap: 6,
  },
  caption: {
    fontFamily: fontFamilies.serif,
    fontSize: 17,
    lineHeight: 23,
    color: '#f7f4ee',
    textAlign: 'center',
  },
  hint: {
    fontFamily: fontFamilies.sans,
    fontSize: 11.5,
    color: 'rgba(247, 244, 238, 0.56)',
    textAlign: 'center',
  },
  pressed: {
    opacity: 0.6,
  },
});
