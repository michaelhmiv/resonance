/**
 * JournalTextBlock — uncontrolled native multiline TextInput for a single
 * journal text segment.
 *
 * Architecture:
 *   - Uses `defaultValue` instead of a controlled `value` prop so typing and
 *     pressing Enter stay 100% inside the native Android EditText / iOS UITextView
 *     with ZERO JS round-trip, ZERO list re-render, and ZERO Enter flicker.
 *   - Live formatting, smart list continuation (#11), smart typography (#34),
 *     in-editor 40-step undo/redo (#13), and `#tag`/`@person` autocomplete
 *     (#42/#43) all mutate the native input imperatively via `setNativeProps`
 *     without bumping `externalSyncRev` or losing keyboard focus.
 *   - Only remounts the native input if an *external* store mutation (e.g.,
 *     Backspace merge, Undo move, Backup restore, checkbox toggle) changes
 *     `segment.text` to a value that differs from the local buffer.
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
  findNodeHandle,
  type LayoutChangeEvent,
  type NativeSyntheticEvent,
  type TextInputContentSizeChangeEventData,
  type TextInputKeyPressEventData,
  type TextInputSelectionChangeEventData,
} from 'react-native';
import {
  applySmartTypography,
  computeLocalCaretY,
  computeSmartListEnter,
  getActiveAutocompleteToken,
  snapToCodePointBoundary,
  type AutocompleteToken,
} from '@resonance/core/editor-helpers';
import type { JournalSegment } from '@resonance/core/types';
import { layout, serifText, type ThemeColors } from '@resonance/theme';
import {
  isNativeEditorMetricsAvailable,
  measureCaretInView,
} from '../utils/editorMetricsBridge';

const SYNC_DEBOUNCE_MS = 220;
const UNDO_STACK_MAX = 40;
const UNDO_COALESCE_MS = 700;

interface UndoSnapshot {
  text: string;
  cursor: number;
}

export interface JournalTextBlockHandle {
  focus: (cursorPos?: boolean | number) => void;
  blur: () => void;
  flushDraft: () => void;
  getCaretY: () => number;
  insertAtCursor: (snippet: string) => void;
  toggleLinePrefix: (prefix: string) => void;
  replaceRange: (start: number, end: number, replacement: string) => void;
  splitAtCursor: () => { before: string; after: string } | null;
  undo: () => void;
  redo: () => void;
  getUndoState: () => { canUndo: boolean; canRedo: boolean };
}

export interface JournalTextBlockProps {
  segment: JournalSegment;
  fontSize: number;
  lineHeight: number;
  colors: ThemeColors;
  showPlaceholder: boolean;
  shouldAutoFocus: boolean;
  initialCursorPos?: number | null;
  focusSessionId?: number;
  smartTypography?: boolean;
  onAutoFocusConsumed: (segmentId: string) => void;
  registerHandle: (segmentId: string, handle: JournalTextBlockHandle | null) => void;
  onSyncText: (segmentId: string, text: string) => void;
  onFocusSegment: (segmentId: string, sessionId?: number) => void;
  onBlurSegment: (segmentId: string, sessionId?: number) => void;
  onBackspaceAtStart: (segmentId: string) => void;
  onCaretPositionY: (segmentId: string, caretY: number, sessionId?: number) => void;
  onAutocompleteChange?: (segmentId: string, token: AutocompleteToken | null) => void;
  onUndoStateChange?: (segmentId: string, state: { canUndo: boolean; canRedo: boolean }) => void;
  onFirstLineCommit?: (segmentId: string, text: string) => void;
}

function findSingleInsertedIndex(
  prevText: string,
  nextText: string,
  hintOffset?: number
): number {
  const minLen = Math.min(prevText.length, nextText.length);
  const deltaLen = nextText.length - prevText.length;
  // Fast path: check right around the current selection hint first so ordinary
  // typing on long entries runs in O(1) instead of scanning from index 0.
  if (hintOffset !== undefined && Number.isFinite(hintOffset)) {
    const startGuess = Math.max(0, Math.min(minLen, hintOffset - Math.max(0, deltaLen)));
    if (
      prevText.slice(0, startGuess) === nextText.slice(0, startGuess) &&
      (startGuess === minLen || prevText[startGuess] !== nextText[startGuess])
    ) {
      return startGuess;
    }
    if (
      startGuess > 0 &&
      prevText.slice(0, startGuess - 1) === nextText.slice(0, startGuess - 1) &&
      prevText[startGuess - 1] !== nextText[startGuess - 1]
    ) {
      return startGuess - 1;
    }
  }
  let i = 0;
  while (i < minLen && prevText[i] === nextText[i]) {
    i += 1;
  }
  return i;
}

function applyNativeSelectionOnce(input: TextInput | null, offset: number): void {
  if (!input) return;
  const typed = input as TextInput & {
    setSelection?: (start: number, end: number) => void;
  };
  if (typeof typed.setSelection === 'function') {
    typed.setSelection(offset, offset);
  } else {
    input.setNativeProps({ selection: { start: offset, end: offset } });
  }
}

export const JournalTextBlock = memo(function JournalTextBlock({
  segment,
  fontSize,
  lineHeight,
  colors,
  showPlaceholder,
  shouldAutoFocus,
  initialCursorPos = null,
  focusSessionId = 0,
  smartTypography = false,
  onAutoFocusConsumed,
  registerHandle,
  onSyncText,
  onFocusSegment,
  onBlurSegment,
  onBackspaceAtStart,
  onCaretPositionY,
  onAutocompleteChange,
  onUndoStateChange,
  onFirstLineCommit,
}: JournalTextBlockProps): ReactNode {
  const inputRef = useRef<TextInput>(null);
  const localTextRef = useRef<string>(segment.text ?? '');
  const dirtyRef = useRef(false);
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initialPosClamped =
    initialCursorPos != null
      ? snapToCodePointBoundary(segment.text ?? '', initialCursorPos)
      : (segment.text ?? '').length;
  const selectionRef = useRef<{ start: number; end: number }>({
    start: initialPosClamped,
    end: initialPosClamped,
  });
  const pendingInitialSelectionRef = useRef<number | null>(
    initialCursorPos != null ? initialPosClamped : null
  );
  const focusSessionIdRef = useRef(focusSessionId);
  focusSessionIdRef.current = focusSessionId;
  const isFocusedRef = useRef(false);
  const blockWidthRef = useRef(320);
  const [externalSyncRev, setExternalSyncRev] = useState(0);

  const undoStackRef = useRef<UndoSnapshot[]>([]);
  const redoStackRef = useRef<UndoSnapshot[]>([]);
  const lastUndoPushAtRef = useRef(0);
  const smartTypographyRef = useRef(smartTypography);
  smartTypographyRef.current = smartTypography;
  const onAutocompleteChangeRef = useRef(onAutocompleteChange);
  onAutocompleteChangeRef.current = onAutocompleteChange;
  const onUndoStateChangeRef = useRef(onUndoStateChange);
  onUndoStateChangeRef.current = onUndoStateChange;
  const onFirstLineCommitRef = useRef(onFirstLineCommit);
  onFirstLineCommitRef.current = onFirstLineCommit;

  const emitUndoState = useCallback(() => {
    onUndoStateChangeRef.current?.(segment.id, {
      canUndo: undoStackRef.current.length > 0,
      canRedo: redoStackRef.current.length > 0,
    });
  }, [segment.id]);

  const pushUndoSnapshot = useCallback(
    (snapshot: UndoSnapshot, force = false) => {
      const now = Date.now();
      const stack = undoStackRef.current;
      const top = stack[stack.length - 1];
      if (!force && now - lastUndoPushAtRef.current < UNDO_COALESCE_MS && top) {
        return;
      }
      if (top && top.text === snapshot.text) return;
      stack.push(snapshot);
      if (stack.length > UNDO_STACK_MAX) {
        stack.shift();
      }
      redoStackRef.current = [];
      lastUndoPushAtRef.current = now;
      emitUndoState();
    },
    [emitUndoState]
  );

  const lastStoreTextRef = useRef(segment.text ?? '');
  const recentSyncedTextsRef = useRef<string[]>([]);

  const recordSyncedText = useCallback((val: string) => {
    const arr = recentSyncedTextsRef.current;
    arr.push(val);
    if (arr.length > 16) {
      arr.splice(0, arr.length - 16);
    }
  }, []);

  // Sync only when a genuine *external* store mutation (merge, undo, restore)
  // changes `segment.text` away from both what we last saw in the store and
  // any recent value we emitted ourselves (even across overlapping renders).
  useEffect(() => {
    const incoming = segment.text ?? '';
    const prevStore = lastStoreTextRef.current;
    lastStoreTextRef.current = incoming;
    if (incoming === prevStore) return;
    if (recentSyncedTextsRef.current.includes(incoming)) return;
    if (incoming !== localTextRef.current) {
      localTextRef.current = incoming;
      recentSyncedTextsRef.current = [];
      dirtyRef.current = false;
      if (syncTimerRef.current) {
        clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      setExternalSyncRev((r) => r + 1);
    }
  }, [segment.text]);

  const scheduleSync = useCallback(() => {
    dirtyRef.current = true;
    if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    syncTimerRef.current = setTimeout(() => {
      syncTimerRef.current = null;
      if (dirtyRef.current) {
        dirtyRef.current = false;
        recordSyncedText(localTextRef.current);
        onSyncText(segment.id, localTextRef.current);
      }
    }, SYNC_DEBOUNCE_MS);
  }, [segment.id, onSyncText, recordSyncedText]);

  const flushDraft = useCallback(() => {
    if (syncTimerRef.current) {
      clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    if (dirtyRef.current) {
      dirtyRef.current = false;
      recordSyncedText(localTextRef.current);
      onSyncText(segment.id, localTextRef.current);
    }
  }, [segment.id, onSyncText, recordSyncedText]);

  const applyNativeEdit = useCallback(
    (nextText: string, nextCursor: number, recordUndo = true) => {
      if (recordUndo) {
        pushUndoSnapshot(
          { text: localTextRef.current, cursor: selectionRef.current.start },
          true
        );
      }
      const clampedCursor = Math.max(0, Math.min(nextText.length, nextCursor));
      localTextRef.current = nextText;
      selectionRef.current = { start: clampedCursor, end: clampedCursor };
      inputRef.current?.setNativeProps({
        text: nextText,
        selection: { start: clampedCursor, end: clampedCursor },
      });
      scheduleSync();
      if (isFocusedRef.current) {
        onAutocompleteChangeRef.current?.(
          segment.id,
          getActiveAutocompleteToken(nextText, clampedCursor)
        );
      }
    },
    [pushUndoSnapshot, scheduleSync, segment.id]
  );

  const computeCaretY = useCallback((): number => {
    return computeLocalCaretY({
      text: localTextRef.current,
      caretOffset: selectionRef.current.start,
      blockWidth: blockWidthRef.current,
      fontSize,
      lineHeight,
    });
  }, [fontSize, lineHeight]);

  const emitCaretY = useCallback(() => {
    const sid = focusSessionIdRef.current;
    if (isNativeEditorMetricsAvailable() && inputRef.current) {
      const tag = findNodeHandle(inputRef.current);
      if (tag != null && tag > 0) {
        void measureCaretInView(tag, selectionRef.current.start).then((rect) => {
          if (sid !== focusSessionIdRef.current || !isFocusedRef.current) return;
          if (rect && Number.isFinite(rect.bottom)) {
            onCaretPositionY(segment.id, rect.bottom + 2, sid);
          } else {
            onCaretPositionY(segment.id, computeCaretY(), sid);
          }
        });
        return;
      }
    }
    onCaretPositionY(segment.id, computeCaretY(), sid);
  }, [computeCaretY, onCaretPositionY, segment.id]);

  // Register imperative handle with parent ScrollView coordinator
  useEffect(() => {
    const handle: JournalTextBlockHandle = {
      focus: (cursorPos?: boolean | number) => {
        if (typeof cursorPos === 'number' && Number.isFinite(cursorPos)) {
          const clamped = snapToCodePointBoundary(localTextRef.current, cursorPos);
          selectionRef.current = { start: clamped, end: clamped };
          pendingInitialSelectionRef.current = clamped;
        } else if (cursorPos === true) {
          const end = localTextRef.current.length;
          selectionRef.current = { start: end, end };
          pendingInitialSelectionRef.current = end;
        }
        inputRef.current?.focus();
        if (pendingInitialSelectionRef.current != null && localTextRef.current.length > 0) {
          const target = pendingInitialSelectionRef.current;
          requestAnimationFrame(() => {
            if (
              pendingInitialSelectionRef.current === target &&
              !dirtyRef.current &&
              localTextRef.current.length > 0
            ) {
              applyNativeSelectionOnce(inputRef.current, target);
              pendingInitialSelectionRef.current = null;
            }
          });
        } else if (localTextRef.current.length === 0) {
          pendingInitialSelectionRef.current = null;
        }
      },
      blur: () => {
        inputRef.current?.blur();
      },
      flushDraft,
      getCaretY: computeCaretY,
      insertAtCursor: (snippet: string) => {
        const text = localTextRef.current;
        const { start, end } = selectionRef.current;
        const s = Math.max(0, Math.min(text.length, start));
        const e = Math.max(s, Math.min(text.length, end));
        const nextText = `${text.slice(0, s)}${snippet}${text.slice(e)}`;
        applyNativeEdit(nextText, s + snippet.length, true);
      },
      toggleLinePrefix: (prefix: string) => {
        const text = localTextRef.current;
        const cursor = Math.max(0, Math.min(text.length, selectionRef.current.start));
        const lineStart = text.lastIndexOf('\n', cursor - 1) + 1;
        const lineEndIdx = text.indexOf('\n', cursor);
        const lineEnd = lineEndIdx < 0 ? text.length : lineEndIdx;
        const line = text.slice(lineStart, lineEnd);

        let nextLine: string;
        let cursorDelta: number;
        if (line.startsWith(prefix)) {
          nextLine = line.slice(prefix.length);
          cursorDelta = -prefix.length;
        } else {
          nextLine = `${prefix}${line}`;
          cursorDelta = prefix.length;
        }
        const nextText = `${text.slice(0, lineStart)}${nextLine}${text.slice(lineEnd)}`;
        applyNativeEdit(nextText, Math.max(lineStart, cursor + cursorDelta), true);
      },
      replaceRange: (start: number, end: number, replacement: string) => {
        const text = localTextRef.current;
        const s = Math.max(0, Math.min(text.length, start));
        const e = Math.max(s, Math.min(text.length, end));
        const nextText = `${text.slice(0, s)}${replacement}${text.slice(e)}`;
        applyNativeEdit(nextText, s + replacement.length, true);
      },
      splitAtCursor: () => {
        const text = localTextRef.current;
        const trimmed = text.trim();
        if (!trimmed) return null;
        let splitIdx = Math.max(0, Math.min(text.length, selectionRef.current.start));
        if (splitIdx === 0 || splitIdx === text.length) {
          const midNewline = text.indexOf('\n', Math.floor(text.length / 3));
          splitIdx = midNewline > 0 ? midNewline : Math.floor(text.length / 2);
        }
        const before = text.slice(0, splitIdx).trimEnd();
        const after = text.slice(splitIdx).trimStart();
        if (!before || !after) return null;
        return { before, after };
      },
      undo: () => {
        const stack = undoStackRef.current;
        if (stack.length === 0) return;
        const prev = stack.pop()!;
        redoStackRef.current.push({
          text: localTextRef.current,
          cursor: selectionRef.current.start,
        });
        applyNativeEdit(prev.text, prev.cursor, false);
        emitUndoState();
      },
      redo: () => {
        const stack = redoStackRef.current;
        if (stack.length === 0) return;
        const next = stack.pop()!;
        undoStackRef.current.push({
          text: localTextRef.current,
          cursor: selectionRef.current.start,
        });
        applyNativeEdit(next.text, next.cursor, false);
        emitUndoState();
      },
      getUndoState: () => ({
        canUndo: undoStackRef.current.length > 0,
        canRedo: redoStackRef.current.length > 0,
      }),
    };
    registerHandle(segment.id, handle);
    return () => {
      flushDraft();
      registerHandle(segment.id, null);
    };
  }, [segment.id, registerHandle, flushDraft, computeCaretY, applyNativeEdit, emitUndoState]);

  // Keep pendingInitialSelection synced when parent requests a new tap offset
  useEffect(() => {
    if (initialCursorPos != null && shouldAutoFocus) {
      const clamped = snapToCodePointBoundary(localTextRef.current, initialCursorPos);
      selectionRef.current = { start: clamped, end: clamped };
      pendingInitialSelectionRef.current = clamped;
    }
  }, [initialCursorPos, shouldAutoFocus, focusSessionId]);

  // Auto-focus newly created / explicitly requested segment cleanly once mounted
  useEffect(() => {
    if (!shouldAutoFocus) return;
    const raf = requestAnimationFrame(() => {
      const pending = pendingInitialSelectionRef.current;
      inputRef.current?.focus();
      if (pending != null && !dirtyRef.current && localTextRef.current.length > 0) {
        applyNativeSelectionOnce(inputRef.current, pending);
      } else if (localTextRef.current.length === 0) {
        pendingInitialSelectionRef.current = null;
      }
      onAutoFocusConsumed(segment.id);
    });
    return () => cancelAnimationFrame(raf);
  }, [shouldAutoFocus, segment.id, onAutoFocusConsumed]);

  const handleChangeText = useCallback(
    (nextText: string) => {
      const prevText = localTextRef.current;
      // Guard against Android native setNativeProps echoing back onChangeText
      if (nextText === prevText) return;

      const deltaLen = nextText.length - prevText.length;
      if (deltaLen === 1) {
        const insIdx = findSingleInsertedIndex(prevText, nextText, selectionRef.current.start);
        const insertedChar = nextText[insIdx];
        if (insertedChar === '\n') {
          onFirstLineCommitRef.current?.(segment.id, prevText);
          const listRes = computeSmartListEnter(prevText, insIdx);
          if (listRes) {
            pushUndoSnapshot(
              { text: prevText, cursor: Math.min(prevText.length, insIdx) },
              true
            );
            applyNativeEdit(listRes.nextText, listRes.nextCursor, false);
            return;
          }
          pushUndoSnapshot({ text: prevText, cursor: insIdx }, true);
        } else if (smartTypographyRef.current) {
          const typoRes = applySmartTypography(prevText, nextText, insIdx + 1);
          if (typoRes) {
            pushUndoSnapshot({ text: prevText, cursor: insIdx }, true);
            applyNativeEdit(typoRes.nextText, typoRes.nextCursor, false);
            return;
          }
          pushUndoSnapshot({ text: prevText, cursor: insIdx }, false);
        } else {
          pushUndoSnapshot({ text: prevText, cursor: insIdx }, false);
        }
        selectionRef.current = { start: insIdx + 1, end: insIdx + 1 };
      } else {
        // Paste or multi-char delete: always push a clean undo snapshot
        const diffIdx = findSingleInsertedIndex(prevText, nextText, selectionRef.current.start);
        const force = Math.abs(deltaLen) > 1;
        pushUndoSnapshot({ text: prevText, cursor: selectionRef.current.start }, force);
        const estCursor = Math.max(0, Math.min(nextText.length, diffIdx + Math.max(0, deltaLen)));
        selectionRef.current = { start: estCursor, end: estCursor };
      }

      localTextRef.current = nextText;
      if (isFocusedRef.current) {
        onAutocompleteChangeRef.current?.(
          segment.id,
          getActiveAutocompleteToken(nextText, selectionRef.current.start)
        );
      }
      scheduleSync();
    },
    [segment.id, pushUndoSnapshot, applyNativeEdit, scheduleSync]
  );

  const handleSelectionChange = useCallback(
    (e: NativeSyntheticEvent<TextInputSelectionChangeEventData>) => {
      const { start, end } = e.nativeEvent.selection;
      selectionRef.current = { start, end };
      if (isFocusedRef.current) {
        emitCaretY();
        onAutocompleteChangeRef.current?.(
          segment.id,
          getActiveAutocompleteToken(localTextRef.current, start)
        );
      }
    },
    [segment.id, emitCaretY]
  );

  const handleContentSizeChange = useCallback(
    (_e: NativeSyntheticEvent<TextInputContentSizeChangeEventData>) => {
      if (isFocusedRef.current) {
        emitCaretY();
      }
    },
    [emitCaretY]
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
    const sid = focusSessionIdRef.current;
    // Apply tapped cursor offset once right after native EditText acquires focus
    // (Android's EditText.onFocusChanged often resets selection to 0 or end).
    if (
      pendingInitialSelectionRef.current != null &&
      !dirtyRef.current &&
      localTextRef.current.length > 0
    ) {
      const target = snapToCodePointBoundary(
        localTextRef.current,
        pendingInitialSelectionRef.current
      );
      selectionRef.current = { start: target, end: target };
      applyNativeSelectionOnce(inputRef.current, target);
      pendingInitialSelectionRef.current = null;
      requestAnimationFrame(() => {
        if (
          isFocusedRef.current &&
          focusSessionIdRef.current === sid &&
          !dirtyRef.current &&
          localTextRef.current.length > 0
        ) {
          applyNativeSelectionOnce(inputRef.current, target);
        }
      });
    } else if (localTextRef.current.length === 0) {
      pendingInitialSelectionRef.current = null;
    }
    onFocusSegment(segment.id, sid);
    emitUndoState();
    emitCaretY();
  }, [segment.id, onFocusSegment, emitUndoState, emitCaretY]);

  const handleBlur = useCallback(() => {
    isFocusedRef.current = false;
    pendingInitialSelectionRef.current = null;
    const sid = focusSessionIdRef.current;
    onAutocompleteChangeRef.current?.(segment.id, null);
    onFirstLineCommitRef.current?.(segment.id, localTextRef.current);
    flushDraft();
    recentSyncedTextsRef.current = [];
    onBlurSegment(segment.id, sid);
  }, [segment.id, flushDraft, onBlurSegment]);

  const handleRowLayout = useCallback((e: LayoutChangeEvent) => {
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
