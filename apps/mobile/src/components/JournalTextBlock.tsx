/**
 * JournalTextBlock — uncontrolled native multiline TextInput for a single
 * journal text segment.
 *
 * Architecture:
 *   - Uses `defaultValue` instead of a controlled `value` prop so typing and
 *     pressing Enter stay 100% inside the native Android EditText / iOS UITextView
 *     with ZERO JS round-trip, ZERO list re-render, and ZERO Enter flicker.
 *   - Buffers keystrokes in a ref and syncs to `journalStore` on a 220ms
 *     debounce (and synchronously on blur, unmount, or imperative `flushDraft()`).
 *   - Only remounts the native input if an *external* store mutation (e.g.,
 *     Backspace merge, Undo move, Backup restore) changes `segment.text` to a
 *     value that differs from the local buffer.
 *   - Computes approximate caret Y on focus, selection change, and content-size
 *     growth so the parent ScrollView always keeps the active line above the
 *     keyboard and floating capture bar.
 */

import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  StyleSheet,
  TextInput,
  View,
  type LayoutChangeEvent,
  type NativeSyntheticEvent,
  type TextInputContentSizeChangeEventData,
  type TextInputKeyPressEventData,
  type TextInputSelectionChangeEventData,
} from 'react-native';
import { layout, serifText, type ThemeColors } from '@resonance/theme';
import type { JournalSegment } from '@resonance/core';

const SYNC_DEBOUNCE_MS = 220;

export interface JournalTextBlockHandle {
  focus: (cursorAtEnd?: boolean) => void;
  blur: () => void;
  flushDraft: () => void;
  getCaretY: () => number;
}

export interface JournalTextBlockProps {
  segment: JournalSegment;
  fontSize: number;
  lineHeight: number;
  colors: ThemeColors;
  showPlaceholder: boolean;
  shouldAutoFocus: boolean;
  onAutoFocusConsumed: (segmentId: string) => void;
  registerHandle: (segmentId: string, handle: JournalTextBlockHandle | null) => void;
  onSyncText: (segmentId: string, text: string) => void;
  onFocusSegment: (segmentId: string) => void;
  onBlurSegment: (segmentId: string) => void;
  onBackspaceAtStart: (segmentId: string) => void;
  onCaretPositionY: (segmentId: string, caretY: number) => void;
}

