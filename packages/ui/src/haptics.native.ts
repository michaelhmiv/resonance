/**
 * Native tactile haptics wrapper over `expo-haptics`.
 * Degrades silently on emulators or devices without haptic motors.
 */

import * as Haptics from 'expo-haptics';

export function hapticSelection(): void {
  try {
    void Haptics.selectionAsync();
  } catch {
    // ignore unsupported device errors
  }
}

export function hapticLight(): void {
  try {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  } catch {
    // ignore
  }
}

export function hapticMedium(): void {
  try {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
  } catch {
    // ignore
  }
}

export function hapticSuccess(): void {
  try {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  } catch {
    // ignore
  }
}

export function hapticWarning(): void {
  try {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
  } catch {
    // ignore
  }
}
