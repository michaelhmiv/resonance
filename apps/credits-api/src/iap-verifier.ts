/**
 * Direct Apple App Store Server API v2 & Google Play Developer API Verifier.
 * Zero third-party billing SDKs — uses Node's built-in `crypto` and `fetch`.
 */

import { createSign, createVerify, X509Certificate } from 'node:crypto';
import { getCreditPackByProductId } from '../../../packages/core/src/cloud-credits';
import type { CreditPackProduct } from '../../../packages/core/src/types';
import type { CreditsApiConfig } from './config';
import { base64UrlDecodeToString, base64UrlEncode, sha256Hex } from './crypto';

export type IapPlatform = 'ios' | 'android';

export interface VerifyPurchaseInput {
  platform: IapPlatform;
  productId: string;
  /** iOS StoreKit 2 transactionId (or JWS containing transactionId). */
  transactionId?: string;
  /** Android Play Billing purchaseToken. */
  purchaseToken?: string;
}

export interface VerifiedPurchase {
  platform: IapPlatform;
  storeTransactionId: string;
  pack: CreditPackProduct;
  environment: 'production' | 'sandbox';
}

export interface IapVerifier {
  verifyConsumablePurchase(input: VerifyPurchaseInput): Promise<VerifiedPurchase>;
  verifyAppleNotificationJws(signedPayload: string): {
    notificationType: string;
    transactionId: string | null;
  };
}

function decodeJwsPayload<T>(jws: string): T {
  const parts = jws.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed JWS payload');
  }
  return JSON.parse(base64UrlDecodeToString(parts[1])) as T;
}

/**
 * Verifies an Apple App Store Server Notification V2 JWS using its embedded `x5c`
 * certificate chain (leaf -> intermediate -> Apple Root CA) and leaf ES256 signature.
 */
export function verifyAppleSignedJwsPayload<T>(jws: string): T {
  const parts = jws.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid Apple JWS structure');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(base64UrlDecodeToString(headerB64)) as {
    alg?: string;
    x5c?: string[];
  };
  if (header.alg !== 'ES256' || !Array.isArray(header.x5c) || header.x5c.length < 2) {
    throw new Error('Apple JWS missing ES256 header or x5c certificate chain');
  }

  const certs = header.x5c.map(
    (b64) => new X509Certificate(Buffer.from(b64, 'base64'))
  );

  // Verify each certificate is signed by the next certificate in the chain
  for (let i = 0; i < certs.length - 1; i++) {
    const child = certs[i];
    const issuer = certs[i + 1];
    if (!child.verify(issuer.publicKey)) {
      throw new Error(`Apple JWS certificate chain failed verification at index ${i}`);
    }
  }

  const rootCert = certs[certs.length - 1];
  if (!rootCert.subject.includes('Apple Root CA')) {
    throw new Error('Apple JWS root certificate is not an Apple Root CA');
  }

  const leafCert = certs[0];
  const verifier = createVerify('SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();

  const sigBuf = Buffer.from(sigB64, 'base64url');
  const valid = verifier.verify(
    { key: leafCert.publicKey, dsaEncoding: 'ieee-p1363' },
    sigBuf
  );
  if (!valid) {
    throw new Error('Apple JWS ES256 signature verification failed');
  }

  return JSON.parse(base64UrlDecodeToString(payloadB64)) as T;
}

function createAppleServerApiJwt(apple: CreditsApiConfig['apple']): string {
  if (!apple.issuerId || !apple.keyId || !apple.privateKeyPem) {
    throw new Error(
      'Apple App Store Server API credentials (APPLE_ISSUER_ID, APPLE_KEY_ID, APPLE_PRIVATE_KEY) are not configured'
    );
  }
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(
    JSON.stringify({ alg: 'ES256', kid: apple.keyId, typ: 'JWT' })
  );
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: apple.issuerId,
      iat: now,
      exp: now + 300,
      aud: 'appstoreconnect-v1',
      bid: apple.bundleId,
    })
  );
  const signingInput = `${header}.${payload}`;
  const signer = createSign('SHA256');
  signer.update(signingInput);
  signer.end();
  const sig = signer.sign({
    key: apple.privateKeyPem,
    dsaEncoding: 'ieee-p1363',
  });
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

interface GoogleServiceAccount {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export class DirectStoreIapVerifier implements IapVerifier {
  private googleTokenCache: { token: string; expiresAt: number } | null = null;

