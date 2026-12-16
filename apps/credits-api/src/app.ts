/**
 * Resonance Credits Provisioning HTTP Application (zero-storage, zero-PII).
 *
 * Routes:
 *   GET  /health
 *   POST /api/credits/redeem
 *   POST /api/credits/recover
 *   POST /api/credits/webhooks/apple
 *   POST /api/credits/webhooks/google
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { rawUsdToCredits } from '../../../packages/core/src/cloud-credits';
import {
  generateRecoveryPass,
  generateWalletAuthToken,
  normalizeRecoveryPass,
  sha256Hex,
  timingSafeHashEquals,
} from './crypto';
import type { CreditsStore } from './db';
import type { IapPlatform, IapVerifier } from './iap-verifier';
import {
  isAllowedOpenRouterProxyPath,
  proxyOpenRouterRequest,
  type OpenRouterProvisioner,
} from './openrouter';
import { SlidingWindowRateLimiter } from './ratelimit';

export interface CreditsAppDeps {
  store: CreditsStore;
  provisioner: OpenRouterProvisioner;
  iapVerifier: IapVerifier;
  googleWebhookSecret?: string | null;
  redeemLimiter?: SlidingWindowRateLimiter;
  recoverLimiter?: SlidingWindowRateLimiter;
  proxyFetch?: typeof fetch;
}

const MAX_BODY_BYTES = 64 * 1024;
const MAX_PROXY_BODY_BYTES = 10 * 1024 * 1024;

async function readJsonBody(
  req: IncomingMessage,
  maxBytes = MAX_BODY_BYTES
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : (chunk as Buffer);
    total += buf.length;
    if (total > maxBytes) {
      throw new HttpError(413, 'Request body too large');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new HttpError(400, 'Expected a JSON object');
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, 'Malformed JSON body');
  }
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfterSec?: number
  ) {
    super(message);
  }
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: Record<string, unknown>,
  extraHeaders?: Record<string, string>
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...(extraHeaders ?? {}),
  });
  res.end(payload);
}

function getClientIp(req: IncomingMessage): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress ?? 'unknown';
}

export function createCreditsRequestHandler(deps: CreditsAppDeps) {
  const redeemLimiter =
    deps.redeemLimiter ?? new SlidingWindowRateLimiter(30, 15 * 60 * 1000);
  const recoverLimiter =
    deps.recoverLimiter ?? new SlidingWindowRateLimiter(5, 60 * 60 * 1000);

  async function applyRefundForStoreTx(storeTransactionId: string): Promise<{
    handled: boolean;
    alreadyRefunded?: boolean;
  }> {
    const existing = await deps.store.findTransactionByStoreId(storeTransactionId);
    if (!existing) return { handled: false };
    if (existing.refundedAt) return { handled: true, alreadyRefunded: true };

    const wallet = await deps.store.findWalletById(existing.walletId);
    if (wallet) {
      const currentKey = await deps.provisioner.getKey(wallet.openrouterKeyHash);
      const reducedLimit = Math.max(
        currentKey.usage,
        Number((currentKey.limit - existing.rawUsdGranted).toFixed(4))
      );
      if (reducedLimit <= currentKey.usage + 0.0001) {
        await deps.provisioner.updateKeyLimit(wallet.openrouterKeyHash, reducedLimit);
        await deps.provisioner.disableKey(wallet.openrouterKeyHash);
      } else {
        await deps.provisioner.updateKeyLimit(wallet.openrouterKeyHash, reducedLimit);
      }
    }

    await deps.store.markTransactionRefunded(storeTransactionId);
    return { handled: true, alreadyRefunded: false };
  }

  return async function handleRequest(
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', 'http://localhost');
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    try {
      // ── GET /health ───────────────────────────────────────────────────────
      if (method === 'GET' && pathname === '/health') {
        const dbOk = await deps.store.healthCheck();
        sendJson(res, dbOk ? 200 : 503, {
          ok: dbOk,
          service: 'resonance-credits-api',
          zeroUserStorage: true,
        });
        return;
      }

      // ── POST /api/credits/redeem ──────────────────────────────────────────
      if (method === 'POST' && pathname === '/api/credits/redeem') {
        const rl = redeemLimiter.check(getClientIp(req));
        if (!rl.allowed) {
          throw new HttpError(429, 'Too many requests; please try again shortly.', rl.retryAfterSec);
        }

        const body = await readJsonBody(req);
        const platform = body.platform as IapPlatform;
        const productId = typeof body.productId === 'string' ? body.productId.trim() : '';
        const transactionId =
          typeof body.transactionId === 'string' ? body.transactionId.trim() : undefined;
        const purchaseToken =
          typeof body.purchaseToken === 'string' ? body.purchaseToken.trim() : undefined;
        const existingWalletId =
          typeof body.existingWalletId === 'string' && body.existingWalletId.trim()
            ? body.existingWalletId.trim()
            : null;
        const walletAuthToken =
          typeof body.walletAuthToken === 'string' && body.walletAuthToken.trim()
            ? body.walletAuthToken.trim()
            : null;

        if ((platform !== 'ios' && platform !== 'android') || !productId) {
          throw new HttpError(400, 'platform (ios|android) and productId are required');
        }

        const verified = await deps.iapVerifier.verifyConsumablePurchase({
          platform,
          productId,
          transactionId,
          purchaseToken,
        });

        // Strict idempotency: never double-credit an already processed store transaction
        const priorTx = await deps.store.findTransactionByStoreId(
          verified.storeTransactionId
        );
        if (priorTx) {
          sendJson(res, 200, {
            ok: true,
            alreadyProcessed: true,
            walletId: priorTx.walletId,
            creditsGranted: priorTx.creditsGranted,
          });
          return;
        }

        // Branch A: Top-up existing anonymous wallet
        if (existingWalletId) {
          if (!walletAuthToken) {
            throw new HttpError(401, 'walletAuthToken is required to top up an existing wallet');
          }
          const wallet = await deps.store.findWalletById(existingWalletId);
          if (!wallet) {
            throw new HttpError(404, 'Wallet not found');
          }
          if (!timingSafeHashEquals(sha256Hex(walletAuthToken), wallet.walletAuthHash)) {
            throw new HttpError(403, 'Invalid walletAuthToken');
          }

          const currentKey = await deps.provisioner.getKey(wallet.openrouterKeyHash);
          const nextLimitUsd = Number(
            (currentKey.limit + verified.pack.rawOpenRouterUsd).toFixed(4)
          );
          const updatedKey = await deps.provisioner.updateKeyLimit(
            wallet.openrouterKeyHash,
            nextLimitUsd
          );

          const { wallet: updatedWallet } = await deps.store.recordTopUpTransaction({
            walletId: wallet.id,
            platform: verified.platform,
            storeTransactionId: verified.storeTransactionId,
            productId: verified.pack.storeProductId,
            creditsGranted: verified.pack.credits,
            rawUsdGranted: verified.pack.rawOpenRouterUsd,
          });

          sendJson(res, 200, {
            ok: true,
            mode: 'top_up',
            walletId: updatedWallet.id,
            creditsGranted: verified.pack.credits,
            totalCreditsPurchased: updatedWallet.totalCreditsGranted,
            remainingCredits: Math.round(rawUsdToCredits(updatedKey.limitRemaining)),
          });
          return;
        }

        // Branch B: First purchase — mint a new hard-capped OpenRouter sub-key
        const walletAuth = generateWalletAuthToken();
        const recoveryPass = generateRecoveryPass();
        const keyLabel = `res_w_${sha256Hex(verified.storeTransactionId).slice(0, 10)}`;

        const created = await deps.provisioner.createKey({
          name: keyLabel,
          limitUsd: verified.pack.rawOpenRouterUsd,
        });

        const { wallet } = await deps.store.createWalletWithTransaction({
          openrouterKeyHash: created.details.hash,
          walletAuthHash: sha256Hex(walletAuth),
          recoveryCodeHash: sha256Hex(recoveryPass),
          platform: verified.platform,
          storeTransactionId: verified.storeTransactionId,
          productId: verified.pack.storeProductId,
          creditsGranted: verified.pack.credits,
          rawUsdGranted: verified.pack.rawOpenRouterUsd,
        });

        // Plaintext `openrouterKey`, `walletAuthToken`, and `recoveryPass` are returned ONCE
        sendJson(res, 200, {
          ok: true,
          mode: 'new_wallet',
          walletId: wallet.id,
          openrouterKey: created.key,
          walletAuthToken: walletAuth,
          recoveryPass,
          creditsGranted: verified.pack.credits,
          totalCreditsPurchased: wallet.totalCreditsGranted,
          remainingCredits: verified.pack.credits,
        });
        return;
      }

      // ── POST /api/credits/recover ─────────────────────────────────────────
      if (method === 'POST' && pathname === '/api/credits/recover') {
        const rl = recoverLimiter.check(getClientIp(req));
        if (!rl.allowed) {
          throw new HttpError(
            429,
            'Too many recovery attempts. Please wait before trying again.',
            rl.retryAfterSec
          );
        }

        const body = await readJsonBody(req);
        const rawCode =
          typeof body.recoveryPass === 'string'
            ? body.recoveryPass
            : typeof body.recoveryCode === 'string'
              ? body.recoveryCode
              : '';
        const normalized = normalizeRecoveryPass(rawCode);
        if (!normalized) {
          throw new HttpError(400, 'Invalid Recovery Pass format (expected RES-XXXX-XXXX-XXXX-XXXX)');
        }

        const wallet = await deps.store.findWalletByRecoveryHash(sha256Hex(normalized));
        if (!wallet) {
          throw new HttpError(404, 'Recovery Pass not recognized');
        }

        // 1. Read exact remaining balance & disable the old key BEFORE minting replacement
        const oldKey = await deps.provisioner.getKey(wallet.openrouterKeyHash);
        const remainingUsd = Math.max(0, Number(oldKey.limitRemaining.toFixed(4)));
        await deps.provisioner.disableKey(wallet.openrouterKeyHash);

        // 2. Mint fresh capped key carrying exact remaining balance
        const newWalletAuth = generateWalletAuthToken();
        const newRecoveryPass = generateRecoveryPass();
        const rotated = await deps.provisioner.createKey({
          name: `res_w_${wallet.id.slice(0, 8)}_rot`,
          limitUsd: remainingUsd,
        });

        await deps.store.rotateWalletCredentials({
          walletId: wallet.id,
          newOpenrouterKeyHash: rotated.details.hash,
          newWalletAuthHash: sha256Hex(newWalletAuth),
          newRecoveryCodeHash: sha256Hex(newRecoveryPass),
        });

        sendJson(res, 200, {
          ok: true,
          walletId: wallet.id,
          openrouterKey: rotated.key,
          walletAuthToken: newWalletAuth,
          recoveryPass: newRecoveryPass,
          totalCreditsPurchased: wallet.totalCreditsGranted,
          remainingCredits: Math.round(rawUsdToCredits(remainingUsd)),
        });
        return;
      }

      // ── POST /api/credits/webhooks/apple ──────────────────────────────────
      if (method === 'POST' && pathname === '/api/credits/webhooks/apple') {
        const body = await readJsonBody(req);
        const signedPayload =
          typeof body.signedPayload === 'string' ? body.signedPayload.trim() : '';
        if (!signedPayload) {
          throw new HttpError(400, 'Missing signedPayload');
        }

        const parsed = deps.iapVerifier.verifyAppleNotificationJws(signedPayload);
        if (
          (parsed.notificationType === 'REFUND' || parsed.notificationType === 'REVOKE') &&
          parsed.transactionId
        ) {
          const result = await applyRefundForStoreTx(`ios:${parsed.transactionId}`);
          sendJson(res, 200, { ok: true, ...result });
          return;
        }

        sendJson(res, 200, { ok: true, ignored: parsed.notificationType });
        return;
      }

      // ── POST /api/credits/webhooks/google ─────────────────────────────────
      if (method === 'POST' && pathname === '/api/credits/webhooks/google') {
        if (deps.googleWebhookSecret) {
          const provided =
            (req.headers['x-resonance-webhook-secret'] as string | undefined)?.trim() ??
            url.searchParams.get('secret') ??
            '';
          if (
            !provided ||
            !timingSafeHashEquals(
              sha256Hex(provided),
              sha256Hex(deps.googleWebhookSecret)
            )
          ) {
            throw new HttpError(401, 'Invalid webhook secret');
          }
        }

        const body = await readJsonBody(req);
        // Supports direct `{ orderId }` or Google Cloud Pub/Sub `{ message: { data: base64 } }`
        let orderId = typeof body.orderId === 'string' ? body.orderId.trim() : '';
        if (!orderId && body.message && typeof body.message === 'object') {
          const msgData = (body.message as { data?: string }).data;
          if (typeof msgData === 'string' && msgData) {
            try {
              const decoded = JSON.parse(
                Buffer.from(msgData, 'base64').toString('utf8')
              ) as { voidedPurchaseNotification?: { orderId?: string }; orderId?: string };
              orderId =
                decoded.voidedPurchaseNotification?.orderId?.trim() ||
                decoded.orderId?.trim() ||
                '';
            } catch {
              // ignore non-JSON Pub/Sub payloads
            }
          }
        }

        if (orderId) {
          const result = await applyRefundForStoreTx(`android:${orderId}`);
          sendJson(res, 200, { ok: true, ...result });
          return;
        }

        sendJson(res, 200, { ok: true, ignored: true });
        return;
      }

      // ── POST /api/v1/chat/completions | /api/v1/decisions (strict-ZDR proxy) ─
      if (method === 'POST' && pathname.startsWith('/api/v1/')) {
        if (!isAllowedOpenRouterProxyPath(pathname)) {
          throw new HttpError(403, `OpenRouter proxy path not allowed: ${pathname}`);
        }
        const authHeader =
          typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : '';
        const match = authHeader.match(/^Bearer\s+(.+)$/i);
        const apiKey = match?.[1]?.trim() ?? '';
        if (!apiKey) {
          throw new HttpError(401, 'Missing Bearer OpenRouter API key');
        }

        const body = await readJsonBody(req, MAX_PROXY_BODY_BYTES);
        const proxied = await proxyOpenRouterRequest({
          path: pathname,
          apiKey,
          body,
          fetchImpl: deps.proxyFetch,
        });
        sendJson(res, proxied.status, proxied.body);
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      if (err instanceof HttpError) {
        sendJson(
          res,
          err.status,
          { error: err.message },
          err.retryAfterSec ? { 'Retry-After': String(err.retryAfterSec) } : undefined
        );
        return;
      }
      const message = err instanceof Error ? err.message : 'Internal server error';
      console.error('[credits-api] Error:', message);
      sendJson(res, 500, { error: message });
    }
  };
}
