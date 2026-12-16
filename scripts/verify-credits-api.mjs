#!/usr/bin/env node
/**
 * End-to-End Integration Verification for `@resonance/credits-api` (Railway Service)
 *
 * Builds the exact CommonJS output via `npm run build --workspace=@resonance/credits-api`,
 * starts a real local HTTP server using `createCreditsRequestHandler`, and exercises:
 *   1. GET /health
 *   2. First purchase (iOS 500 credits) -> mints hard-capped OpenRouter key ($2.75),
 *      returns plaintext key + Recovery Pass ONCE, stores ONLY hashes in DB
 *   3. Idempotent replay of the same store transaction -> never double-credits
 *   4. Authenticated top-up (Android 1,000 credits) -> PATCHes limit (+$5.50 = $8.25)
 *   5. Rejected top-up with invalid walletAuthToken (HTTP 403)
 *   6. Recovery Pass rotation after simulated spend -> disables old key, mints fresh
 *      key with exact remaining balance, invalidates old Recovery Pass
 *   7. Apple REFUND & Google Pub/Sub voided-purchase webhooks -> clamps key limit
 *      and ignores duplicate refund replays
 *   8. Strict IP rate limiting on /api/credits/recover (HTTP 429 + Retry-After)
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);

// Ensure compiled CommonJS artifacts are fresh
execFileSync('npm', ['run', 'build', '--workspace=@resonance/credits-api'], {
  stdio: 'pipe',
});

const distBase = path.resolve('apps/credits-api/dist/apps/credits-api/src');
const coreBase = path.resolve('apps/credits-api/dist/packages/core/src');
const { createCreditsRequestHandler } = require(path.join(distBase, 'app.js'));
const { InMemoryCreditsStore } = require(path.join(distBase, 'db.js'));
const { SlidingWindowRateLimiter } = require(path.join(distBase, 'ratelimit.js'));
const { getCreditPackByProductId } = require(path.join(coreBase, 'cloud-credits.js'));

// Realistic mock OpenRouter Management API tracking key limits, usage, and disabled status
class MockOpenRouterProvisioner {
  constructor() {
    this.seq = 0;
    this.keys = new Map();
  }

  async createKey({ name, limitUsd }) {
    this.seq += 1;
    const hash = `or_hash_${this.seq}`;
    const plaintextKey = `sk-or-v1-provisioned-secret-${this.seq}`;
    const record = {
      hash,
      name,
      limit: Number(limitUsd.toFixed(4)),
      usage: 0,
      limitRemaining: Number(limitUsd.toFixed(4)),
      disabled: false,
    };
    this.keys.set(hash, record);
    return { key: plaintextKey, details: { ...record } };
  }

  async getKey(hash) {
    const rec = this.keys.get(hash);
    if (!rec) throw new Error(`Key not found: ${hash}`);
    return {
      ...rec,
      limitRemaining: Math.max(0, Number((rec.limit - rec.usage).toFixed(4))),
    };
  }

  async updateKeyLimit(hash, newLimitUsd) {
    const rec = this.keys.get(hash);
    if (!rec) throw new Error(`Key not found: ${hash}`);
    rec.limit = Number(newLimitUsd.toFixed(4));
    rec.disabled = false;
    rec.limitRemaining = Math.max(0, Number((rec.limit - rec.usage).toFixed(4)));
    return { ...rec };
  }

  async disableKey(hash) {
    const rec = this.keys.get(hash);
    if (!rec) throw new Error(`Key not found: ${hash}`);
    rec.disabled = true;
  }

  simulateSpend(hash, usd) {
    const rec = this.keys.get(hash);
    rec.usage = Number((rec.usage + usd).toFixed(4));
    rec.limitRemaining = Math.max(0, Number((rec.limit - rec.usage).toFixed(4)));
  }
}

const mockIapVerifier = {
  async verifyConsumablePurchase(input) {
    const pack = getCreditPackByProductId(input.productId);
    if (!pack) throw new Error(`Unknown pack: ${input.productId}`);
    const txId =
      input.platform === 'ios'
        ? `ios:${input.transactionId}`
        : `android:${input.purchaseToken}`;
    return {
      platform: input.platform,
      storeTransactionId: txId,
      pack,
      environment: 'sandbox',
    };
  },
  verifyAppleNotificationJws(signedPayload) {
    // Test payload format: "REFUND:<txId>"
    const [notificationType, transactionId] = signedPayload.split(':');
    return { notificationType, transactionId: transactionId ?? null };
  },
};

const proxiedCalls = [];
const mockProxyFetch = async (url, init) => {
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  proxiedCalls.push({ url: String(url), headers: init?.headers, body });
  return new Response(
    JSON.stringify({
      ok: true,
      proxiedUrl: String(url),
      answers: { has_spiritual_need: { noul: 0.88 } },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
};

const store = new InMemoryCreditsStore();
const provisioner = new MockOpenRouterProvisioner();
const handler = createCreditsRequestHandler({
  store,
  provisioner,
  iapVerifier: mockIapVerifier,
  googleWebhookSecret: 'test-google-secret',
  recoverLimiter: new SlidingWindowRateLimiter(3, 60_000),
  proxyFetch: mockProxyFetch,
});

const server = createServer((req, res) => {
  void handler(req, res);
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}`;

async function jsonReq(method, pathname, body, headers = {}) {
  const resp = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await resp.json();
  return { status: resp.status, headers: resp.headers, data };
}

try {
  // 1. Health check
  const health = await jsonReq('GET', '/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.ok, true);
  assert.equal(health.data.zeroUserStorage, true);

  // 2. First iOS purchase (500 credits / $2.75 raw OR cap)
  const first = await jsonReq('POST', '/api/credits/redeem', {
    platform: 'ios',
    productId: 'resonance_credits_500',
    transactionId: '2000001001',
  });
  assert.equal(first.status, 200);
  assert.equal(first.data.mode, 'new_wallet');
  assert.equal(first.data.creditsGranted, 500);
  assert.ok(first.data.openrouterKey.startsWith('sk-or-v1-'));
  assert.match(first.data.recoveryPass, /^RES-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

  // Verify strict zero-plaintext-storage invariant in DB
  const savedWallet = await store.findWalletById(first.data.walletId);
  assert.ok(savedWallet);
  const serializedDb = JSON.stringify(savedWallet);
  assert.ok(!serializedDb.includes(first.data.openrouterKey), 'Plaintext OR key leaked to DB!');
  assert.ok(!serializedDb.includes(first.data.recoveryPass), 'Plaintext Recovery Pass leaked to DB!');
  assert.ok(!serializedDb.includes(first.data.walletAuthToken), 'Plaintext walletAuthToken leaked to DB!');

  const key1Hash = savedWallet.openrouterKeyHash;
  assert.equal((await provisioner.getKey(key1Hash)).limit, 2.75);

  // 3. Idempotency replay of the exact same transaction -> never double-credits
  const replay = await jsonReq('POST', '/api/credits/redeem', {
    platform: 'ios',
    productId: 'resonance_credits_500',
    transactionId: '2000001001',
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.data.alreadyProcessed, true);
  assert.equal((await provisioner.getKey(key1Hash)).limit, 2.75);
  assert.equal(provisioner.keys.size, 1);

  // 4. Reject top-up with wrong walletAuthToken
  const badAuth = await jsonReq('POST', '/api/credits/redeem', {
    platform: 'android',
    productId: 'resonance_credits_1000',
    purchaseToken: 'GPA.1111-2222-3333',
    existingWalletId: first.data.walletId,
    walletAuthToken: 'rw_wrong_token',
  });
  assert.equal(badAuth.status, 403);

  // 5. Valid top-up (+1,000 credits / +$5.50 raw OR cap -> total $8.25)
  const topUp = await jsonReq('POST', '/api/credits/redeem', {
    platform: 'android',
    productId: 'resonance_credits_1000',
    purchaseToken: 'GPA.1111-2222-3333',
    existingWalletId: first.data.walletId,
    walletAuthToken: first.data.walletAuthToken,
  });
  assert.equal(topUp.status, 200);
  assert.equal(topUp.data.mode, 'top_up');
  assert.equal(topUp.data.totalCreditsPurchased, 1500);
  assert.equal((await provisioner.getKey(key1Hash)).limit, 8.25);
  assert.equal(provisioner.keys.size, 1);

  // 6. Simulate $2.00 spend ($6.25 remaining), then recover on a new device with lowercase/no-dashes pass
  provisioner.simulateSpend(key1Hash, 2.0);
  const messyPass = first.data.recoveryPass.toLowerCase().replace(/-/g, ' ');
  const recovered = await jsonReq('POST', '/api/credits/recover', {
    recoveryPass: messyPass,
  });
  assert.equal(recovered.status, 200);
  assert.equal(recovered.data.walletId, first.data.walletId);
  assert.notEqual(recovered.data.openrouterKey, first.data.openrouterKey);
  assert.notEqual(recovered.data.recoveryPass, first.data.recoveryPass);

  // Old key must be disabled; new key must carry exact $6.25 remaining limit
  assert.equal((await provisioner.getKey(key1Hash)).disabled, true);
  const rotatedWallet = await store.findWalletById(first.data.walletId);
  const key2Hash = rotatedWallet.openrouterKeyHash;
  assert.notEqual(key2Hash, key1Hash);
  assert.equal((await provisioner.getKey(key2Hash)).limit, 6.25);

  // Re-using old Recovery Pass must fail (404)
  const staleRecover = await jsonReq('POST', '/api/credits/recover', {
    recoveryPass: first.data.recoveryPass,
  });
  assert.equal(staleRecover.status, 404);

  // 7. Apple REFUND webhook for the $2.75 starter pack -> reduces key2 limit from $6.25 to $3.50
  const appleRefund = await jsonReq('POST', '/api/credits/webhooks/apple', {
    signedPayload: 'REFUND:2000001001',
  });
  assert.equal(appleRefund.status, 200);
  assert.equal(appleRefund.data.handled, true);
  assert.equal(appleRefund.data.alreadyRefunded, false);
  assert.equal((await provisioner.getKey(key2Hash)).limit, 3.5);

  // Duplicate Apple refund webhook is safely ignored
  const dupAppleRefund = await jsonReq('POST', '/api/credits/webhooks/apple', {
    signedPayload: 'REFUND:2000001001',
  });
  assert.equal(dupAppleRefund.status, 200);
  assert.equal(dupAppleRefund.data.alreadyRefunded, true);
  assert.equal((await provisioner.getKey(key2Hash)).limit, 3.5);

  // Google Pub/Sub refund webhook requires secret; valid secret clamps remaining limit to 0 and disables key
  const unauthGoogle = await jsonReq('POST', '/api/credits/webhooks/google', {
    orderId: 'GPA.1111-2222-3333',
  });
  assert.equal(unauthGoogle.status, 401);

  const pubSubData = Buffer.from(
    JSON.stringify({ voidedPurchaseNotification: { orderId: 'GPA.1111-2222-3333' } }),
    'utf8'
  ).toString('base64');
  const googleRefund = await jsonReq(
    'POST',
    '/api/credits/webhooks/google',
    { message: { data: pubSubData } },
    { 'x-resonance-webhook-secret': 'test-google-secret' }
  );
  assert.equal(googleRefund.status, 200);
  assert.equal(googleRefund.data.handled, true);
  const keyAfterFullRefund = await provisioner.getKey(key2Hash);
  assert.equal(keyAfterFullRefund.limit, 0);
  assert.equal(keyAfterFullRefund.disabled, true);

  // 8. Rate limiter on /api/credits/recover (limit = 3; 2 already used above -> 3rd passes, 4th returns 429)
  await jsonReq('POST', '/api/credits/recover', { recoveryPass: 'RES-2222-2222-2222-2222' });
  const throttled = await jsonReq('POST', '/api/credits/recover', {
    recoveryPass: 'RES-3333-3333-3333-3333',
  });
  assert.equal(throttled.status, 429);
  assert.ok(throttled.headers.get('retry-after'));

  // 9. Managed Credits OpenRouter proxy: allow /api/v1/decisions & /api/v1/chat/completions with strict ZDR
  const unauthProxy = await jsonReq('POST', '/api/v1/decisions', { model: 'google/gemini-decision-2' });
  assert.equal(unauthProxy.status, 401);

  const blockedProxy = await jsonReq(
    'POST',
    '/api/v1/embeddings',
    { model: 'google/gemini-embedding-2', input: 'test' },
    { Authorization: 'Bearer sk-or-v1-test-key' }
  );
  assert.equal(blockedProxy.status, 403);

  const decisionProxy = await jsonReq(
    'POST',
    '/api/v1/decisions',
    {
      model: 'google/gemini-decision-2',
      state: [{ type: 'text', text: 'test' }],
      questions: { has_spiritual_need: { type: 'noul', instructions: 'test' } },
      // Attempt to weaken ZDR — proxy must overwrite with strict ZDR
      provider: { data_collection: 'allow', zdr: false },
    },
    { Authorization: 'Bearer sk-or-v1-test-key' }
  );
  assert.equal(decisionProxy.status, 200);
  assert.equal(decisionProxy.data.answers.has_spiritual_need.noul, 0.88);
  assert.equal(proxiedCalls.length, 1);
  assert.equal(proxiedCalls[0].url, 'https://openrouter.ai/api/v1/decisions');
  assert.deepEqual(proxiedCalls[0].body.provider, { data_collection: 'deny', zdr: true });

  const chatProxy = await jsonReq(
    'POST',
    '/api/v1/chat/completions',
    {
      model: '~deepseek/deepseek-flash-latest',
      reasoning: { enabled: false },
      messages: [{ role: 'user', content: 'hello' }],
    },
    { Authorization: 'Bearer sk-or-v1-test-key' }
  );
  assert.equal(chatProxy.status, 200);
  assert.equal(proxiedCalls.length, 2);
  assert.equal(proxiedCalls[1].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.deepEqual(proxiedCalls[1].body.provider, { data_collection: 'deny', zdr: true });

  console.log('✓ Resonance Credits Railway API integration tests passed (9/9 suites green)');
} finally {
  server.close();
}
