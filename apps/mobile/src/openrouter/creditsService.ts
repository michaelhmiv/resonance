/**
 * Resonance Cloud Credits IAP Service (`expo-iap` + Railway Provisioning API).
 *
 * Zero third-party billing SDKs or analytics trackers:
 *   1. Talks directly to Apple StoreKit 2 / Google Play Billing via `expo-iap`.
 *   2. Verifies consumable receipts on Resonance's Railway provisioning API
 *      (`POST /api/credits/redeem`) which mints or tops up a hard-capped
 *      OpenRouter sub-key.
 *   3. Finishes/consumes the store transaction ONLY AFTER Railway confirms.
 *   4. Replays any interrupted/unfinished store transactions idempotently on launch.
 *   5. Restores remaining credits on a new device via anonymous Recovery Pass
 *      (`POST /api/credits/recover`).
 */

import { Platform } from 'react-native';
import Constants from 'expo-constants';
import {
  CREDIT_PACK_CATALOG,
  getCreditPackByProductId,
  type CreditPackProduct,
} from '@resonance/core';
import { useOpenRouterStore } from './openrouterStore';
import { verifyOpenRouterKey } from './openrouterClient';
import { clearHighlightVectors, clearLibraryVectors } from '../embedding/resonanceService';
import { useDiaryMediaStore } from '../diary/diaryMediaService';

export interface DisplayCreditPack extends CreditPackProduct {
  displayPrice: string;
  storeLoaded: boolean;
}

export interface PurchaseRedemptionResult {
  mode: 'new_wallet' | 'top_up' | 'already_processed';
  walletId: string;
  creditsGranted: number;
  remainingCredits?: number;
  /** Returned ONCE on first wallet creation — must be shown in RecoveryPassModal. */
  recoveryPass?: string;
}

export interface RecoveryResult {
  walletId: string;
  remainingCredits: number;
  /** Freshly rotated Recovery Pass — replaces the old one. */
  recoveryPass: string;
}

type ExpoIapModule = typeof import('expo-iap');
type IapPurchase = import('expo-iap').Purchase;

let iapConnected = false;
let lastBalanceSyncMs = 0;
const BALANCE_SYNC_COOLDOWN_MS = 5 * 60 * 1000;

export function getCreditsApiBaseUrl(): string {
  const fromEnv = (process.env.EXPO_PUBLIC_CREDITS_API_URL ?? '').trim();
  if (fromEnv) return fromEnv.replace(/\/+$/, '');
  const extra = Constants.expoConfig?.extra as { creditsApiUrl?: string } | undefined;
  return (extra?.creditsApiUrl ?? '').trim().replace(/\/+$/, '');
}

export function isCreditsBackendConfigured(): boolean {
  return getCreditsApiBaseUrl().length > 0;
}

async function getExpoIap(): Promise<ExpoIapModule | null> {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return null;
  try {
    const mod = await import('expo-iap');
    return mod;
  } catch {
    return null;
  }
}

async function ensureIapConnection(): Promise<ExpoIapModule> {
  const iap = await getExpoIap();
  if (!iap) {
    throw new Error(
      'In-app purchases require an iOS or Android native build (dev client / store build).'
    );
  }
  if (!iapConnected) {
    await iap.initConnection();
    iapConnected = true;
  }
  return iap;
}

/** Fetches live localized prices from App Store / Google Play and merges with catalog. */
export async function loadAvailableCreditPacks(): Promise<DisplayCreditPack[]> {
  const fallback: DisplayCreditPack[] = CREDIT_PACK_CATALOG.map((p) => ({
    ...p,
    displayPrice: p.fallbackDisplayPrice,
    storeLoaded: false,
  }));

  try {
    const iap = await ensureIapConnection();
    const skus = CREDIT_PACK_CATALOG.map((p) => p.storeProductId);
    const products = await iap.fetchProducts({ skus, type: 'in-app' });
    if (!Array.isArray(products) || products.length === 0) return fallback;

    const byId = new Map<string, { displayPrice: string }>();
    for (const prod of products) {
      if (prod && typeof prod.id === 'string' && typeof prod.displayPrice === 'string') {
        byId.set(prod.id, { displayPrice: prod.displayPrice });
      }
    }

    return CREDIT_PACK_CATALOG.map((p) => {
      const live = byId.get(p.storeProductId);
      return {
        ...p,
        displayPrice: live?.displayPrice ?? p.fallbackDisplayPrice,
        storeLoaded: Boolean(live),
      };
    });
  } catch {
    return fallback;
  }
}

