#!/usr/bin/env node
/**
 * Resonance Cloud Credits & Quality Presets Contract Verification
 *
 * Exercises the exact TypeScript implementation in `packages/core/src/cloud-credits.ts`:
 *   1. Unit economics across all credit packs (positive net margin at both 15% and 30% store fees,
 *      including OpenRouter's ~5.5% card funding fee)
 *   2. 100%-cloud preset integrity (`light`, `balanced`, `deep` — no local models in any preset)
 *   3. Shared Voyage-4 512d vector-space guarantee for `light` and `balanced` (zero re-embed)
 *      and `requiresLibraryReembed === true` for `deep` (`google/gemini-embedding-2`)
 *   4. `detectQualityTier(...)` classification across presets, single-slot overrides, hybrid mode,
 *      and disabled feature flags
 *   5. Credit conversion & formatting helpers (`rawUsdToCredits`, `creditsToRawUsd`,
 *      `estimateCreditsFromRawUsd`, `formatCredits`)
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resonance-cloud-credits-'));
try {
  execFileSync(
    'npx',
    [
      'tsc',
      'packages/core/src/cloud-credits.ts',
      'packages/core/src/embedding.ts',
      'packages/core/src/bpe-tokenizer.ts',
      'packages/core/src/types.ts',
      '--outDir',
      tmpDir,
      '--module',
      'commonjs',
      '--target',
      'ES2022',
      '--esModuleInterop',
      '--skipLibCheck',
    ],
    { stdio: 'pipe' }
  );

  const credits = await import(path.join(tmpDir, 'cloud-credits.js'));
  const embedding = await import(path.join(tmpDir, 'embedding.js'));

  const ALL_FEATURES_ON = {
    embeddings: true,
    reranking: true,
    canonicalRecall: true,
    essenceSearch: true,
    librarianSelection: true,
    voice: true,
    photosAndVideos: true,
    scannedPdfOcr: true,
  };

  // 1. Unit economics invariants across all credit packs
  const OR_FUNDING_FEE_MULTIPLIER = 1.055; // ~5.5% OpenRouter card funding fee
  assert.equal(credits.RAW_USD_PER_CREDIT, 0.0055);
  assert.equal(credits.CREDIT_PACK_CATALOG.length, 3);

  const seenProductIds = new Set();
  for (const pack of credits.CREDIT_PACK_CATALOG) {
    assert.ok(!seenProductIds.has(pack.storeProductId), `Duplicate storeProductId: ${pack.storeProductId}`);
    seenProductIds.add(pack.storeProductId);

    const cashToOpenRouter = pack.rawOpenRouterUsd * OR_FUNDING_FEE_MULTIPLIER;
    const netAt15Pct = pack.retailPriceUsd * 0.85 - cashToOpenRouter;
    const netAt30Pct = pack.retailPriceUsd * 0.70 - cashToOpenRouter;

    assert.ok(
      netAt15Pct > 0.5,
      `${pack.id} net margin at 15% store fee too low: $${netAt15Pct.toFixed(2)}`
    );
    assert.ok(
      netAt30Pct > 0,
      `${pack.id} loses money at 30% store fee: $${netAt30Pct.toFixed(2)}`
    );
    assert.equal(
      credits.getCreditPackByProductId(pack.storeProductId)?.id,
      pack.id
    );
  }

  // 2. Packaged quality tiers: all 3 are 100% cloud-driven (provider/model format, never local)
  const presetIds = credits.CLOUD_QUALITY_PRESETS.map((p) => p.id);
  assert.deepEqual(presetIds, ['light', 'balanced', 'deep']);

  for (const preset of credits.CLOUD_QUALITY_PRESETS) {
    for (const [slot, modelId] of Object.entries(preset.models)) {
      assert.ok(
        typeof modelId === 'string' && modelId.includes('/'),
        `Preset ${preset.id}.${slot} must be a cloud OpenRouter model ID, got: ${modelId}`
      );
      assert.ok(
        !modelId.toLowerCase().includes('voyage-4-nano'),
        `Preset ${preset.id}.${slot} must not run locally: ${modelId}`
      );
    }

    // Matching models + full cloud routing + all features must classify as the exact preset
    assert.equal(
      credits.detectQualityTier(preset.models, 'cloud_with_fallback', ALL_FEATURES_ON),
      preset.id
    );
  }

  // 3. Vector space / zero re-embed invariants
  const light = credits.getCloudQualityPreset('light');
  const balanced = credits.getCloudQualityPreset('balanced');
  const deep = credits.getCloudQualityPreset('deep');

  assert.equal(light.requiresLibraryReembed, false);
  assert.equal(balanced.requiresLibraryReembed, false);
  assert.equal(deep.requiresLibraryReembed, true);

  assert.equal(embedding.isVoyage4SharedSpace(light.models.embedding), true);
  assert.equal(embedding.isVoyage4SharedSpace(balanced.models.embedding), true);
  assert.equal(embedding.isVoyage4SharedSpace(deep.models.embedding), false);
  assert.equal(credits.isPresetZeroReembed('light'), true);
  assert.equal(credits.isPresetZeroReembed('balanced'), true);
  assert.equal(credits.isPresetZeroReembed('deep'), false);

  // 4. Custom tier detection on any divergence
  assert.equal(
    credits.detectQualityTier(
      { ...balanced.models, vision: 'openai/gpt-4.1-mini' },
      'cloud_with_fallback',
      ALL_FEATURES_ON
    ),
    'custom'
  );
  assert.equal(
    credits.detectQualityTier(balanced.models, 'hybrid_books_only', ALL_FEATURES_ON),
    'custom'
  );
  assert.equal(
    credits.detectQualityTier(balanced.models, 'cloud_with_fallback', {
      ...ALL_FEATURES_ON,
      reranking: false,
    }),
    'custom'
  );

  // 5. Conversion & formatting helpers
  assert.equal(Math.round(credits.rawUsdToCredits(5.5)), 1000);
  assert.equal(credits.creditsToRawUsd(1000), 5.5);
  assert.equal(credits.estimateCreditsFromRawUsd(0.0001), 1);
  assert.equal(credits.estimateCreditsFromRawUsd(0), 0);
  assert.equal(credits.formatCredits(0), '0 credits');
  assert.equal(credits.formatCredits(1), '1 credit');
  assert.equal(credits.formatCredits(482.4), '482 credits');
  assert.equal(credits.formatCredits(4.36), '4.4 credits');
  assert.equal(credits.formatCredits(482.4, { compact: true }), '482 cr');

  console.log('✓ Cloud Credits & Quality Presets contract passed (all checks green)');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
