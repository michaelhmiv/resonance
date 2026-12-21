/**
 * Lightweight global toast/snackbar store (zero external state dependency so
 * `@resonance/ui` stays lean on both native and web).
 */

import { useSyncExternalStore } from 'react';

export type ToastTone = 'default' | 'success' | 'warning';

export interface ToastOptions {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  durationMs?: number;
  tone?: ToastTone;
}

export interface ToastItem extends ToastOptions {
  id: string;
  durationMs: number;
  tone: ToastTone;
}

let currentToast: ToastItem | null = null;
let dismissTimer: ReturnType<typeof setTimeout> | null = null;
let seq = 0;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((fn) => fn());
}

function clearTimer(): void {
  if (dismissTimer) {
    clearTimeout(dismissTimer);
    dismissTimer = null;
  }
}

export function showToast(options: ToastOptions): string {
  clearTimer();
  seq += 1;
  const id = `toast_${seq}_${Date.now().toString(36)}`;
  const durationMs = options.durationMs ?? (options.actionLabel ? 4200 : 3200);
  currentToast = {
    ...options,
    id,
    durationMs,
    tone: options.tone ?? 'default',
  };
  emit();
  dismissTimer = setTimeout(() => {
    if (currentToast?.id === id) {
      currentToast = null;
      dismissTimer = null;
      emit();
    }
  }, durationMs);
  return id;
}

export function dismissToast(id?: string): void {
  if (!currentToast) return;
  if (id && currentToast.id !== id) return;
  clearTimer();
  currentToast = null;
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): ToastItem | null {
  return currentToast;
}

export function useToastState(): ToastItem | null {
  return useSyncExternalStore(subscribe, getSnapshot, () => null);
}