async function postCreditsApi<T>(
  path: string,
  body: Record<string, unknown>
): Promise<T> {
  const baseUrl = getCreditsApiBaseUrl();
  if (!baseUrl) {
    throw new Error(
      'Resonance Credits server URL is not configured yet (set EXPO_PUBLIC_CREDITS_API_URL).'
    );
  }

  const resp = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  const text = await resp.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    // non-JSON body
  }

  if (!resp.ok) {
    const msg =
      typeof json.error === 'string' && json.error
        ? json.error
        : `Credits server returned HTTP ${resp.status}`;
    throw new Error(msg);
  }

  return json as T;
}

/**
 * Verifies a store purchase with Railway, persists the provisioned OpenRouter key
 * (or top-up), and finishes/consumes the store transaction ONLY AFTER confirmation.
 */
async function redeemAndFinishPurchase(
  iap: ExpoIapModule,
  purchase: IapPurchase
): Promise<PurchaseRedemptionResult> {
  const platform: 'ios' | 'android' = Platform.OS === 'ios' ? 'ios' : 'android';
  const store = useOpenRouterStore.getState();
  const existingWalletId = store.walletMeta?.walletId ?? null;
  const walletAuthToken = existingWalletId ? await store.getWalletAuthToken() : null;

  const payload: Record<string, unknown> = {
    platform,
    productId: purchase.productId,
    ...(platform === 'ios'
      ? { transactionId: purchase.id || purchase.purchaseToken || '' }
      : { purchaseToken: purchase.purchaseToken || '' }),
    ...(existingWalletId && walletAuthToken
      ? { existingWalletId, walletAuthToken }
      : {}),
  };

  const res = await postCreditsApi<{
    ok: boolean;
    alreadyProcessed?: boolean;
    mode?: 'new_wallet' | 'top_up';
    walletId: string;
    openrouterKey?: string;
    walletAuthToken?: string;
    recoveryPass?: string;
    creditsGranted: number;
    totalCreditsPurchased?: number;
    remainingCredits?: number;
  }>('/api/credits/redeem', payload);

  if (res.mode === 'new_wallet' && res.openrouterKey && res.walletAuthToken) {
    await store.saveProvisionedWallet({
      apiKey: res.openrouterKey,
      walletAuthToken: res.walletAuthToken,
      walletMeta: {
        walletId: res.walletId,
        totalCreditsPurchased: res.totalCreditsPurchased ?? res.creditsGranted,
        recoveryPassSaved: false,
        lastSyncedAt: Date.now(),
      },
      applyDefaultPreset: true,
    });
  } else if (res.mode === 'top_up') {
    store.updateWalletMeta({
      totalCreditsPurchased:
        res.totalCreditsPurchased ??
        (store.walletMeta?.totalCreditsPurchased ?? 0) + res.creditsGranted,
      lastSyncedAt: Date.now(),
    });
    store.setCreditsExhausted(false, null);
  }

  // Finalize/consume store transaction ONLY AFTER backend confirmed & key persisted
  try {
    await iap.finishTransaction({ purchase, isConsumable: true });
  } catch (err) {
    console.warn('[creditsService] finishTransaction warning:', err);
  }

  clearLibraryVectors();
  clearHighlightVectors();
  void verifyOpenRouterKey().then(() => {
    lastBalanceSyncMs = Date.now();
  });
  void useDiaryMediaStore.getState().processPendingMediaQueue();

  return {
    mode: res.alreadyProcessed ? 'already_processed' : (res.mode ?? 'top_up'),
    walletId: res.walletId,
    creditsGranted: res.creditsGranted,
    remainingCredits: res.remainingCredits,
    recoveryPass: res.recoveryPass,
  };
}

/**
 * Initiates a native Apple App Store / Google Play consumable credit pack purchase,
 * verifies it on Railway, persists the provisioned key, and resolves with the result.
 */
