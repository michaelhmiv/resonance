/**
 * AppLockGate & PasscodeSetupModal — calm privacy lock overlay and 4-digit PIN
 * setup/verification modal for Resonance.
 *
 * Behavior:
 *  - Locks on cold launch when `appLockEnabled` is true.
 *  - Shows a calm privacy veil when the app moves to background/inactive so the
 *    OS task switcher never leaks journal text.
 *  - Re-locks after the app has been backgrounded for > 5 seconds.
 *  - Auto-triggers biometrics/device credential once when locked, and always
 *    offers a tactile 4-digit keypad whenever an in-app passcode is configured.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AppState,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  radii,
  spacing,
  useReducedMotion,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import { useSettingsStore } from '../settings/settingsStore';
import {
  authenticateWithBiometrics,
  getAppLockCapabilities,
  setPasscode,
  useAppLockStore,
  verifyPasscode,
  type AppLockCapabilities,
} from '../security/appLockService';

const KEYPAD_ROWS = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
] as const;

// ── Shared 4-digit PIN Pad UI ──────────────────────────────────────────────

function PinDots({
  length,
  hasError,
  colors,
}: {
  length: number;
  hasError: boolean;
  colors: ThemeColors;
}): ReactNode {
  return (
    <View style={staticStyles.dotsRow} accessibilityLabel={`${length} of 4 digits entered`}>
      {[0, 1, 2, 3].map((i) => {
        const filled = i < length;
        return (
          <View
            key={i}
            style={[
              staticStyles.dot,
              {
                borderColor: hasError
                  ? colors.danger
                  : filled
                    ? colors.accent
                    : colors.border,
                backgroundColor: filled
                  ? hasError
                    ? colors.danger
                    : colors.accent
                  : 'transparent',
              },
            ]}
          />
        );
      })}
    </View>
  );
}

function NumericKeypad({
  onDigit,
  onBackspace,
  leftSlot,
  disabled,
  colors,
}: {
  onDigit: (d: string) => void;
  onBackspace: () => void;
  leftSlot?: ReactNode;
  disabled?: boolean;
  colors: ThemeColors;
}): ReactNode {
  return (
    <View style={staticStyles.keypad}>
      {KEYPAD_ROWS.map((row, rowIdx) => (
        <View key={rowIdx} style={staticStyles.keypadRow}>
          {row.map((digit) => (
            <Pressable
              key={digit}
              onPress={() => onDigit(digit)}
              disabled={disabled}
              style={({ pressed }) => [
                staticStyles.keyBtn,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                },
                pressed && { backgroundColor: colors.accentSoft, transform: [{ scale: 0.96 }] },
              ]}
              accessibilityRole="button"
              accessibilityLabel={digit}
            >
              <Text
                style={[staticStyles.keyText, { color: colors.textPrimary }]}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
              >
                {digit}
              </Text>
            </Pressable>
          ))}
        </View>
      ))}
      <View style={staticStyles.keypadRow}>
        <View style={staticStyles.keySlot}>{leftSlot ?? null}</View>
        <Pressable
          onPress={() => onDigit('0')}
          disabled={disabled}
          style={({ pressed }) => [
            staticStyles.keyBtn,
            {
              backgroundColor: colors.surface,
              borderColor: colors.border,
            },
            pressed && { backgroundColor: colors.accentSoft, transform: [{ scale: 0.96 }] },
          ]}
          accessibilityRole="button"
          accessibilityLabel="0"
        >
          <Text
            style={[staticStyles.keyText, { color: colors.textPrimary }]}
            maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
          >
            0
          </Text>
        </Pressable>
        <Pressable
          onPress={onBackspace}
          disabled={disabled}
          style={({ pressed }) => [
            staticStyles.keySlotBtn,
            pressed && { opacity: 0.55 },
          ]}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Delete last digit"
        >
          <Feather name="delete" size={22} color={colors.textSecondary} />
        </Pressable>
      </View>
    </View>
  );
}

// ── Full-screen App Lock Gate ──────────────────────────────────────────────

export function AppLockGate(): ReactNode {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();

  const settingsLoaded = useSettingsStore((s) => s.loaded);
  const appLockEnabled = useSettingsStore((s) => s.appLockEnabled);
  const appLockGraceMs = useSettingsStore((s) => s.appLockGraceMs);
  const privacyScreenEnabled = useSettingsStore((s) => s.privacyScreenEnabled);
  const setAppLockEnabled = useSettingsStore((s) => s.setAppLockEnabled);

  const locked = useAppLockStore((s) => s.locked);
  const lockNonce = useAppLockStore((s) => s.lockNonce);
  const lockNow = useAppLockStore((s) => s.lockNow);
  const unlock = useAppLockStore((s) => s.unlock);

  const [capabilities, setCapabilities] = useState<AppLockCapabilities | null>(null);
  const [privacyVeil, setPrivacyVeil] = useState(false);
  const [pin, setPin] = useState('');
  const [errorText, setErrorText] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);

  const coldLaunchCheckedRef = useRef(false);
  const backgroundedAtRef = useRef<number | null>(null);
  const lastPromptedNonceRef = useRef<number>(-1);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshCapabilities = useCallback(async () => {
    const caps = await getAppLockCapabilities();
    if (mountedRef.current) setCapabilities(caps);
    return caps;
  }, []);

  // Lock once on cold launch if App Lock is enabled.
  useEffect(() => {
    if (!settingsLoaded || coldLaunchCheckedRef.current) return;
    coldLaunchCheckedRef.current = true;
    if (appLockEnabled) {
      lockNow();
    }
  }, [settingsLoaded, appLockEnabled, lockNow]);

  // If user disables App Lock, ensure gate clears immediately.
  useEffect(() => {
    if (!appLockEnabled && locked) {
      unlock();
    }
  }, [appLockEnabled, locked, unlock]);

  // Track backgrounding for privacy veil and configurable grace-period re-lock.
  useEffect(() => {
    if (!appLockEnabled && !privacyScreenEnabled) {
      setPrivacyVeil(false);
      backgroundedAtRef.current = null;
      return;
    }

    const sub = AppState.addEventListener('change', (nextState) => {
      const { promptInFlight, locked: currentlyLocked } = useAppLockStore.getState();
      if (nextState === 'background') {
        if (!promptInFlight) {
          backgroundedAtRef.current = Date.now();
          setPrivacyVeil(true);
        }
      } else if (nextState === 'inactive') {
        if (!promptInFlight) {
          setPrivacyVeil(true);
        }
      } else if (nextState === 'active') {
        setPrivacyVeil(false);
        const bgAt = backgroundedAtRef.current;
        backgroundedAtRef.current = null;
        if (!promptInFlight && appLockEnabled && bgAt !== null) {
          if (currentlyLocked || Date.now() - bgAt >= appLockGraceMs) {
            lockNow();
          }
        }
      }
    });
    return () => sub.remove();
  }, [appLockEnabled, appLockGraceMs, privacyScreenEnabled, lockNow]);

  const tryBiometricUnlock = useCallback(async () => {
    setErrorText(null);
    const res = await authenticateWithBiometrics('Unlock Resonance');
    if (res.success) {
      setPin('');
      unlock();
    }
  }, [unlock]);

  // When locked, refresh capabilities and auto-trigger biometrics once per lock cycle.
  useEffect(() => {
    if (!locked) {
      setPin('');
      setErrorText(null);
      return;
    }
    let cancelled = false;
    void refreshCapabilities().then((caps) => {
      if (cancelled) return;
      if (
        (caps.isEnrolled || caps.hasHardware) &&
        lastPromptedNonceRef.current !== lockNonce &&
        AppState.currentState === 'active'
      ) {
        lastPromptedNonceRef.current = lockNonce;
        void tryBiometricUnlock();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [locked, lockNonce, refreshCapabilities, tryBiometricUnlock]);

  const handleDigit = useCallback(
    (d: string) => {
      if (verifying) return;
      setErrorText(null);
      setPin((prev) => {
        if (prev.length >= 4) return prev;
        const next = prev + d;
        if (next.length === 4) {
          setVerifying(true);
          void verifyPasscode(next).then((ok) => {
            setVerifying(false);
            if (ok) {
              setPin('');
              unlock();
            } else {
              setPin('');
              setErrorText('Incorrect passcode. Try again.');
            }
          });
        }
        return next;
      });
    },
    [verifying, unlock]
  );

  const handleBackspace = useCallback(() => {
    setErrorText(null);
    setPin((prev) => prev.slice(0, -1));
  }, []);

  const canUseBiometrics = Boolean(capabilities?.isEnrolled);
  const canUsePin = Boolean(capabilities?.hasPasscode);
  const neitherAvailable =
    capabilities !== null && !capabilities.isEnrolled && !capabilities.hasPasscode;
  const pendingColdLock =
    settingsLoaded && appLockEnabled && !coldLaunchCheckedRef.current;
  const isEffectivelyLocked = locked || pendingColdLock;

  // Background privacy shield (when unlocked, obscuring task-switcher snapshot)
  if (!isEffectivelyLocked && privacyVeil && (appLockEnabled || privacyScreenEnabled)) {
    return (
      <View
        style={[
          staticStyles.overlay,
          {
            backgroundColor: colors.background,
            justifyContent: 'center',
            gap: spacing.md,
            paddingTop: insets.top,
            paddingBottom: insets.bottom,
          },
        ]}
      >
        <View style={[staticStyles.badgeCircle, { backgroundColor: colors.accentSoft, borderColor: colors.border }]}>
          <Feather name="lock" size={24} color={colors.accent} />
        </View>
        <Text style={[staticStyles.brandTitle, { color: colors.textPrimary }]}>Resonance</Text>
      </View>
    );
  }

  if (!isEffectivelyLocked) return null;

  return (
    <View
      style={[
        staticStyles.overlay,
        {
          backgroundColor: colors.background,
          paddingTop: insets.top + spacing.xl,
          paddingBottom: Math.max(insets.bottom, spacing.lg) + spacing.md,
        },
      ]}
      accessibilityViewIsModal
    >
      <View style={staticStyles.headerBlock}>
        <View
          style={[
            staticStyles.badgeCircle,
            { backgroundColor: colors.accentSoft, borderColor: colors.border },
          ]}
        >
          <Feather name="lock" size={24} color={colors.accent} />
        </View>
        <Text style={[staticStyles.brandTitle, { color: colors.textPrimary }]}>
          Resonance
        </Text>
        <Text style={[staticStyles.subtitle, { color: colors.textSecondary }]}>
          {canUsePin
            ? 'Enter your 4-digit passcode'
            : canUseBiometrics
              ? `Unlock with ${capabilities?.biometricLabel ?? 'biometrics'}`
              : 'Your private journal is locked'}
        </Text>
      </View>

      {canUsePin ? (
        <View style={staticStyles.pinSection}>
          <PinDots length={pin.length} hasError={Boolean(errorText)} colors={colors} />
          <Text
            style={[
              staticStyles.errorText,
              { color: errorText ? colors.danger : 'transparent' },
            ]}
          >
            {errorText ?? ' '}
          </Text>
          <NumericKeypad
            onDigit={handleDigit}
            onBackspace={handleBackspace}
            disabled={verifying}
            colors={colors}
            leftSlot={
              canUseBiometrics ? (
                <Pressable
                  onPress={() => void tryBiometricUnlock()}
                  style={({ pressed }) => [
                    staticStyles.keySlotBtn,
                    pressed && { opacity: 0.55 },
                  ]}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={`Unlock with ${capabilities?.biometricLabel ?? 'biometrics'}`}
                >
                  <Feather name="shield" size={22} color={colors.accent} />
                </Pressable>
              ) : null
            }
          />
        </View>
      ) : null}

      {canUseBiometrics ? (
        <Pressable
          onPress={() => void tryBiometricUnlock()}
          style={({ pressed }) => [
            staticStyles.biometricBtn,
            {
              backgroundColor: canUsePin ? colors.surface : colors.accent,
              borderColor: canUsePin ? colors.border : colors.accent,
            },
            pressed && { opacity: 0.8 },
          ]}
          accessibilityRole="button"
          accessibilityLabel={`Unlock with ${capabilities?.biometricLabel ?? 'biometrics'}`}
        >
          <Feather
            name="unlock"
            size={16}
            color={canUsePin ? colors.accent : colors.surface}
          />
          <Text
            style={[
              staticStyles.biometricBtnText,
              { color: canUsePin ? colors.accent : colors.surface },
            ]}
          >
            Unlock with {capabilities?.biometricLabel ?? 'Biometrics'}
          </Text>
        </Pressable>
      ) : null}

      {neitherAvailable ? (
        <View style={staticStyles.fallbackBox}>
          <Text style={[staticStyles.fallbackHint, { color: colors.textSecondary }]}>
            No device biometrics or in-app passcode are currently active on this device.
          </Text>
          <Pressable
            onPress={() => {
              setAppLockEnabled(false);
              unlock();
            }}
            style={({ pressed }) => [
              staticStyles.biometricBtn,
              { backgroundColor: colors.accent, borderColor: colors.accent },
              pressed && { opacity: 0.8 },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Unlock and disable App Lock"
          >
            <Text style={[staticStyles.biometricBtnText, { color: colors.surface }]}>
              Unlock & disable App Lock
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

// ── Reusable 4-Digit Passcode Setup / Verify Modal (used by Settings) ──────

export interface PasscodeSetupModalProps {
  visible: boolean;
  mode: 'create' | 'verify';
  title?: string;
  subtitle?: string;
  onCancel: () => void;
  onSuccess: () => void;
}

export function PasscodeSetupModal(props: PasscodeSetupModalProps): ReactNode {
  if (!props.visible) return null;
  return <PasscodeSetupModalInner {...props} />;
}

function PasscodeSetupModalInner({
  visible,
  mode,
  title,
  subtitle,
  onCancel,
  onSuccess,
}: PasscodeSetupModalProps): ReactNode {
  const { colors } = useTheme();
  const reducedMotion = useReducedMotion();
  const insets = useSafeAreaInsets();

  const [step, setStep] = useState<'enter' | 'confirm'>('enter');
  const [firstPin, setFirstPin] = useState('');
  const [pin, setPin] = useState('');
  const [errorText, setErrorText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (visible) {
      setStep('enter');
      setFirstPin('');
      setPin('');
      setErrorText(null);
      setBusy(false);
    }
  }, [visible, mode]);

  const heading = useMemo(() => {
    if (mode === 'verify') return title ?? 'Enter passcode';
    if (step === 'confirm') return 'Confirm passcode';
    return title ?? 'Set a 4-digit passcode';
  }, [mode, step, title]);

  const description = useMemo(() => {
    if (mode === 'verify') {
      return subtitle ?? 'Confirm your current passcode to continue.';
    }
    if (step === 'confirm') {
      return 'Re-enter the same 4 digits to save your passcode.';
    }
    return (
      subtitle ??
      'Used to unlock Resonance on this device alongside or instead of biometrics.'
    );
  }, [mode, step, subtitle]);

  const handleDigit = useCallback(
    (d: string) => {
      if (busy) return;
      setErrorText(null);
      setPin((prev) => {
        if (prev.length >= 4) return prev;
        const next = prev + d;
        if (next.length < 4) return next;

        if (mode === 'verify') {
          setBusy(true);
          void verifyPasscode(next).then((ok) => {
            setBusy(false);
            if (ok) {
              setPin('');
              onSuccess();
            } else {
              setPin('');
              setErrorText('Incorrect passcode. Try again.');
            }
          });
          return next;
        }

        // mode === 'create'
        if (step === 'enter') {
          setFirstPin(next);
          setStep('confirm');
          return '';
        }

        if (next !== firstPin) {
          setStep('enter');
          setFirstPin('');
          setErrorText('Passcodes did not match. Start again.');
          return '';
        }

        setBusy(true);
        void setPasscode(next)
          .then(() => {
            setBusy(false);
            setPin('');
            onSuccess();
          })
          .catch(() => {
            setBusy(false);
            setPin('');
            setErrorText('Could not save passcode. Please try again.');
          });
        return next;
      });
    },
    [busy, mode, step, firstPin, onSuccess]
  );

  const handleBackspace = useCallback(() => {
    setErrorText(null);
    setPin((prev) => prev.slice(0, -1));
  }, []);

  return (
    <Modal
      visible={visible}
      animationType={reducedMotion ? 'none' : 'slide'}
      statusBarTranslucent
      onRequestClose={onCancel}
    >
      <View
        style={[
          staticStyles.modalRoot,
          {
            backgroundColor: colors.background,
            paddingTop: insets.top + spacing.sm,
            paddingBottom: Math.max(insets.bottom, spacing.lg) + spacing.md,
          },
        ]}
      >
        <View style={staticStyles.modalTopRow}>
          <Pressable
            onPress={onCancel}
            hitSlop={10}
            style={({ pressed }) => [
              staticStyles.modalCancelBtn,
              pressed && { opacity: 0.6 },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Cancel passcode"
          >
            <Feather name="x" size={20} color={colors.textSecondary} />
          </Pressable>
        </View>

        <View style={staticStyles.modalBody}>
          <View style={staticStyles.headerBlock}>
            <View
              style={[
                staticStyles.badgeCircle,
                { backgroundColor: colors.accentSoft, borderColor: colors.border },
              ]}
            >
              <Feather name="lock" size={22} color={colors.accent} />
            </View>
            <Text style={[staticStyles.brandTitle, { color: colors.textPrimary }]}>
              {heading}
            </Text>
            <Text style={[staticStyles.subtitle, { color: colors.textSecondary }]}>
              {description}
            </Text>
          </View>

          <View style={staticStyles.pinSection}>
            <PinDots length={pin.length} hasError={Boolean(errorText)} colors={colors} />
            <Text
              style={[
                staticStyles.errorText,
                { color: errorText ? colors.danger : 'transparent' },
              ]}
            >
              {errorText ?? ' '}
            </Text>
            <NumericKeypad
              onDigit={handleDigit}
              onBackspace={handleBackspace}
              disabled={busy}
              colors={colors}
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const staticStyles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 9999,
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.xl,
  },
  modalRoot: {
    flex: 1,
    paddingHorizontal: spacing.xl,
  },
  modalTopRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  modalCancelBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalBody: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'space-evenly',
  },
  headerBlock: {
    alignItems: 'center',
    gap: spacing.sm,
    maxWidth: 300,
  },
  badgeCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.xs,
  },
  brandTitle: {
    fontFamily: fontFamilies.serifSemibold,
    fontSize: 28,
    letterSpacing: 0.4,
    textAlign: 'center',
  },
  subtitle: {
    fontFamily: fontFamilies.sans,
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
  },
  pinSection: {
    alignItems: 'center',
    gap: spacing.md,
  },
  dotsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 18,
    paddingVertical: spacing.xs,
  },
  dot: {
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: 1.5,
  },
  errorText: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 13,
    minHeight: 18,
    textAlign: 'center',
  },
  keypad: {
    gap: 14,
    alignItems: 'center',
  },
  keypadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 20,
  },
  keyBtn: {
    width: 72,
    height: 72,
    borderRadius: 36,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  keyText: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 26,
  },
  keySlot: {
    width: 72,
    height: 72,
    alignItems: 'center',
    justifyContent: 'center',
  },
  keySlotBtn: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  biometricBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    minHeight: 46,
    paddingHorizontal: spacing.xl,
    borderRadius: radii.pill,
    borderWidth: 1,
  },
  biometricBtnText: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 15,
  },
  fallbackBox: {
    alignItems: 'center',
    gap: spacing.md,
    maxWidth: 300,
  },
  fallbackHint: {
    fontFamily: fontFamilies.sans,
    fontSize: 13.5,
    lineHeight: 20,
    textAlign: 'center',
  },
});
