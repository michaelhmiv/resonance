#!/usr/bin/env node
/**
 * Unit & Integration Verification for Online Echo Architecture v2
 * (`packages/core/src/online-echo-router.ts` re-exported from `@resonance/core`).
 *
 * Covers:
 *   1. Segment-type routing (`text` -> `deepseek-f3`; `photo`/`video`/`voice` -> `decision2-multimodal`)
 *   2. DeepSeek Flash F3 Track A & Track B request builders (`reasoning: { enabled: false }`, strict ZDR, Top-30 cap)
 *   3. Track A & Track B response parsers (JSON `silent` flag, fenced JSON, malformed JSON fallback)
 *   4. `mergeAndApplyHubCooldown` (Hard Cap <= 3x hub cooldown + Addendum A <= 2 per Bible book / work)
 *   5. `buildDecision2MultimodalRequest` (image_url, input_audio, PDF file, rubric once in `state`, Top-30, strict ZDR)
 *   6. `parseDecision2Response` (`"noul"` key parsing, `top_score < 1.5` silence gate, tie-breaking)
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resonance-online-echo-v2-'));

try {
  execFileSync(
    'npx',
    [
      'tsc',
      'packages/core/src/online-echo-router.ts',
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

  // Verify packages/core/src/index.ts re-exports `./online-echo-router`
  const coreIndexSrc = fs.readFileSync('packages/core/src/index.ts', 'utf8');
  assert.match(
    coreIndexSrc,
    /export\s+\*\s+from\s+['"]\.\/online-echo-router['"]/,
    'packages/core/src/index.ts must re-export ./online-echo-router'
  );

  const router = await import(path.join(tmpDir, 'online-echo-router.js'));

  // 1. Segment-type routing
  assert.equal(router.selectOnlineEchoRoute('text'), 'deepseek-f3');
  assert.equal(router.selectOnlineEchoRoute('photo'), 'decision2-multimodal');
  assert.equal(router.selectOnlineEchoRoute('video'), 'decision2-multimodal');
  assert.equal(router.selectOnlineEchoRoute('voice'), 'decision2-multimodal');

  // 2. DeepSeek F3 Track A & Track B request builders
  const reqA = router.buildDeepSeekCanonicalRequest(
    'Feeling exhausted and small under the weight of caring for everyone this week.',
    ['augustine__confessions', 'lewis__grief_observed']
  );
  assert.equal(reqA.model, '~deepseek/deepseek-flash-latest');
  assert.deepEqual(reqA.reasoning, { enabled: false });
  assert.deepEqual(reqA.provider, { data_collection: 'deny', zdr: true });
  assert.deepEqual(reqA.response_format, { type: 'json_object' });
  assert.match(reqA.messages[0].content, /augustine__confessions/);

  const manyWitnesses = Array.from({ length: 40 }, (_, i) => ({
    id: `w_${i}`,
    source: 'witness',
    workId: `work_${i % 10}`,
    text: `Classic witness passage number ${i} about endurance and quiet trust.`,
    localScore: 0.9 - i * 0.01,
  }));

  const reqB = router.buildDeepSeekWitnessSelectorRequest(
    'Feeling exhausted and small under the weight of caring for everyone this week.',
    manyWitnesses
  );
  assert.equal(reqB.model, '~deepseek/deepseek-flash-latest');
  assert.deepEqual(reqB.reasoning, { enabled: false });
  assert.deepEqual(reqB.provider, { data_collection: 'deny', zdr: true });
  // Only Top-30 candidates included in prompt
  assert.ok(reqB.messages[1].content.includes('[29]'), 'Candidate [29] should be included');
  assert.ok(!reqB.messages[1].content.includes('[30]'), 'Candidate [30] should be truncated');

  // 3. Track A & Track B parsers (silent flag, fenced JSON, malformed JSON)
  const parsedASilent = router.parseDeepSeekCanonicalResponse(
    '```json\n{"silent": true, "bible_refs": [], "witness_targets": []}\n```'
  );
  assert.equal(parsedASilent.validJson, true);
  assert.equal(parsedASilent.silent, true);
  assert.deepEqual(parsedASilent.bibleRefs, []);

  const parsedAValid = router.parseDeepSeekCanonicalResponse(
    JSON.stringify({
      silent: false,
      bible_refs: ['1 Kings 19:4-8', 'Matthew 11:28-30'],
      witness_targets: [{ work_id: 'augustine__confessions', theme_query: 'restless heart' }],
    })
  );
  assert.equal(parsedAValid.validJson, true);
  assert.equal(parsedAValid.silent, false);
  assert.deepEqual(parsedAValid.bibleRefs, ['1 Kings 19:4-8', 'Matthew 11:28-30']);
  assert.equal(parsedAValid.witnessTargets[0].workId, 'augustine__confessions');

  const parsedBSilent = router.parseDeepSeekSelectorResponse(
    JSON.stringify({ silent: true, ranked_ids: [] }),
    manyWitnesses.slice(0, 5)
  );
  assert.equal(parsedBSilent.validJson, true);
  assert.equal(parsedBSilent.silent, true);
  assert.deepEqual(parsedBSilent.ordered, []);

  const parsedBRanked = router.parseDeepSeekSelectorResponse(
    JSON.stringify({ silent: false, ranked_ids: [3, 1] }),
    manyWitnesses.slice(0, 5)
  );
  assert.equal(parsedBRanked.validJson, true);
  assert.equal(parsedBRanked.silent, false);
  assert.equal(parsedBRanked.ordered[0].id, 'w_3');
  assert.equal(parsedBRanked.ordered[1].id, 'w_1');

  const parsedBMalformed = router.parseDeepSeekSelectorResponse(
    'not valid json at all',
    manyWitnesses.slice(0, 3)
  );
  assert.equal(parsedBMalformed.validJson, false);
  assert.equal(parsedBMalformed.silent, false);
  assert.equal(parsedBMalformed.ordered.length, 3);

  // 4. Hub cooldown <= 3x + Addendum A diversity caps
  const bibleCands = [
    { id: 'b1', source: 'bible', workId: 'web', ref: 'Psalms 23:1', bibleBook: 'psalms', text: 'Hub Psalm', localScore: 0.9 },
    { id: 'b2', source: 'bible', workId: 'web', ref: 'Psalms 42:1', bibleBook: 'psalms', text: 'Fresh Psalm 1', localScore: 0.85 },
    { id: 'b3', source: 'bible', workId: 'web', ref: 'Psalms 121:1', bibleBook: 'psalms', text: 'Fresh Psalm 2', localScore: 0.82 },
    { id: 'b4', source: 'bible', workId: 'web', ref: 'Isaiah 40:31', bibleBook: 'isaiah', text: 'Fresh Isaiah', localScore: 0.80 },
  ];
  const witnessCands = [
    { id: 'w1', source: 'witness', workId: 'kempis', text: 'Hub Kempis', localScore: 0.88 },
    { id: 'w2', source: 'witness', workId: 'augustine', text: 'Fresh Augustine 1', localScore: 0.84 },
    { id: 'w3', source: 'witness', workId: 'augustine', text: 'Fresh Augustine 2', localScore: 0.81 },
    { id: 'w4', source: 'witness', workId: 'augustine', text: 'Fresh Augustine 3 (capped)', localScore: 0.79 },
    { id: 'w5', source: 'witness', workId: 'bonhoeffer', text: 'Fresh Bonhoeffer', localScore: 0.78 },
  ];

  // b1 and w1 have hit the Hard Cap (>= 3 shown recently)
  const recentCounts = new Map([
    ['b1', 3],
    ['w1', 4],
    ['b2', 2], // still < 3 (fresh)
  ]);

  const merged = router.mergeAndApplyHubCooldown(bibleCands, witnessCands, recentCounts, {
    maxPicks: 5,
    hubCap: 3,
    perGroupCap: 2,
  });
  assert.equal(merged.length, 5);
  const mergedIds = merged.map((c) => c.id);
  assert.ok(!mergedIds.includes('b1'), 'Capped hub b1 (count=3) must be deferred behind fresh candidates');
  assert.ok(!mergedIds.includes('w1'), 'Capped hub w1 (count=4) must be deferred behind fresh candidates');
  assert.ok(mergedIds.includes('b2'), 'Fresh b2 (count=2) must be kept');
  // Verify <= 2 per Bible book & <= 2 per witness work
  const psalmsCount = merged.filter((c) => c.bibleBook === 'psalms').length;
  const augCount = merged.filter((c) => c.workId === 'augustine').length;
  assert.ok(psalmsCount <= 2, `Expected <= 2 Psalms, got ${psalmsCount}`);
  assert.ok(augCount <= 2, `Expected <= 2 Augustine, got ${augCount}`);

  // 5. Multimodal Decision 2 request builder (image, audio, pdf + rubric once in state)
  const mmCandidates = [...bibleCands, ...witnessCands];
  const mmReq = router.buildDecision2MultimodalRequest(
    {
      captionOrTranscript: 'Sunrise over the hospital parking lot after a long night.',
      attachments: [
        { kind: 'image', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' },
        { kind: 'audio', base64Data: 'UklGRiQAAABXQVZF', format: 'wav' },
        { kind: 'pdf', filename: 'notes.pdf', dataUrl: 'data:application/pdf;base64,JVBERi0=' },
      ],
    },
    mmCandidates
  );

  assert.equal(mmReq.model, 'google/gemini-decision-2');
  assert.deepEqual(mmReq.provider, { data_collection: 'deny', zdr: true });
  assert.equal(mmReq.state.length, 4);
  assert.equal(mmReq.state[0].type, 'text');
  assert.ok(mmReq.state[0].text.includes('SCORING RUBRIC (0-3):'));
  assert.equal(mmReq.state[1].type, 'image_url');
  assert.equal(mmReq.state[2].type, 'input_audio');
  assert.equal(mmReq.state[2].input_audio.format, 'wav');
  assert.equal(mmReq.state[3].type, 'file');
  assert.equal(mmReq.state[3].file.filename, 'notes.pdf');
  assert.equal(mmReq.questions.has_spiritual_need.type, 'noul');
  assert.equal(mmReq.questions.c_0.type, 'score');
  assert.deepEqual(mmReq.questions.c_0.criteria, ['0', '1', '2', '3']);
  // Rubric is placed ONCE in state, not repeated inside every candidate question
  assert.ok(!mmReq.questions.c_0.instructions.includes('SCORING RUBRIC'));

  // 6. Decision 2 parser: `"noul"` key parsing + `topScore < 1.5` silence gate
  const silentDecision = router.parseDecision2Response(
    {
      answers: {
        has_spiritual_need: { noul: 0.12 },
        c_0: { score: 0.8, confidence: 0.9 },
        c_1: { score: 1.49, confidence: 0.7 },
      },
    },
    mmCandidates
  );
  assert.equal(silentDecision.spiritualNeedProb, 0.12);
  assert.equal(silentDecision.topScore, 1.49);
  assert.equal(silentDecision.silent, true, 'topScore < 1.5 must trigger silence');
  assert.deepEqual(silentDecision.ranked, []);

  const resonantDecision = router.parseDecision2Response(
    {
      answers: {
        has_spiritual_need: { noul: 0.91 },
        c_0: { score: 1.8, confidence: 0.8 },
        c_1: { score: 2.7, confidence: 0.92 },
        c_2: { score: 2.7, confidence: 0.88 },
      },
    },
    mmCandidates
  );
  assert.equal(resonantDecision.spiritualNeedProb, 0.91);
  assert.equal(resonantDecision.topScore, 2.7);
  assert.equal(resonantDecision.silent, false);
  assert.equal(resonantDecision.ranked[0].candidate.id, 'b2', 'Higher localScore breaks tie at 2.7');
  assert.equal(resonantDecision.ranked[1].candidate.id, 'b3');
  assert.equal(resonantDecision.ranked[2].candidate.id, 'b1');

  console.log('✓ Online Echo Architecture v2 router verification passed (all checks green)');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
