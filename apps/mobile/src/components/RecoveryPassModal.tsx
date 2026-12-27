/**
 * RecoveryPassModal — anonymous, zero-account credit backup & restore flow.
 *
 * Modes:
 *   - `'save'`: Shown once after a user's first credit purchase (or after recovery
 *     rotation) so they can safely store their 16-char Recovery Pass
 *     (`RES-XXXX-XXXX-XXXX-XXXX`) in a password manager or notes app.
 *   - `'restore'`: Lets a user enter their Recovery Pass on a new phone or fresh
 *     reinstall to rotate their key on Railway and restore exact remaining credits.
 */

import { useCallback, useMemo, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useKeyboardHeight } from '../utils/useKeyboardHeight';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatCredits } from '@resonance/core';
import {
  fontFamilies,
  radii,
  spacing,
  useReducedMotion,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import { recoverWalletWithPass } from '../openrouter/creditsService';
import { useOpenRouterStore } from '../openrouter/openrouterStore';

interface Props {
  visible: boolean;
  mode: 'save' | 'restore';
  /** One-time Recovery Pass to display in `'save'` mode. */
  recoveryPass?: string | null;
  creditsSummary?: number | null;
  onClose: () => void;
}

export function RecoveryPassModal(props: Props): ReactNode {
  if (!props.visible) return null;
  return <RecoveryPassModalInner {...props} />;
}

function RecoveryPassModalInner({
  visible,
  mode,
  recoveryPass,
  creditsSummary,
  onClose,
}: Props): ReactNode {
  const { colors } = useTheme();
  const reducedMotion = useReducedMotion();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const insets = useSafeAreaInsets();
  const androidKbHeight = useKeyboardHeight(visible && Platform.OS === 'android');
  const updateWalletMeta = useOpenRouterStore((s) => s.updateWalletMeta);

  const [inputCode, setInputCode] = useState('');
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rotatedPass, setRotatedPass] = useState<string | null>(null);
  const [restoredCredits, setRestoredCredits] = useState<number | null>(null);
  const [sharedOnce, setSharedOnce] = useState(false);

  const displayPass = rotatedPass ?? recoveryPass ?? null;
  const isShowingPass = mode === 'save' || Boolean(rotatedPass);

  const handleSharePass = useCallback(async () => {
    if (!displayPass) return;
    try {
      await Share.share({
        message: `Resonance Cloud Credits Recovery Pass: ${displayPass}\nKeep this private — it restores your unused credits if you switch phones or reinstall Resonance.`,
      });
      setSharedOnce(true);
    } catch {
      // User cancelled share sheet
    }
  }, [displayPass]);

  const handleConfirmSaved = useCallback(() => {
    updateWalletMeta({ recoveryPassSaved: true });
    setRotatedPass(null);
    setRestoredCredits(null);
    setInputCode('');
    setError(null);
    setSharedOnce(false);
    onClose();
  }, [updateWalletMeta, onClose]);

  const handleRestore = useCallback(async () => {
    setError(null);
    setRestoring(true);
    try {
      const result = await recoverWalletWithPass(inputCode);
      setRotatedPass(result.recoveryPass);
      setRestoredCredits(result.remainingCredits);
      setInputCode('');
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not restore credits. Check your Recovery Pass and try again.'
      );
    } finally {
      setRestoring(false);
    }
  }, [inputCode]);

  const handleDismiss = useCallback(() => {
    if (restoring) return;
    setRotatedPass(null);
    setRestoredCredits(null);
    setInputCode('');
    setError(null);
    setSharedOnce(false);
    onClose();
  }, [restoring, onClose]);

  return (
    <Modal
      visible={visible}
      animationType={reducedMotion ? 'none' : 'slide'}
      presentationStyle="pageSheet"
      onRequestClose={handleDismiss}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={[
          styles.screen,
          {
            paddingTop: Platform.OS === 'android' ? insets.top : 0,
            paddingBottom: Platform.OS === 'android' ? androidKbHeight : 0,
          },
        ]}
      >
        <View style={styles.header}>
          <Text style={styles.title}>
            {isShowingPass ? 'Save Your Recovery Pass' : 'Restore Credits'}
          </Text>
          <Pressable
            onPress={handleDismiss}
            hitSlop={8}
            style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Close recovery pass"
          >
            <Feather name="x" size={20} color={colors.textPrimary} />
          </Pressable>
        </View>

        <ScrollView
          contentContainerStyle={[
            styles.body,
            { paddingBottom: Math.max(insets.bottom, spacing.lg) + spacing.md },
          ]}
          keyboardShouldPersistTaps="handled"
        >
          {isShowingPass && displayPass ? (
            <>
              {restoredCredits != null ? (
                <View style={styles.successBanner}>
                  <Feather name="check-circle" size={16} color={colors.success} />
                  <Text style={styles.successText}>
                    Restored {formatCredits(restoredCredits)}! For security, your previous
                    Recovery Pass was replaced with the new one below.
                  </Text>
                </View>
              ) : creditsSummary != null ? (
                <View style={styles.successBanner}>
                  <Feather name="check-circle" size={16} color={colors.success} />
                  <Text style={styles.successText}>
                    {formatCredits(creditsSummary)} active on this device.
                  </Text>
                </View>
              ) : null}

              <Text style={styles.desc}>
                Because Resonance does not use accounts or emails, this Recovery Pass is the
                only way to bring your unused credits to a new phone or reinstall. Save it in
                your password manager or private notes — it is only shown once.
              </Text>

              <View style={styles.passBox}>
                <Text style={styles.passCode} selectable>
                  {displayPass}
                </Text>
              </View>

              <Pressable
                onPress={() => void handleSharePass()}
                style={({ pressed }) => [styles.ghostBtn, pressed && styles.pressed]}
                accessibilityRole="button"
              >
                <Feather name="share" size={15} color={colors.textPrimary} />
                <Text style={styles.ghostBtnText}>
                  {sharedOnce ? 'Share / Save Again' : 'Copy or Save to Notes / Password Manager'}
                </Text>
              </Pressable>

              <Pressable
                onPress={handleConfirmSaved}
                style={({ pressed }) => [styles.primaryBtn, pressed && styles.pressed]}
                accessibilityRole="button"
              >
                <Text style={styles.primaryBtnText}>I&apos;ve saved my Recovery Pass</Text>
              </Pressable>
            </>
          ) : (
            <>
              <Text style={styles.desc}>
                Enter the Recovery Pass (`RES-XXXX-XXXX-XXXX-XXXX`) you saved after purchasing
                Resonance Credits. Your exact remaining balance will transfer to this device
                and a fresh Recovery Pass will be generated.
              </Text>

              <TextInput
                value={inputCode}
                onChangeText={setInputCode}
                placeholder="RES-XXXX-XXXX-XXXX-XXXX"
                placeholderTextColor={colors.placeholder}
                autoCapitalize="characters"
                autoCorrect={false}
                returnKeyType="done"
                onSubmitEditing={() => {
                  if (!restoring && inputCode.trim().length >= 16) {
                    void handleRestore();
                  }
                }}
                style={styles.input}
              />

              {error ? <Text style={styles.errorText}>{error}</Text> : null}

              <Pressable
                disabled={restoring || inputCode.trim().length < 16}
                onPress={() => void handleRestore()}
                style={({ pressed }) => [
                  styles.primaryBtn,
                  (restoring || inputCode.trim().length < 16) && styles.btnDisabled,
                  pressed && !(restoring || inputCode.trim().length < 16) && styles.pressed,
                ]}
                accessibilityRole="button"
              >
                {restoring ? (
                  <ActivityIndicator size="small" color={colors.surface} />
                ) : (
                  <Text style={styles.primaryBtnText}>Restore Remaining Credits</Text>
                )}
              </Pressable>
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    screen: {
      flex: 1,
      backgroundColor: colors.background,
    },
    pressed: {
      opacity: 0.65,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    title: {
      flex: 1,
      minWidth: 0,
      marginRight: spacing.sm,
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 22,
      color: colors.textPrimary,
    },
    closeBtn: {
      width: 44,
      height: 44,
      borderRadius: 20,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    body: {
      padding: spacing.lg,
      gap: spacing.md,
    },
    desc: {
      fontFamily: fontFamilies.sans,
      fontSize: 13,
      lineHeight: 20,
      color: colors.textSecondary,
    },
    successBanner: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 8,
      padding: spacing.md,
      borderRadius: radii.md,
      backgroundColor: colors.successSoft,
      borderWidth: 1,
      borderColor: colors.successBorder,
      overflow: 'hidden',
    },
    successText: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      lineHeight: 18,
      color: colors.success,
    },
    passBox: {
      padding: spacing.lg,
      borderRadius: radii.md,
      backgroundColor: colors.surface,
      borderWidth: 1.5,
      borderColor: colors.accent,
      alignItems: 'center',
      overflow: 'hidden',
    },
    passCode: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 17,
      letterSpacing: 1.1,
      color: colors.textPrimary,
      textAlign: 'center',
    },
    input: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radii.sm,
      paddingHorizontal: spacing.md,
      paddingVertical: 12,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 15,
      letterSpacing: 0.8,
      color: colors.textPrimary,
    },
    errorText: {
      fontFamily: fontFamilies.sans,
      fontSize: 13,
      color: colors.danger,
    },
    primaryBtn: {
      minHeight: 46,
      backgroundColor: colors.accent,
      paddingHorizontal: spacing.md,
      paddingVertical: 12,
      borderRadius: radii.sm,
      alignItems: 'center',
      justifyContent: 'center',
    },
    primaryBtnText: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 14,
      color: colors.surface,
      textAlign: 'center',
    },
    ghostBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      minHeight: 44,
      paddingHorizontal: spacing.md,
      paddingVertical: 11,
      borderRadius: radii.sm,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    ghostBtnText: {
      flexShrink: 1,
      textAlign: 'center',
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      lineHeight: 18,
      color: colors.textPrimary,
    },
    btnDisabled: {
      opacity: 0.45,
    },
  });
}
