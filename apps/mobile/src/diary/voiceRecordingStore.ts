import { create } from 'zustand';

/**
 * Persistent ownership of the active voice recording session.
 *
 * Previously `VoiceRecorderStrip` lived inside `DiaryCaptureBar`'s branch of
 * `JournalScreen`'s bottom-chrome ternary, so opening the keyboard, toggling
 * Zen mode, entering selection mode, or passing an inline `onCancel` callback
 * could unmount or restart the recorder mid-clip.
 *
 * This store holds session state above the toolbar chrome and serializes
 * async recorder operations (start / pause / resume / finish / cancel) so a
 * single continuous clip survives day crossings, re-renders, and toolbar swaps.
 */

export type VoiceRecordingPhase =
  | 'idle'
  | 'starting'
  | 'recording'
  | 'paused'
  | 'saving';

export interface VoiceRecordingTarget {
  journalId: string;
  pageId: string | null;
  parentDate: string;
}

interface VoiceRecordingStoreState {
  sessionId: number;
  phase: VoiceRecordingPhase;
  target: VoiceRecordingTarget | null;
  autoStartNonce: number;
  errorMessage: string | null;
  /** Begin a new recording session if none is active. Returns the sessionId or null. */
  requestStart: (target?: VoiceRecordingTarget | null) => number | null;
  /** Transition phase strictly for the matching sessionId. */
  setPhaseForSession: (sessionId: number, phase: VoiceRecordingPhase) => void;
  /** Store an error message for the matching sessionId. */
  setErrorForSession: (sessionId: number, message: string | null) => void;
  /** End the matching session and return to idle. */
  endSession: (sessionId: number) => void;
  /** Bump the auto-start shortcut nonce so VoiceRecorderHost starts safely even if keyboard is open. */
  triggerAutoStart: (target?: VoiceRecordingTarget | null) => void;
}

let nextSessionId = 1;
let opChain: Promise<void> = Promise.resolve();

/**
 * Serialize async native audio operations (`prepareToRecordAsync`, `record`,
 * `pause`, `stop`, `setAudioModeAsync`) so concurrent taps or unmount cleanup
 * cannot race or double-stop the native recorder.
 */
export function enqueueVoiceRecorderOp<T>(fn: () => Promise<T>): Promise<T> {
  const result = opChain.then(fn, fn);
  opChain = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

/** Test helper: wait for all queued recorder operations to settle. */
export function waitForVoiceRecorderQueue(): Promise<void> {
  return opChain;
}

export const useVoiceRecordingStore = create<VoiceRecordingStoreState>((set, get) => ({
  sessionId: 0,
  phase: 'idle',
  target: null,
  autoStartNonce: 0,
  errorMessage: null,

  requestStart: (target = null) => {
    const { phase } = get();
    if (phase !== 'idle') return null;
    const id = nextSessionId++;
    set({
      sessionId: id,
      phase: 'starting',
      target,
      errorMessage: null,
    });
    return id;
  },

  setPhaseForSession: (sessionId, phase) => {
    if (get().sessionId !== sessionId) return;
    set({ phase });
  },

  setErrorForSession: (sessionId, errorMessage) => {
    if (get().sessionId !== sessionId) return;
    set({ errorMessage });
  },

  endSession: (sessionId) => {
    if (get().sessionId !== sessionId) return;
    set({
      phase: 'idle',
      target: null,
      errorMessage: null,
    });
  },

  triggerAutoStart: (target = null) => {
    set((s) => ({
      autoStartNonce: s.autoStartNonce + 1,
      target: s.phase === 'idle' ? target : s.target,
    }));
  },
}));