export async function purchaseCreditPack(
  storeProductId: string
): Promise<PurchaseRedemptionResult> {
  if (!getCreditPackByProductId(storeProductId)) {
    throw new Error(`Unknown credit pack: ${storeProductId}`);
  }
  if (!isCreditsBackendConfigured()) {
    throw new Error(
      'Resonance Credits server is not configured yet. Deploy apps/credits-api on Railway and set EXPO_PUBLIC_CREDITS_API_URL.'
    );
  }

  const iap = await ensureIapConnection();

  return new Promise<PurchaseRedemptionResult>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      updateSub.remove();
      errorSub.remove();
      clearTimeout(timeoutId);
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const succeed = (result: PurchaseRedemptionResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const timeoutId = setTimeout(() => {
      fail(new Error('Purchase timed out before the store responded.'));
    }, 180_000);

    const updateSub = iap.purchaseUpdatedListener((purchase) => {
      if (purchase.productId !== storeProductId) return;
      void redeemAndFinishPurchase(iap, purchase).then(succeed).catch((err) => {
        fail(err instanceof Error ? err : new Error(String(err)));
      });
    });

    const errorSub = iap.purchaseErrorListener((err) => {
      const code = String((err as { code?: string })?.code ?? '');
      if (code.toLowerCase().includes('cancel')) {
        fail(new Error('Purchase cancelled.'));
      } else {
        fail(new Error(err.message || 'Store purchase failed.'));
      }
    });

    void iap
      .requestPurchase({
        type: 'in-app',
        request: {
          apple: { sku: storeProductId },
          google: { skus: [storeProductId] },
        },
      })
      .catch((err) => {
        fail(err instanceof Error ? err : new Error(String(err)));
      });
  });
}

/**
 * Runs quietly on app launch: checks Apple/Google for any unfinished consumable
 * credit pack purchases (e.g., if the app crashed mid-purchase after charging)
 * and redeems them idempotently on Railway so credits are never lost.
 */
export async function replayUnfinishedPurchasesOnLaunch(): Promise<void> {
  if (!isCreditsBackendConfigured()) return;
  try {
    const iap = await getExpoIap();
    if (!iap) return;
    if (!iapConnected) {
      await iap.initConnection();
      iapConnected = true;
    }
    const available = await iap.getAvailablePurchases();
    if (!Array.isArray(available) || available.length === 0) return;

    for (const purchase of available) {
      if (!getCreditPackByProductId(purchase.productId)) continue;
      try {
        await redeemAndFinishPurchase(iap, purchase);
      } catch (err) {
        console.warn('[creditsService] Pending purchase replay deferred:', err);
      }
    }
  } catch {
    // Non-fatal in Expo Go / offline launches
  }
}

/**
 * Restores a user's remaining Resonance Credits on a new phone or reinstall using
 * their 16-character Recovery Pass (`RES-XXXX-XXXX-XXXX-XXXX`). Rotates the old
 * key on Railway so the returned `recoveryPass` replaces the previous one.
 */
export async function recoverWalletWithPass(
  recoveryPassInput: string
): Promise<RecoveryResult> {
  const cleaned = recoveryPassInput.trim();
  if (!cleaned) {
    throw new Error('Please enter your Recovery Pass.');
  }

  const res = await postCreditsApi<{
    ok: boolean;
    walletId: string;
    openrouterKey: string;
    walletAuthToken: string;
    recoveryPass: string;
    totalCreditsPurchased: number;
    remainingCredits: number;
  }>('/api/credits/recover', { recoveryPass: cleaned });

  const store = useOpenRouterStore.getState();
  await store.saveProvisionedWallet({
    apiKey: res.openrouterKey,
    walletAuthToken: res.walletAuthToken,
    walletMeta: {
      walletId: res.walletId,
      totalCreditsPurchased: res.totalCreditsPurchased,
      recoveryPassSaved: false,
      lastSyncedAt: Date.now(),
    },
    applyDefaultPreset: false,
  });

  clearLibraryVectors();
  clearHighlightVectors();
  void verifyOpenRouterKey().then(() => {
    lastBalanceSyncMs = Date.now();
  });
  void useDiaryMediaStore.getState().processPendingMediaQueue();

  return {
    walletId: res.walletId,
    remainingCredits: res.remainingCredits,
    recoveryPass: res.recoveryPass,
  };
}

/** Throttled balance sync against OpenRouter `/api/v1/key` when on Resonance Credits. */
export async function syncCreditBalanceIfNeeded(force = false): Promise<void> {
  const store = useOpenRouterStore.getState();
  if (store.fundingSource !== 'resonance_credits' || !store.hasKey) return;
  const now = Date.now();
  if (!force && now - lastBalanceSyncMs < BALANCE_SYNC_COOLDOWN_MS) return;

  try {
    const status = await verifyOpenRouterKey();
    if (status.valid) {
      lastBalanceSyncMs = now;
      store.updateWalletMeta({ lastSyncedAt: now });
    }
  } catch {
    // Offline or transient network error — keep last known status quietly
  }
}