  constructor(
    private readonly config: CreditsApiConfig,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  async verifyConsumablePurchase(input: VerifyPurchaseInput): Promise<VerifiedPurchase> {
    const pack = getCreditPackByProductId(input.productId);
    if (!pack) {
      throw new Error(`Unknown credit pack productId: ${input.productId}`);
    }

    if (input.platform === 'ios') {
      return this.verifyAppleTransaction(input, pack);
    }
    if (input.platform === 'android') {
      return this.verifyGooglePurchase(input, pack);
    }
    throw new Error(`Unsupported platform: ${String(input.platform)}`);
  }

  verifyAppleNotificationJws(signedPayload: string): {
    notificationType: string;
    transactionId: string | null;
  } {
    const envelope = verifyAppleSignedJwsPayload<{
      notificationType?: string;
      data?: { signedTransactionInfo?: string };
    }>(signedPayload);

    let transactionId: string | null = null;
    if (envelope.data?.signedTransactionInfo) {
      const tx = verifyAppleSignedJwsPayload<{ transactionId?: string }>(
        envelope.data.signedTransactionInfo
      );
      transactionId = tx.transactionId ? String(tx.transactionId) : null;
    }

    return {
      notificationType: envelope.notificationType ?? 'UNKNOWN',
      transactionId,
    };
  }

  private async verifyAppleTransaction(
    input: VerifyPurchaseInput,
    expectedPack: CreditPackProduct
  ): Promise<VerifiedPurchase> {
    let txId = (input.transactionId ?? '').trim();
    // If client passed a StoreKit 2 JWS instead of raw transactionId, extract it first
    if (txId.includes('.')) {
      const parsed = decodeJwsPayload<{ transactionId?: string }>(txId);
      txId = parsed.transactionId ? String(parsed.transactionId) : '';
    }
    if (!txId || !/^[0-9]+$/.test(txId)) {
      throw new Error('Missing or invalid iOS transactionId');
    }

    const jwt = createAppleServerApiJwt(this.config.apple);
    const endpoints: Array<{ base: string; env: 'production' | 'sandbox' }> = [
      { base: 'https://api.storekit.itunes.apple.com', env: 'production' },
    ];
    if (this.config.apple.allowSandbox) {
      endpoints.push({
        base: 'https://api.storekit-sandbox.itunes.apple.com',
        env: 'sandbox',
      });
    }

    let lastErr = 'Apple transaction lookup failed';
    for (const ep of endpoints) {
      const resp = await this.fetchImpl(
        `${ep.base}/inApps/v1/transactions/${encodeURIComponent(txId)}`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${jwt}` },
        }
      );

      if (!resp.ok) {
        lastErr = `Apple App Store API (${ep.env}) returned HTTP ${resp.status}`;
        // 404/4040010 on prod falls through to sandbox if enabled
        continue;
      }

      const body = (await resp.json()) as { signedTransactionInfo?: string };
      if (!body.signedTransactionInfo) {
        throw new Error('Apple response missing signedTransactionInfo');
      }

      const tx = decodeJwsPayload<{
        transactionId?: string;
        bundleId?: string;
        productId?: string;
        revocationDate?: number | null;
      }>(body.signedTransactionInfo);

      if (tx.bundleId !== this.config.apple.bundleId) {
        throw new Error(`Apple bundleId mismatch: ${tx.bundleId ?? 'unknown'}`);
      }
      if (tx.productId !== expectedPack.storeProductId) {
        throw new Error(`Apple productId mismatch: ${tx.productId ?? 'unknown'}`);
      }
      if (tx.revocationDate) {
        throw new Error('Apple transaction has been refunded or revoked');
      }

      return {
        platform: 'ios',
        storeTransactionId: `ios:${String(tx.transactionId ?? txId)}`,
        pack: expectedPack,
        environment: ep.env,
      };
    }

    throw new Error(lastErr);
  }

  private async getGoogleAccessToken(): Promise<string> {
    if (this.googleTokenCache && Date.now() < this.googleTokenCache.expiresAt - 30_000) {
      return this.googleTokenCache.token;
    }

    const raw = this.config.google.serviceAccountJson;
    if (!raw) {
      throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is not configured');
    }

    const sa = JSON.parse(raw) as GoogleServiceAccount;
    const tokenUri = sa.token_uri || 'https://oauth2.googleapis.com/token';
    const now = Math.floor(Date.now() / 1000);
    const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claimSet = base64UrlEncode(
      JSON.stringify({
        iss: sa.client_email,
        scope: 'https://www.googleapis.com/auth/androidpublisher',
        aud: tokenUri,
        iat: now,
        exp: now + 3600,
      })
    );
    const signingInput = `${header}.${claimSet}`;
    const signer = createSign('RSA-SHA256');
    signer.update(signingInput);
    signer.end();
    const signature = signer.sign(sa.private_key);
    const assertion = `${signingInput}.${base64UrlEncode(signature)}`;

    const resp = await this.fetchImpl(tokenUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }),
    });

    if (!resp.ok) {
      throw new Error(`Google OAuth token exchange failed (HTTP ${resp.status})`);
    }
    const data = (await resp.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) {
      throw new Error('Google OAuth response missing access_token');
    }

    this.googleTokenCache = {
      token: data.access_token,
      expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
    };
    return data.access_token;
  }

  private async verifyGooglePurchase(
    input: VerifyPurchaseInput,
    expectedPack: CreditPackProduct
  ): Promise<VerifiedPurchase> {
    const token = (input.purchaseToken ?? '').trim();
    if (!token) {
      throw new Error('Missing Android purchaseToken');
    }

    const accessToken = await this.getGoogleAccessToken();
    const pkg = encodeURIComponent(this.config.google.packageName);
    const prod = encodeURIComponent(expectedPack.storeProductId);
    const tok = encodeURIComponent(token);

    const resp = await this.fetchImpl(
      `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${pkg}/purchases/products/${prod}/tokens/${tok}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );

    if (!resp.ok) {
      throw new Error(`Google Play Developer API returned HTTP ${resp.status}`);
    }

    const data = (await resp.json()) as {
      purchaseState?: number;
      orderId?: string;
      purchaseType?: number;
    };

    // purchaseState: 0 = Purchased, 1 = Canceled, 2 = Pending
    if (data.purchaseState !== 0) {
      throw new Error(`Google Play purchase not in Purchased state (${String(data.purchaseState)})`);
    }

    const uniqueId = data.orderId?.trim() || `tok_${sha256Hex(token).slice(0, 32)}`;
    return {
      platform: 'android',
      storeTransactionId: `android:${uniqueId}`,
      pack: expectedPack,
      environment: data.purchaseType === 0 ? 'sandbox' : 'production',
    };
  }
}
