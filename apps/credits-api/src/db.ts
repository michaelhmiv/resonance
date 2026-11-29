/**
 * PostgreSQL persistence layer for Railway (`DATABASE_URL`) + InMemoryCreditsStore
 * for zero-dependency automated tests.
 *
 * Privacy invariant: stores ONLY anonymous wallet UUIDs, SHA-256 credential hashes,
 * OpenRouter key hashes, and IAP transaction IDs. Never stores plaintext keys or user data.
 */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import type { IapPlatform } from './iap-verifier';

export interface CreditWalletRow {
  id: string;
  openrouterKeyHash: string;
  walletAuthHash: string;
  recoveryCodeHash: string;
  totalCreditsGranted: number;
  totalRawUsdGranted: number;
  status: 'active' | 'suspended' | 'rotated';
  createdAt: string;
  updatedAt: string;
}

export interface CreditTransactionRow {
  id: string;
  walletId: string;
  platform: IapPlatform;
  storeTransactionId: string;
  productId: string;
  creditsGranted: number;
  rawUsdGranted: number;
  verifiedAt: string;
  refundedAt: string | null;
}

export interface CreditsStore {
  healthCheck(): Promise<boolean>;
  findTransactionByStoreId(storeTransactionId: string): Promise<CreditTransactionRow | null>;
  findWalletById(walletId: string): Promise<CreditWalletRow | null>;
  findWalletByRecoveryHash(recoveryCodeHash: string): Promise<CreditWalletRow | null>;
  createWalletWithTransaction(params: {
    openrouterKeyHash: string;
    walletAuthHash: string;
    recoveryCodeHash: string;
    platform: IapPlatform;
    storeTransactionId: string;
    productId: string;
    creditsGranted: number;
    rawUsdGranted: number;
  }): Promise<{ wallet: CreditWalletRow; transaction: CreditTransactionRow }>;
  recordTopUpTransaction(params: {
    walletId: string;
    platform: IapPlatform;
    storeTransactionId: string;
    productId: string;
    creditsGranted: number;
    rawUsdGranted: number;
  }): Promise<{ wallet: CreditWalletRow; transaction: CreditTransactionRow }>;
  rotateWalletCredentials(params: {
    walletId: string;
    newOpenrouterKeyHash: string;
    newWalletAuthHash: string;
    newRecoveryCodeHash: string;
  }): Promise<CreditWalletRow>;
  markTransactionRefunded(storeTransactionId: string): Promise<CreditTransactionRow | null>;
  close(): Promise<void>;
}

export class PostgresCreditsStore implements CreditsStore {
  private readonly pool: Pool;

  constructor(databaseUrl: string) {
    this.pool = new Pool({
      connectionString: databaseUrl,
      max: 10,
      idleTimeoutMillis: 30_000,
    });
  }

  async runMigrations(migrationsDir?: string): Promise<void> {
    const dir = migrationsDir ?? path.resolve(process.cwd(), 'migrations');
    if (!fs.existsSync(dir)) return;
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    for (const file of files) {
      const sql = fs.readFileSync(path.join(dir, file), 'utf8');
      await this.pool.query(sql);
    }
  }

  async healthCheck(): Promise<boolean> {
    const res = await this.pool.query('SELECT 1 AS ok');
    return res.rowCount === 1;
  }

  async findTransactionByStoreId(
    storeTransactionId: string
  ): Promise<CreditTransactionRow | null> {
    const res = await this.pool.query(
      `SELECT id, wallet_id, platform, store_transaction_id, product_id,
              credits_granted, raw_usd_granted, verified_at, refunded_at
       FROM credit_iap_transactions
       WHERE store_transaction_id = $1`,
      [storeTransactionId]
    );
    return res.rows[0] ? mapTxRow(res.rows[0]) : null;
  }

  async findWalletById(walletId: string): Promise<CreditWalletRow | null> {
    const res = await this.pool.query(
      `SELECT id, openrouter_key_hash, wallet_auth_hash, recovery_code_hash,
              total_credits_granted, total_raw_usd_granted, status, created_at, updated_at
       FROM credit_wallets
       WHERE id = $1`,
      [walletId]
    );
    return res.rows[0] ? mapWalletRow(res.rows[0]) : null;
  }

  async findWalletByRecoveryHash(
    recoveryCodeHash: string
  ): Promise<CreditWalletRow | null> {
    const res = await this.pool.query(
      `SELECT id, openrouter_key_hash, wallet_auth_hash, recovery_code_hash,
              total_credits_granted, total_raw_usd_granted, status, created_at, updated_at
       FROM credit_wallets
       WHERE recovery_code_hash = $1`,
      [recoveryCodeHash]
    );
    return res.rows[0] ? mapWalletRow(res.rows[0]) : null;
  }

