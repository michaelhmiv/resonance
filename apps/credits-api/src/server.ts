/**
 * Production Railway server entrypoint for Resonance Credits API.
 */

import { createServer } from 'node:http';
import { createCreditsRequestHandler } from './app';
import { loadConfig } from './config';
import { PostgresCreditsStore } from './db';
import { DirectStoreIapVerifier } from './iap-verifier';
import { HttpOpenRouterProvisioner } from './openrouter';

async function main(): Promise<void> {
  const config = loadConfig();
  if (!config.databaseUrl) {
    throw new Error('DATABASE_URL is required (provision PostgreSQL on Railway)');
  }

  const store = new PostgresCreditsStore(config.databaseUrl);
  await store.runMigrations();

  const provisioner = new HttpOpenRouterProvisioner(config.openRouterManagementKey);
  const iapVerifier = new DirectStoreIapVerifier(config);

  const handler = createCreditsRequestHandler({
    store,
    provisioner,
    iapVerifier,
    googleWebhookSecret: config.google.webhookSecret,
  });

  const server = createServer((req, res) => {
    void handler(req, res);
  });

  server.listen(config.port, '0.0.0.0', () => {
    console.log(
      `[credits-api] Listening on 0.0.0.0:${config.port} (zero-storage provisioning mode)`
    );
  });

  const shutdown = async (signal: string) => {
    console.log(`[credits-api] Received ${signal}, shutting down…`);
    server.close(async () => {
      await store.close();
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('[credits-api] Fatal boot error:', err);
  process.exit(1);
});
