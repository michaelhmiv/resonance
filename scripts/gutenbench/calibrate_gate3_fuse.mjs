#!/usr/bin/env node
/**
 * Gate 3 fusion-calibration runner (engine adoption, brief §4).
 *
 * Runs candidate pools through the ACTUAL `perLibraryZScoreFuse` imported
 * from `packages/core/src/embedding.ts` — compiled on the fly with tsc,
 * the same pattern as scripts/verify-essence-retrieval.mjs. Nothing about
 * the fusion is reimplemented here; this file only:
 *   - maps MiniLM logits to rerankProb under a named logit->prob mapping
 *     (the calibration variable owned by Gate 3, cf. brief §3.5: the app
 *     backend will emit { prob: <mapping>(logit), logit }),
 *   - builds FusionCandidate objects exactly as resonanceService.ts does
 *     (bibleBook via the real extractBibleBookKey on the source label),
 *   - calls the fuse per topic per config and writes ranking JSONL files
 *     in the GutenBench harness format plus per-topic silence evidence.
 *
 * Usage:
 *   node calibrate_gate3_fuse.mjs --pools pools.json --configs configs.json \
 *       --outdir <dir>
 *
 * pools.json: [{ topic_id, candidates: [{ id, workId, library, source,
 *   denseScore, rerankLogit }] }]
 * configs.json: [{ name, alpha, silenceThreshold, perWorkCap,
 *   perBibleBookCap, topK, probMap: { kind, b?, T? } }]
 *   probMap.kind: 'sigmoid' | 'offset' | 'temperature' | 'offset_temperature'
 *     sigmoid:            p = sigmoid(logit)
 *     offset:             p = sigmoid(logit - b)
 *     temperature:        p = sigmoid(logit / T)
 *     offset_temperature: p = sigmoid((logit - b) / T)
 *
 * Outputs per config: <name>.jsonl ({topic_id, ranking: [{doc_id, score}]})
 * and <name>.topics.json ({topic_id: {silent, maxRerankProb}}).
 */
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0 || i + 1 >= process.argv.length) throw new Error(`missing --${name}`);
  return process.argv[i + 1];
}

const poolsPath = arg('pools');
const configsPath = arg('configs');
const outDir = arg('outdir');
fs.mkdirSync(outDir, { recursive: true });

// Compile @resonance/core embedding.ts (+ its type-only deps) to CJS in a
// scratch dir, exactly like verify-essence-retrieval.mjs does. When
// GATE3_BUILD_DIR names a dir that already holds a compiled embedding.js,
// the compile is skipped (lets a caller pre-build with its own tsc).
const tmpBuildDir =
  process.env.GATE3_BUILD_DIR ||
  fs.mkdtempSync(path.join(os.tmpdir(), 'resonance-core-gate3-'));
if (!fs.existsSync(path.join(tmpBuildDir, 'embedding.js'))) {
  execSync(
    `npx tsc --module commonjs --esModuleInterop --target es2022 --skipLibCheck ` +
      `--outDir ${tmpBuildDir} packages/core/src/embedding.ts packages/core/src/types.ts`,
    { cwd: ROOT, stdio: 'pipe' }
  );
}
const emb = await import(`file://${tmpBuildDir}/embedding.js`);
const { perLibraryZScoreFuse, extractBibleBookKey } = emb;
if (typeof perLibraryZScoreFuse !== 'function') {
  throw new Error('perLibraryZScoreFuse not found in compiled core');
}

const sigmoid = (x) => 1 / (1 + Math.exp(-x));
function probOf(logit, pm) {
  switch (pm.kind) {
    case 'sigmoid':
      return sigmoid(logit);
    case 'offset':
      return sigmoid(logit - (pm.b ?? 0));
    case 'temperature':
      return sigmoid(logit / (pm.T ?? 1));
    case 'offset_temperature':
      return sigmoid((logit - (pm.b ?? 0)) / (pm.T ?? 1));
    default:
      throw new Error(`unknown probMap kind ${pm.kind}`);
  }
}

const pools = JSON.parse(fs.readFileSync(poolsPath, 'utf8'));
const configs = JSON.parse(fs.readFileSync(configsPath, 'utf8'));

// Pre-build the invariant candidate fields once per topic.
const prepared = pools.map((pool) => ({
  topic_id: pool.topic_id,
  candidates: pool.candidates.map((c) => ({
    id: c.id,
    workId: c.workId,
    library: c.library,
    bibleBook: c.library === 'scripture' ? extractBibleBookKey(c.source) : null,
    denseScore: c.denseScore,
    rerankLogit: c.rerankLogit,
  })),
}));

for (const cfg of configs) {
  const rankingLines = [];
  const topicInfo = {};
  for (const pool of prepared) {
    const candidates = pool.candidates.map((c) => ({
      ...c,
      rerankProb: probOf(c.rerankLogit, cfg.probMap),
    }));
    const out = perLibraryZScoreFuse(candidates, {
      alpha: cfg.alpha,
      silenceThreshold: cfg.silenceThreshold,
      perWorkCap: cfg.perWorkCap,
      perBibleBookCap: cfg.perBibleBookCap,
      topK: cfg.topK,
    });
    rankingLines.push(
      JSON.stringify({
        topic_id: pool.topic_id,
        ranking: out.results.map((r) => ({ doc_id: r.id, score: r.fusedScore })),
      })
    );
    topicInfo[pool.topic_id] = {
      silent: out.silent,
      maxRerankProb: out.maxRerankProb,
    };
  }
  fs.writeFileSync(path.join(outDir, `${cfg.name}.jsonl`), rankingLines.join('\n') + '\n');
  fs.writeFileSync(
    path.join(outDir, `${cfg.name}.topics.json`),
    JSON.stringify(topicInfo, null, 1) + '\n'
  );
  console.log(`config ${cfg.name}: wrote ${rankingLines.length} topics`);
}
console.log('GATE3 FUSE DONE');