  async createWalletWithTransaction(params: {
    openrouterKeyHash: string;
    walletAuthHash: string;
    recoveryCodeHash: string;
    platform: IapPlatform;
    storeTransactionId: string;
    productId: string;
    creditsGranted: number;
    rawUsdGranted: number;
  }): Promise<{ wallet: CreditWalletRow; transaction: CreditTransactionRow }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const wRes = await client.query(
        `INSERT INTO credit_wallets
           (openrouter_key_hash, wallet_auth_hash, recovery_code_hash, total_credits_granted, total_raw_usd_granted)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, openrouter_key_hash, wallet_auth_hash, recovery_code_hash,
                   total_credits_granted, total_raw_usd_granted, status, created_at, updated_at`,
        [
          params.openrouterKeyHash,
          params.walletAuthHash,
          params.recoveryCodeHash,
          params.creditsGranted,
          params.rawUsdGranted,
        ]
      );
      const wallet = mapWalletRow(wRes.rows[0]);

      const txRes = await client.query(
        `INSERT INTO credit_iap_transactions
           (wallet_id, platform, store_transaction_id, product_id, credits_granted, raw_usd_granted)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, wallet_id, platform, store_transaction_id, product_id,
                   credits_granted, raw_usd_granted, verified_at, refunded_at`,
        [
          wallet.id,
          params.platform,
          params.storeTransactionId,
          params.productId,
          params.creditsGranted,
          params.rawUsdGranted,
        ]
      );
      await client.query('COMMIT');
      return { wallet, transaction: mapTxRow(txRes.rows[0]) };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async recordTopUpTransaction(params: {
    walletId: string;
    platform: IapPlatform;
    storeTransactionId: string;
    productId: string;
    creditsGranted: number;
    rawUsdGranted: number;
  }): Promise<{ wallet: CreditWalletRow; transaction: CreditTransactionRow }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const txRes = await client.query(
        `INSERT INTO credit_iap_transactions
           (wallet_id, platform, store_transaction_id, product_id, credits_granted, raw_usd_granted)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, wallet_id, platform, store_transaction_id, product_id,
                   credits_granted, raw_usd_granted, verified_at, refunded_at`,
        [
          params.walletId,
          params.platform,
          params.storeTransactionId,
          params.productId,
          params.creditsGranted,
          params.rawUsdGranted,
        ]
      );

      const wRes = await client.query(
        `UPDATE credit_wallets
         SET total_credits_granted = total_credits_granted + $2,
             total_raw_usd_granted = total_raw_usd_granted + $3,
             updated_at = now()
         WHERE id = $1
         RETURNING id, openrouter_key_hash, wallet_auth_hash, recovery_code_hash,
                   total_credits_granted, total_raw_usd_granted, status, created_at, updated_at`,
        [params.walletId, params.creditsGranted, params.rawUsdGranted]
      );
      await client.query('COMMIT');
      return { wallet: mapWalletRow(wRes.rows[0]), transaction: mapTxRow(txRes.rows[0]) };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async rotateWalletCredentials(params: {
    walletId: string;
    newOpenrouterKeyHash: string;
    newWalletAuthHash: string;
    newRecoveryCodeHash: string;
  }): Promise<CreditWalletRow> {
    const res = await this.pool.query(
      `UPDATE credit_wallets
       SET openrouter_key_hash = $2,
           wallet_auth_hash = $3,
           recovery_code_hash = $4,
           status = 'active',
           updated_at = now()
       WHERE id = $1
       RETURNING id, openrouter_key_hash, wallet_auth_hash, recovery_code_hash,
                 total_credits_granted, total_raw_usd_granted, status, created_at, updated_at`,
      [
        params.walletId,
        params.newOpenrouterKeyHash,
        params.newWalletAuthHash,
        params.newRecoveryCodeHash,
      ]
    );
    if (!res.rows[0]) throw new Error('Wallet not found during rotation');
    return mapWalletRow(res.rows[0]);
  }