export const JournalTextBlock = memo(function JournalTextBlock({
  segment,
  fontSize,
  lineHeight,
  colors,
  showPlaceholder,
  shouldAutoFocus,
  onAutoFocusConsumed,
  registerHandle,
  onSyncText,
  onFocusSegment,
  onBlurSegment,
  onBackspaceAtStart,
  onCaretPositionY,
}: JournalTextBlockProps): ReactNode {
  const inputRef = useRef<TextInput>(null);
  const localTextRef = useRef<string>(segment.text ?? '');
  const dirtyRef = useRef(false);
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selectionRef = useRef<{ start: number; end: number }>({
    start: (segment.text ?? '').length,
    end: (segment.text ?? '').length,
  });
  const isFocusedRef = useRef(false);
  const blockYRef = useRef(0);
  const blockWidthRef = useRef(320);
  const [externalSyncRev, setExternalSyncRev] = useState(0);

  // Sync only when an *external* store mutation (merge, undo, restore) changes
  // `segment.text` away from what the native TextInput already holds.
  useEffect(() => {
    const incoming = segment.text ?? '';
    if (incoming !== localTextRef.current) {
      localTextRef.current = incoming;
      dirtyRef.current = false;
      if (syncTimerRef.current) {
        clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      setExternalSyncRev((r) => r + 1);
    }
  }, [segment.text]);

  const flushDraft = useCallback(() => {
    if (syncTimerRef.current) {
      clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    if (dirtyRef.current) {
      dirtyRef.current = false;
      onSyncText(segment.id, localTextRef.current);
    }
  }, [segment.id, onSyncText]);

  const computeCaretY = useCallback((): number => {
    const text = localTextRef.current;
    const caretOffset = Math.min(selectionRef.current.start, text.length);
    const beforeCaret = text.slice(0, caretOffset);
    const explicitLines = beforeCaret.split('\n');
    const usableWidth = Math.max(160, blockWidthRef.current);
    const approxCharsPerLine = Math.max(16, Math.floor(usableWidth / (fontSize * 0.48)));

    let visualLine = 0;
    for (let i = 0; i < explicitLines.length; i++) {
      const len = explicitLines[i].length;
      if (i < explicitLines.length - 1) {
        visualLine += Math.max(1, Math.ceil(Math.max(1, len) / approxCharsPerLine));
      } else {
        visualLine += Math.floor(len / approxCharsPerLine);
      }
    }
    return blockYRef.current + 8 + (visualLine + 1) * lineHeight;
  }, [fontSize, lineHeight]);

  // Register imperative handle with parent ScrollView coordinator
  useEffect(() => {
    const handle: JournalTextBlockHandle = {
      focus: () => {
        inputRef.current?.focus();
      },
      blur: () => {
        inputRef.current?.blur();
      },
      flushDraft,
      getCaretY: computeCaretY,
    };
    registerHandle(segment.id, handle);
    return () => {
      flushDraft();
      registerHandle(segment.id, null);
    };
  }, [segment.id, registerHandle, flushDraft, computeCaretY]);

  // Auto-focus newly created / explicitly requested segment cleanly once mounted
  useEffect(() => {
    if (!shouldAutoFocus) return;
    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus();
      onAutoFocusConsumed(segment.id);
    });
    return () => cancelAnimationFrame(raf);
  }, [shouldAutoFocus, segment.id, onAutoFocusConsumed]);

  const handleChangeText = useCallback(
    (nextText: string) => {
      localTextRef.current = nextText;
      dirtyRef.current = true;
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
      syncTimerRef.current = setTimeout(() => {
        syncTimerRef.current = null;
        if (dirtyRef.current) {
          dirtyRef.current = false;
          onSyncText(segment.id, localTextRef.current);
        }
      }, SYNC_DEBOUNCE_MS);
    },
    [segment.id, onSyncText]
  );

  const handleSelectionChange = useCallback(
    (e: NativeSyntheticEvent<TextInputSelectionChangeEventData>) => {
      const { start, end } = e.nativeEvent.selection;
      selectionRef.current = { start, end };
      if (isFocusedRef.current) {
        onCaretPositionY(segment.id, computeCaretY());
      }
    },
    [segment.id, computeCaretY, onCaretPositionY]
  );

  const handleContentSizeChange = useCallback(
    (_e: NativeSyntheticEvent<TextInputContentSizeChangeEventData>) => {
      if (isFocusedRef.current) {
        onCaretPositionY(segment.id, computeCaretY());
      }
    },
    [segment.id, computeCaretY, onCaretPositionY]
  );

  const handleKeyPress = useCallback(
    (e: NativeSyntheticEvent<TextInputKeyPressEventData>) => {
      if (
        e.nativeEvent.key === 'Backspace' &&
        selectionRef.current.start === 0 &&
        selectionRef.current.end === 0
      ) {
        flushDraft();
        onBackspaceAtStart(segment.id);
      }
    },
    [segment.id, flushDraft, onBackspaceAtStart]
  );

  const handleFocus = useCallback(() => {
    isFocusedRef.current = true;
    onFocusSegment(segment.id);
    onCaretPositionY(segment.id, computeCaretY());
  }, [segment.id, onFocusSegment, onCaretPositionY, computeCaretY]);

  const handleBlur = useCallback(() => {
    isFocusedRef.current = false;
    flushDraft();
    onBlurSegment(segment.id);
  }, [segment.id, flushDraft, onBlurSegment]);

  const handleRowLayout = useCallback((e: LayoutChangeEvent) => {
    blockYRef.current = e.nativeEvent.layout.y;
    const w = e.nativeEvent.layout.width - layout.screenPaddingX * 2;
    if (w > 0) blockWidthRef.current = w;
  }, []);

  return (
    <View style={styles.rowWrap} onLayout={handleRowLayout}>
      <TextInput
        key={`${segment.id}:${externalSyncRev}`}
        ref={inputRef}
        defaultValue={localTextRef.current}
        onChangeText={handleChangeText}
        onSelectionChange={handleSelectionChange}
        onContentSizeChange={handleContentSizeChange}
        onKeyPress={handleKeyPress}
        onFocus={handleFocus}
        onBlur={handleBlur}
        multiline
        scrollEnabled={false}
        textAlignVertical="top"
        underlineColorAndroid="transparent"
        autoCapitalize="sentences"
        autoCorrect
        placeholder={showPlaceholder ? '…' : ''}
        placeholderTextColor={colors.placeholder}
        selectionColor={colors.accent}
        cursorColor={colors.accent}
        style={[
          styles.input,
          {
            color: colors.textPrimary,
            fontSize,
            lineHeight,
          },
        ]}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  rowWrap: {
    paddingHorizontal: layout.screenPaddingX,
    paddingVertical: 2,
  },
  input: {
    ...serifText,
    paddingVertical: 8,
    paddingHorizontal: 0,
    minHeight: 48,
    includeFontPadding: false,
  },
});
