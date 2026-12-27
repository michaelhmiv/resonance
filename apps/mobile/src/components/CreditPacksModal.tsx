/**
 * CreditPacksModal — quiet, non-pushy prepaid Resonance Cloud Credits sheet.
 *
 * Shows localized Apple App Store / Google Play prices for the 3 consumable packs
 * (`500`, `1,000`, `2,500` credits), states the zero-storage privacy pledge clearly,
 * triggers `purchaseCreditPack(...)`, and lets returning users open the Recovery Pass
 * restore flow.
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  fontFamilies,
  radii,
  spacing,
  useReducedMotion,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import {
  isCreditsBackendConfigured,
  loadAvailableCreditPacks,
  purchaseCreditPack,
  type DisplayCreditPack,
  type PurchaseRedemptionResult,
} from '../openrouter/creditsService';

interface Props {
  visible: boolean;
  isTopUp?: boolean;
  onClose: () => void;
  onPurchased: (result: PurchaseRedemptionResult) => void;
  onOpenRecoveryRestore: () => void;
}

export function CreditPacksModal(props: Props): ReactNode {
  if (!props.visible) return null;
  return <CreditPacksModalInner {...props} />;
}

function CreditPacksModalInner({
  visible,
  isTopUp = false,
  onClose,
  onPurchased,
  onOpenRecoveryRestore,
}: Props): ReactNode {
  const { colors } = useTheme();
  const reducedMotion = useReducedMotion();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const insets = useSafeAreaInsets();

  const [packs, setPacks] = useState<DisplayCreditPack[]>([]);
  const [loading, setLoading] = useState(false);
  const [purchasingId, setPurchasingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const backendReady = isCreditsBackendConfigured();

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    setError(null);
    setLoading(true);
    void loadAvailableCreditPacks()
      .then((loaded) => {
        if (!cancelled) setPacks(loaded);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [visible]);

  const handleBuy = useCallback(
    async (pack: DisplayCreditPack) => {
      setError(null);
      setPurchasingId(pack.storeProductId);
      try {
        const result = await purchaseCreditPack(pack.storeProductId);
        onPurchased(result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Purchase could not be completed.';
        if (msg !== 'Purchase cancelled.') {
          setError(msg);
        }
      } finally {
        setPurchasingId(null);
      }
    },
    [onPurchased]
  );

  return (
    <Modal
      visible={visible}
      animationType={reducedMotion ? 'none' : 'slide'}
      presentationStyle="pageSheet"
      onRequestClose={() => {
        if (!purchasingId) onClose();
      }}
    >
      <View
        style={[
          styles.screen,
          { paddingTop: Platform.OS === 'android' ? insets.top : 0 },
        ]}
      >
        <View style={styles.header}>
          <Text style={styles.title}>
            {isTopUp ? 'Top Up Credits' : 'Resonance Cloud Credits'}
          </Text>
          <Pressable
            onPress={onClose}
            disabled={purchasingId !== null}
            hitSlop={8}
            style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Close credit packs"
          >
            <Feather name="x" size={20} color={colors.textPrimary} />
          </Pressable>
        </View>

        <ScrollView
          contentContainerStyle={[
            styles.body,
            { paddingBottom: Math.max(insets.bottom, spacing.lg) + spacing.md },
          ]}
        >
          <View style={styles.pledgeBox}>
            <Feather name="shield" size={15} color={colors.accent} />
            <Text style={styles.pledgeText}>
              Prepaid packs — no subscription, no account, and zero journal data stored on
              Resonance servers. Credits never expire and connect directly from your phone to
              zero-data-retention providers.
            </Text>
          </View>

          {!backendReady ? (
            <View style={styles.noticeBox}>
              <Feather name="info" size={14} color={colors.textSecondary} />
              <Text style={styles.noticeText}>
                Store checkout activates once the Railway Credits API URL is configured
                (`EXPO_PUBLIC_CREDITS_API_URL`).
              </Text>
            </View>
          ) : null}

          {error ? <Text style={styles.errorText}>{error}</Text> : null}

          {loading && packs.length === 0 ? (
            <View style={styles.loaderWrap}>
              <ActivityIndicator color={colors.accent} />
              <Text style={styles.hint}>Loading store packs…</Text>
            </View>
          ) : (
            <View style={styles.packList}>
              {packs.map((pack) => {
                const busy = purchasingId === pack.storeProductId;
                const disabled = purchasingId !== null || !backendReady;
                return (
                  <View key={pack.id} style={styles.packCard}>
                    <View style={styles.packTop}>
                      <View style={{ flex: 1 }}>
                        <View style={styles.packTitleRow}>
                          <Text style={styles.packCredits}>
                            {pack.credits.toLocaleString()} Credits
                          </Text>
                          {pack.badge ? (
                            <View style={styles.badge}>
                              <Text style={styles.badgeText}>{pack.badge}</Text>
                            </View>
                          ) : null}
                        </View>
                        <Text style={styles.packLabel}>{pack.label}</Text>
                        <Text style={styles.hint}>{pack.approxUsageSummary}</Text>
                      </View>

                      <Pressable
                        disabled={disabled}
                        onPress={() => void handleBuy(pack)}
                        style={({ pressed }) => [
                          styles.buyBtn,
                          disabled && styles.btnDisabled,
                          pressed && !disabled && styles.pressed,
                        ]}
                        accessibilityRole="button"
                      >
                        {busy ? (
                          <ActivityIndicator size="small" color={colors.surface} />
                        ) : (
                          <Text style={styles.buyBtnText}>{pack.displayPrice}</Text>
                        )}
                      </Pressable>
                    </View>
                  </View>
                );
              })}
            </View>
          )}

          <Text style={styles.finePrint}>
            Works with Light, Balanced, and Deep cloud tiers (all 100% cloud-driven — no local
            model download needed). You can switch back to the free On-Device engine anytime.
          </Text>

          {!isTopUp ? (
            <Pressable
              onPress={() => {
                onClose();
                onOpenRecoveryRestore();
              }}
              disabled={purchasingId !== null}
              style={({ pressed }) => [styles.restoreLink, pressed && styles.pressed]}
              accessibilityRole="button"
            >
              <Feather name="key" size={14} color={colors.accent} />
              <Text style={styles.restoreLinkText}>
                Have a Recovery Pass from another device? Restore credits
              </Text>
            </Pressable>
          ) : null}
        </ScrollView>
      </View>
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
      width: 40,
      height: 40,
      borderRadius: 20,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    body: {
      padding: spacing.lg,
      gap: spacing.md,
    },
    pledgeBox: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 10,
      padding: spacing.md,
      borderRadius: radii.md,
      backgroundColor: colors.accentSoft,
      borderWidth: 1,
      borderColor: colors.border,
      overflow: 'hidden',
    },
    pledgeText: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sans,
      fontSize: 13,
      lineHeight: 19,
      color: colors.textSecondary,
    },
    noticeBox: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 8,
      padding: spacing.sm,
      borderRadius: radii.sm,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      overflow: 'hidden',
    },
    noticeText: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      lineHeight: 17,
      color: colors.textSecondary,
    },
    errorText: {
      fontFamily: fontFamilies.sans,
      fontSize: 13,
      color: colors.danger,
    },
    loaderWrap: {
      alignItems: 'center',
      justifyContent: 'center',
      padding: spacing.xl,
      gap: spacing.sm,
    },
    packList: {
      gap: spacing.sm,
    },
    packCard: {
      backgroundColor: colors.surface,
      borderRadius: radii.md,
      borderWidth: 1,
      borderColor: colors.border,
      padding: spacing.md,
      overflow: 'hidden',
    },
    packTop: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
    },
    packTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 6,
    },
    packCredits: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 16,
      color: colors.textPrimary,
    },
    packLabel: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textSecondary,
      marginTop: 1,
    },
    hint: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      lineHeight: 17,
      color: colors.textSecondary,
      marginTop: 2,
    },
    badge: {
      backgroundColor: colors.accentSoft,
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: radii.sm,
    },
    badgeText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11,
      color: colors.accent,
    },
    buyBtn: {
      minWidth: 78,
      minHeight: 40,
      flexShrink: 0,
      backgroundColor: colors.accent,
      paddingHorizontal: spacing.md,
      paddingVertical: 10,
      borderRadius: radii.sm,
      alignItems: 'center',
      justifyContent: 'center',
    },
    buyBtnText: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 14,
      color: colors.surface,
    },
    btnDisabled: {
      opacity: 0.45,
    },
    finePrint: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      lineHeight: 18,
      color: colors.textTertiary,
    },
    restoreLink: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      minHeight: 44,
      paddingVertical: spacing.sm,
      paddingHorizontal: spacing.xs,
    },
    restoreLinkText: {
      flexShrink: 1,
      textAlign: 'center',
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      lineHeight: 18,
      color: colors.accent,
    },
  });
}