  async markTransactionRefunded(
    storeTransactionId: string
  ): Promise<CreditTransactionRow | null> {
    const res = await this.pool.query(
      `UPDATE credit_iap_transactions
       SET refunded_at = COALESCE(refunded_at, now())
       WHERE store_transaction_id = $1
       RETURNING id, wallet_id, platform, store_transaction_id, product_id,
                 credits_granted, raw_usd_granted, verified_at, refunded_at`,
      [storeTransactionId]
    );
    return res.rows[0] ? mapTxRow(res.rows[0]) : null;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

function mapWalletRow(r: Record<string, unknown>): CreditWalletRow {
  return {
    id: String(r.id),
    openrouterKeyHash: String(r.openrouter_key_hash),
    walletAuthHash: String(r.wallet_auth_hash),
    recoveryCodeHash: String(r.recovery_code_hash),
    totalCreditsGranted: Number(r.total_credits_granted),
    totalRawUsdGranted: Number(r.total_raw_usd_granted),
    status: r.status as CreditWalletRow['status'],
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

function mapTxRow(r: Record<string, unknown>): CreditTransactionRow {
  return {
    id: String(r.id),
    walletId: String(r.wallet_id),
    platform: r.platform as IapPlatform,
    storeTransactionId: String(r.store_transaction_id),
    productId: String(r.product_id),
    creditsGranted: Number(r.credits_granted),
    rawUsdGranted: Number(r.raw_usd_granted),
    verifiedAt: String(r.verified_at),
    refundedAt: r.refunded_at ? String(r.refunded_at) : null,
  };
}

/** Deterministic in-memory CreditsStore used by automated unit/integration tests. */
export class InMemoryCreditsStore implements CreditsStore {
  readonly wallets = new Map<string, CreditWalletRow>();
  readonly transactions = new Map<string, CreditTransactionRow>();

  async healthCheck(): Promise<boolean> {
    return true;
  }

  async findTransactionByStoreId(
    storeTransactionId: string
  ): Promise<CreditTransactionRow | null> {
    return this.transactions.get(storeTransactionId) ?? null;
  }

  async findWalletById(walletId: string): Promise<CreditWalletRow | null> {
    return this.wallets.get(walletId) ?? null;
  }

  async findWalletByRecoveryHash(
    recoveryCodeHash: string
  ): Promise<CreditWalletRow | null> {
    for (const w of this.wallets.values()) {
      if (w.recoveryCodeHash === recoveryCodeHash) return w;
    }
    return null;
  }

  async createWalletWithTransaction(params: {
    openrouterKeyHash: string;
    walletAuthHash: string;
    recoveryCodeHash: string;
    platform: IapPlatform;
    storeTransactionId: string;
    productId: string;
    creditsGranted: number;
    rawUsdGranted: number;
  }): Promise<{ wallet: CreditWalletRow; transaction: CreditTransactionRow }> {
    if (this.transactions.has(params.storeTransactionId)) {
      throw new Error(`Duplicate storeTransactionId: ${params.storeTransactionId}`);
    }
    const now = new Date().toISOString();
    const wallet: CreditWalletRow = {
      id: randomUUID(),
      openrouterKeyHash: params.openrouterKeyHash,
      walletAuthHash: params.walletAuthHash,
      recoveryCodeHash: params.recoveryCodeHash,
      totalCreditsGranted: params.creditsGranted,
      totalRawUsdGranted: params.rawUsdGranted,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    };
    const transaction: CreditTransactionRow = {
      id: randomUUID(),
      walletId: wallet.id,
      platform: params.platform,
      storeTransactionId: params.storeTransactionId,
      productId: params.productId,
      creditsGranted: params.creditsGranted,
      rawUsdGranted: params.rawUsdGranted,
      verifiedAt: now,
      refundedAt: null,
    };
    this.wallets.set(wallet.id, wallet);
    this.transactions.set(transaction.storeTransactionId, transaction);
    return { wallet, transaction };
  }

  async recordTopUpTransaction(params: {
    walletId: string;
    platform: IapPlatform;
    storeTransactionId: string;
    productId: string;
    creditsGranted: number;
    rawUsdGranted: number;
  }): Promise<{ wallet: CreditWalletRow; transaction: CreditTransactionRow }> {
    const existing = this.wallets.get(params.walletId);
    if (!existing) throw new Error('Wallet not found');
    if (this.transactions.has(params.storeTransactionId)) {
      throw new Error(`Duplicate storeTransactionId: ${params.storeTransactionId}`);
    }
    const now = new Date().toISOString();
    const updated: CreditWalletRow = {
      ...existing,
      totalCreditsGranted: existing.totalCreditsGranted + params.creditsGranted,
      totalRawUsdGranted: Number(
        (existing.totalRawUsdGranted + params.rawUsdGranted).toFixed(4)
      ),
      updatedAt: now,
    };
    const transaction: CreditTransactionRow = {
      id: randomUUID(),
      walletId: existing.id,
      platform: params.platform,
      storeTransactionId: params.storeTransactionId,
      productId: params.productId,
      creditsGranted: params.creditsGranted,
      rawUsdGranted: params.rawUsdGranted,
      verifiedAt: now,
      refundedAt: null,
    };
    this.wallets.set(updated.id, updated);
    this.transactions.set(transaction.storeTransactionId, transaction);
    return { wallet: updated, transaction };
  }

  async rotateWalletCredentials(params: {
    walletId: string;
    newOpenrouterKeyHash: string;
    newWalletAuthHash: string;
    newRecoveryCodeHash: string;
  }): Promise<CreditWalletRow> {
    const existing = this.wallets.get(params.walletId);
    if (!existing) throw new Error('Wallet not found');
    const updated: CreditWalletRow = {
      ...existing,
      openrouterKeyHash: params.newOpenrouterKeyHash,
      walletAuthHash: params.newWalletAuthHash,
      recoveryCodeHash: params.newRecoveryCodeHash,
      status: 'active',
      updatedAt: new Date().toISOString(),
    };
    this.wallets.set(updated.id, updated);
    return updated;
  }

  async markTransactionRefunded(
    storeTransactionId: string
  ): Promise<CreditTransactionRow | null> {
    const existing = this.transactions.get(storeTransactionId);
    if (!existing) return null;
    if (existing.refundedAt) return existing;
    const updated: CreditTransactionRow = {
      ...existing,
      refundedAt: new Date().toISOString(),
    };
    this.transactions.set(storeTransactionId, updated);
    return updated;
  }

  async close(): Promise<void> {
    // no-op
  }
}
