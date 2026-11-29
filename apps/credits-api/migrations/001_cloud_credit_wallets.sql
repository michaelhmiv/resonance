-- Resonance Cloud Credits — Zero-Storage Provisioning Schema (Railway PostgreSQL)
--
-- Strict privacy invariant:
--   This database NEVER stores journal text, highlights, notes, audio, photos,
--   prompts, emails, names, or plaintext OpenRouter API keys.
--   It stores only anonymous opaque wallet IDs, SHA-256 credential hashes,
--   OpenRouter key hashes, and store transaction IDs for IAP idempotency.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS credit_wallets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  openrouter_key_hash text NOT NULL UNIQUE,
  wallet_auth_hash text NOT NULL,
  recovery_code_hash text NOT NULL UNIQUE,
  total_credits_granted integer NOT NULL DEFAULT 0,
  total_raw_usd_granted numeric(10,4) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'rotated')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS credit_iap_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_id uuid NOT NULL REFERENCES credit_wallets(id) ON DELETE RESTRICT,
  platform text NOT NULL CHECK (platform IN ('ios', 'android')),
  store_transaction_id text NOT NULL UNIQUE,
  product_id text NOT NULL,
  credits_granted integer NOT NULL,
  raw_usd_granted numeric(10,4) NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT now(),
  refunded_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_credit_iap_tx_wallet
  ON credit_iap_transactions (wallet_id, verified_at DESC);
