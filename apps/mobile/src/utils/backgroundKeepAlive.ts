/**
 * Background Keep-Alive coordinator for Android Foreground Service (`dataSync`).
 *
 * Keeps React Native JS execution, SQLite writes, ONNX Runtime inference, and
 * OpenRouter HTTP embedding batches running uninterrupted when the user leaves
 * Resonance or locks their screen.
 *
 * Reference-counted across all background jobs:
 *   - `personal_import`  (Stage 1 book loading)
 *   - `personal_embed`   (Stage 2 Personal Library embedding)
 *   - `library_reembed`  (Full-Library re-embedding into Gemini Embedding 2 / cloud model)
 *   - `engine_download`  (Offline Engine pack download)
 *   - `catalog_download` (Church Library catalog download)
 *
 * Safe no-op on iOS, Web, or builds without the native bridge.
 */

import { AppState, NativeModules, PermissionsAndroid, Platform } from 'react-native';

export type BackgroundTaskId =
  | 'personal_import'
  | 'personal_embed'
  | 'library_reembed'
  | 'engine_download'
  | 'catalog_download'
  | 'cloud_backup';

export interface BackgroundTaskNotification {
  title: string;
  text: string;
  /** Current progress count (0..max). Omit or set max <= 0 for indeterminate bar. */
  progress?: number;
  /** Total count for determinate progress bar. */
  max?: number;
}

interface NativeResonanceBackgroundService {
  startOrUpdate(
    title: string,
    text: string,
    progress: number,
    max: number
  ): Promise<boolean>;
  stop(): Promise<boolean>;
  isRunning(): Promise<boolean>;
}

const PRIORITY_ORDER: BackgroundTaskId[] = [
  'personal_import',
  'personal_embed',
  'library_reembed',
  'cloud_backup',
  'engine_download',
  'catalog_download',
];

const UPDATE_THROTTLE_MS = 750;

const activeTasks = new Map<BackgroundTaskId, BackgroundTaskNotification>();
let notificationPermissionPrompted = false;
let lastPushAt = 0;
let lastPushedTitle = '';
let serviceConfirmedRunning = false;

function getNativeService(): NativeResonanceBackgroundService | null {
  if (Platform.OS !== 'android') return null;
  const mod = (
    NativeModules as Record<string, NativeResonanceBackgroundService | undefined>
  ).ResonanceBackgroundService;
  if (!mod || typeof mod.startOrUpdate !== 'function' || typeof mod.stop !== 'function') {
    return null;
  }
  return mod;
}

async function maybeRequestPostNotificationsOnce(): Promise<void> {
  if (notificationPermissionPrompted) return;
  if (Platform.OS !== 'android') return;
  const apiLevel = typeof Platform.Version === 'number' ? Platform.Version : Number(Platform.Version);
  if (!Number.isFinite(apiLevel) || apiLevel < 33) {
    notificationPermissionPrompted = true;
    return;
  }
  if (AppState.currentState !== 'active') {
    // Only prompt when app is in foreground; try again next time in foreground
    return;
  }
  notificationPermissionPrompted = true;
  try {
    const perm = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
    if (!perm) return;
    const already = await PermissionsAndroid.check(perm);
    if (!already) {
      await PermissionsAndroid.request(perm);
    }
  } catch {
    // Foreground service still runs and keeps embedding alive even if prompt fails or is denied.
  }
}

function pickPrimaryNotification(): BackgroundTaskNotification | null {
  for (const id of PRIORITY_ORDER) {
    const info = activeTasks.get(id);
    if (info) return info;
  }
  const first = activeTasks.values().next();
  return first.done ? null : first.value;
}

async function syncNativeState(force = false): Promise<void> {
  const native = getNativeService();
  if (!native) return;

  const primary = pickPrimaryNotification();
  if (!primary) {
    serviceConfirmedRunning = false;
    lastPushedTitle = '';
    lastPushAt = 0;
    try {
      await native.stop();
    } catch {
      // ignore
    }
    return;
  }

  const now = Date.now();
  const titleChanged = primary.title !== lastPushedTitle;
  const isComplete =
    primary.max !== undefined &&
    primary.max > 0 &&
    primary.progress !== undefined &&
    primary.progress >= primary.max;

  if (!force && serviceConfirmedRunning && !titleChanged && !isComplete && now - lastPushAt < UPDATE_THROTTLE_MS) {
    return;
  }

  lastPushAt = now;
  lastPushedTitle = primary.title;

  try {
    const ok = await native.startOrUpdate(
      primary.title,
      primary.text,
      Math.max(0, Math.round(primary.progress ?? 0)),
      Math.max(0, Math.round(primary.max ?? 0))
    );
    serviceConfirmedRunning = ok;
  } catch {
    // Never break JS work if native FGS call fails
  }
}

/** True when running on Android with the native dataSync foreground service linked. */
export function isBackgroundKeepAliveSupported(): boolean {
  return getNativeService() !== null;
}

/** True when the native foreground service is currently keeping background work alive. */
export function isBackgroundKeepAliveActive(): boolean {
  return serviceConfirmedRunning && activeTasks.size > 0;
}

/**
 * Acquire the Android Foreground Service + WakeLock for a long-running task.
 * Call `releaseBackgroundTask(taskId)` in a `finally` block when done.
 */
export async function acquireBackgroundTask(
  taskId: BackgroundTaskId,
  notification: BackgroundTaskNotification
): Promise<void> {
  activeTasks.set(taskId, notification);
  // Fire notification permission request non-blockingly the first time we start a task in foreground
  void maybeRequestPostNotificationsOnce();
  await syncNativeState(true);
}

/**
 * Update the live progress notification for an already-acquired task (throttled).
 */
export function updateBackgroundTask(
  taskId: BackgroundTaskId,
  notification: BackgroundTaskNotification
): void {
  if (!activeTasks.has(taskId)) return;
  activeTasks.set(taskId, notification);
  void syncNativeState(false);
}

/**
 * Release a task; stops the Foreground Service & WakeLock once all tasks complete.
 */
export async function releaseBackgroundTask(taskId: BackgroundTaskId): Promise<void> {
  if (!activeTasks.delete(taskId)) return;
  await syncNativeState(true);
}
