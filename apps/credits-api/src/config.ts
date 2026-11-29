/**
 * Environment configuration for Resonance Credits API (Railway).
 */

export interface CreditsApiConfig {
  port: number;
  databaseUrl: string;
  openRouterManagementKey: string;
  lowBalanceAlertUsd: number | null;
  opsAlertWebhookUrl: string | null;
  apple: {
    issuerId: string | null;
    keyId: string | null;
    privateKeyPem: string | null;
    bundleId: string;
    allowSandbox: boolean;
  };
  google: {
    serviceAccountJson: string | null;
    packageName: string;
    webhookSecret: string | null;
  };
}

function normalizeMultilineSecret(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  return trimmed.replace(/\\n/g, '\n');
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): CreditsApiConfig {
  const port = Number.parseInt(env.PORT ?? '8787', 10);
  const lowBalanceRaw = env.OPENROUTER_LOW_BALANCE_ALERT_USD
    ? Number(env.OPENROUTER_LOW_BALANCE_ALERT_USD)
    : null;

  return {
    port: Number.isFinite(port) && port > 0 ? port : 8787,
    databaseUrl: (env.DATABASE_URL ?? '').trim(),
    openRouterManagementKey: (env.OPENROUTER_MANAGEMENT_API_KEY ?? '').trim(),
    lowBalanceAlertUsd:
      lowBalanceRaw != null && Number.isFinite(lowBalanceRaw) && lowBalanceRaw > 0
        ? lowBalanceRaw
        : null,
    opsAlertWebhookUrl: env.OPS_ALERT_WEBHOOK_URL?.trim() || null,
    apple: {
      issuerId: env.APPLE_ISSUER_ID?.trim() || null,
      keyId: env.APPLE_KEY_ID?.trim() || null,
      privateKeyPem: normalizeMultilineSecret(env.APPLE_PRIVATE_KEY),
      bundleId: (env.APPLE_BUNDLE_ID ?? 'com.resonance.app').trim(),
      allowSandbox: (env.ALLOW_IAP_SANDBOX ?? 'true').toLowerCase() !== 'false',
    },
    google: {
      serviceAccountJson: env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim() || null,
      packageName: (env.GOOGLE_PACKAGE_NAME ?? 'app.resonance.journal').trim(),
      webhookSecret: env.GOOGLE_WEBHOOK_SECRET?.trim() || null,
    },
  };
}
