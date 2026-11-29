# Resonance Credits API (`@resonance/credits-api`)

Zero-storage provisioning service deployed on **Railway** + **Railway PostgreSQL**.

## Strict Privacy Boundary

This service **never** receives, processes, logs, or stores journal entries, highlights, notes, audio, photos, prompts, email addresses, or plaintext OpenRouter API keys.

It only handles:
1. Cryptographic App Store / Google Play consumable IAP receipt verification.
2. Minting / topping up hard-capped OpenRouter sub-keys via OpenRouter's Management API.
3. Rotating keys via an anonymous **Recovery Pass** (`RES-XXXX-XXXX-XXXX`) when a user switches phones or reinstalls.
4. Handling Apple / Google refund webhooks to clamp refunded credit limits.

Once a key is provisioned, the Resonance mobile app talks **directly** to OpenRouter (`data_collection: "deny"`, `zdr: true`).

## Endpoints

- `GET /health` — Railway healthcheck + Postgres connectivity check
- `POST /api/credits/redeem` — Verify iOS/Android consumable IAP and mint or top up a capped OpenRouter key
- `POST /api/credits/recover` — Rotate a wallet's OpenRouter key to a fresh key carrying the exact `limit_remaining`
- `POST /api/credits/webhooks/apple` — App Store Server Notifications V2 (`REFUND` / `REVOKE`)
- `POST /api/credits/webhooks/google` — Google Play voided purchase / RTDN webhook

## Deploying on Railway

1. Create a new Railway project and add a **PostgreSQL** service (automatically injects `DATABASE_URL`).
2. Add a new service pointing at this repo with `railway.json` config path `apps/credits-api/railway.json` (build context = repo root).
3. Set environment variables from `.env.example`:
   - `OPENROUTER_MANAGEMENT_API_KEY` (workspace-scoped read/write key from OpenRouter)
   - Apple App Store Server API v2 credentials (`APPLE_ISSUER_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`, `APPLE_BUNDLE_ID`)
   - Google Play Developer API credentials (`GOOGLE_SERVICE_ACCOUNT_JSON`, `GOOGLE_PACKAGE_NAME`, `GOOGLE_WEBHOOK_SECRET`)
4. On startup, the service automatically applies `migrations/001_cloud_credit_wallets.sql` and listens on `$PORT`.
5. Set `EXPO_PUBLIC_CREDITS_API_URL=https://<your-railway-domain>` in `apps/mobile`.
