/**
 * Lightweight Zustand slice for Journal keyboard toolbar autocomplete and
 * undo/redo state so `JournalScreen` does not eagerly evaluate
 * `JournalKeyboardBar.tsx` before the soft keyboard opens.
 */

import { create } from 'zustand';
import type { AutocompleteToken } from '@resonance/core/editor-helpers';

export interface JournalEditorChromeState {
  autocompleteToken: AutocompleteToken | null;
  canUndo: boolean;
  canRedo: boolean;
  setAutocompleteToken: (token: AutocompleteToken | null) => void;
  setUndoState: (st: { canUndo: boolean; canRedo: boolean }) => void;
  reset: () => void;
}

export const useJournalEditorChromeStore = create<JournalEditorChromeState>((set) => ({
  autocompleteToken: null,
  canUndo: false,
  canRedo: false,

  setAutocompleteToken: (token) =>
    set((s) => {
      const prev = s.autocompleteToken;
      if (prev === token) return s;
      if (
        prev &&
        token &&
        prev.trigger === token.trigger &&
        prev.query === token.query &&
        prev.start === token.start &&
        prev.end === token.end
      ) {
        return s;
      }
      return { autocompleteToken: token };
    }),

  setUndoState: (st) =>
    set((s) =>
      s.canUndo === st.canUndo && s.canRedo === st.canRedo
        ? s
        : { canUndo: st.canUndo, canRedo: st.canRedo }
    ),

  reset: () =>
    set((s) =>
      s.autocompleteToken === null && !s.canUndo && !s.canRedo
        ? s
        : { autocompleteToken: null, canUndo: false, canRedo: false }
    ),
}));
