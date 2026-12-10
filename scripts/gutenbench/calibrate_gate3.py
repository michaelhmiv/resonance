#!/usr/bin/env python3
"""Gate 3 fusion calibration driver (engine adoption, brief §4).

Builds GutenBench candidate pools the way the app does — packaged-embedder
top-50 per topic from Gate 2 v2's preserved embeddings/rankings, scored by
MiniLM INT8 (the preserved rerank chunk logits, verified aligned with the
dense ranking order) — then runs them through the ACTUAL
`perLibraryZScoreFuse` from packages/core via calibrate_gate3_fuse.mjs,
and scores every configuration with the repo's GutenBench scorer
(common.score_rankings).

Frames:
  A (formula frame): candidates built exactly as resonanceService.ts
    builds them (scripture workId 'web', bibleBook from the source
    label), with the diversity caps set non-binding (perWorkCap=50,
    perBibleBookCap=0) and topK=10, isolating the calibration variables:
    alpha, the logit->prob mapping, and the silence thresholds.
  B (app-literal frame): the exact journal / reader call-site options
    (perWorkCap=2, perBibleBookCap=1, topK 6 / 8), reported for the
    record. NOTE: with an all-scripture pool every candidate shares
    workId 'web', so perWorkCap=2 caps the whole Bible at 2 picks —
    a pre-existing app behavior that applies identically to the shipped
    Voyage+Qwen engine; it is not a MiniLM calibration variable.

Usage:
  python3 calibrate_gate3.py --outdir <scratch>            # stage 1 sweep
  python3 calibrate_gate3.py --outdir <scratch> \
      --star-alpha 0.6 --star-map sigmoid --thr-journal 0.06 \
      --thr-reader 0.03                                    # + stage 2

Outputs land in --outdir: pools.json, configs_stage{1,2}.json,
rankings/*.jsonl + *.topics.json (from the Node runner), sweep.json
(the full evidence table the scorecard is written from).
"""
import argparse
import json
import math
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
from common import load_corpus, load_qrels, load_rankings, load_topics, score_rankings, ndcg_at_k  # noqa: E402

OSIS_TO_NAME = {
    'GEN': 'Genesis', 'EXO': 'Exodus', 'LEV': 'Leviticus', 'NUM': 'Numbers',
    'DEU': 'Deuteronomy', 'JOS': 'Joshua', 'JDG': 'Judges', 'RUT': 'Ruth',
    '1SA': '1 Samuel', '2SA': '2 Samuel', '1KI': '1 Kings', '2KI': '2 Kings',
    '1CH': '1 Chronicles', '2CH': '2 Chronicles', 'EZR': 'Ezra',
    'NEH': 'Nehemiah', 'EST': 'Esther', 'JOB': 'Job', 'PSA': 'Psalms',
    'PRO': 'Proverbs', 'ECC': 'Ecclesiastes', 'SNG': 'Song of Solomon',
    'ISA': 'Isaiah', 'JER': 'Jeremiah', 'LAM': 'Lamentations',
    'EZK': 'Ezekiel', 'DAN': 'Daniel', 'HOS': 'Hosea', 'JOL': 'Joel',
    'AMO': 'Amos', 'OBA': 'Obadiah', 'JON': 'Jonah', 'MIC': 'Micah',
    'NAM': 'Nahum', 'HAB': 'Habakkuk', 'ZEP': 'Zephaniah', 'HAG': 'Haggai',
    'ZEC': 'Zechariah', 'MAL': 'Malachi', 'MAT': 'Matthew', 'MRK': 'Mark',
    'LUK': 'Luke', 'JHN': 'John', 'ACT': 'Acts', 'ROM': 'Romans',
    '1CO': '1 Corinthians', '2CO': '2 Corinthians', 'GAL': 'Galatians',
    'EPH': 'Ephesians', 'PHP': 'Philippians', 'COL': 'Colossians',
    '1TH': '1 Thessalonians', '2TH': '2 Thessalonians', '1TI': '1 Timothy',
    '2TI': '2 Timothy', 'TIT': 'Titus', 'PHM': 'Philemon', 'HEB': 'Hebrews',
    'JAS': 'James', '1PE': '1 Peter', '2PE': '2 Peter', '1JN': '1 John',
    '2JN': '2 John', '3JN': '3 John', 'JUD': 'Jude', 'REV': 'Revelation',
}

MAPS = {
    'sigmoid': {'kind': 'sigmoid'},
    'offset-4': {'kind': 'offset', 'b': -4},
    'offset-2': {'kind': 'offset', 'b': -2},
    'offset+2': {'kind': 'offset', 'b': 2},
    'offset+4': {'kind': 'offset', 'b': 4},
    'temp2': {'kind': 'temperature', 'T': 2},
    'temp4': {'kind': 'temperature', 'T': 4},
    'offset-2_temp2': {'kind': 'offset_temperature', 'b': -2, 'T': 2},
    'offset+2_temp2': {'kind': 'offset_temperature', 'b': 2, 'T': 2},
}
ALPHAS = [0, 0.2, 0.3, 0.4, 0.5, 0.55, 0.6, 0.65, 0.7, 0.8, 1.0]
THRESHOLDS = [0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.08, 0.10, 0.15, 0.20,
              0.30, 0.50]


def build_pools(weights: Path):
    corpus = {d['doc_id']: d for d in load_corpus()}
    topics = load_topics()
    dense = [json.loads(l) for l in
             (weights / 'rankings/packaged2-student3-int4-384d.jsonl').open()]
    pools = []
    for qi, topic in enumerate(topics):
        assert dense[qi]['topic_id'] == topic['id']
        chunk = json.loads(
            (weights / f'work/rerank_chunks2/topic_{qi}.json').read_text())
        assert len(chunk) == 50
        cands = []
        for j, entry in enumerate(dense[qi]['ranking'][:50]):
            doc = corpus[entry['doc_id']]
            book, ch, vs = doc['start'].split('.')
            cands.append({
                'id': entry['doc_id'],
                'workId': 'web',  # resonanceService: scripture workId is 'web'
                'library': 'scripture',
                'source': f"{OSIS_TO_NAME[book]} {ch}:{vs} (WEB)",
                'denseScore': entry['score'],
                'rerankLogit': chunk[j],
            })
        pools.append({'topic_id': topic['id'], 'candidates': cands})
    return pools


def run_fuse(outdir: Path, pools_path: Path, configs, tag):
    cfg_path = outdir / f'configs_{tag}.json'
    cfg_path.write_text(json.dumps(configs, indent=1) + '\n')
    rank_dir = outdir / 'rankings'
    rank_dir.mkdir(exist_ok=True)
    subprocess.run(
        ['node', str(HERE / 'calibrate_gate3_fuse.mjs'),
         '--pools', str(pools_path), '--configs', str(cfg_path),
         '--outdir', str(rank_dir)],
        check=True, cwd=str(HERE.parent.parent))


def frame_a(name, alpha, map_name, thr=0.0):
    return {'name': name, 'alpha': alpha, 'silenceThreshold': thr,
            'perWorkCap': 50, 'perBibleBookCap': 0, 'topK': 10,
            'probMap': MAPS[map_name]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--weights-dir',
                    default=str(Path.home() / 'workspace/resonance-weights/iter3-packaged'))
    ap.add_argument('--outdir', required=True)
    ap.add_argument('--star-alpha', type=float)
    ap.add_argument('--star-map', choices=list(MAPS))
    ap.add_argument('--thr-journal', type=float)
    ap.add_argument('--thr-reader', type=float)
    args = ap.parse_args()

    weights = Path(args.weights_dir)
    outdir = Path(args.outdir)
    outdir.mkdir(parents=True, exist_ok=True)
    topics = load_topics()
    qrels = load_qrels()
    rank_dir = outdir / 'rankings'

    pools_path = outdir / 'pools.json'
    if not pools_path.exists():
        pools = build_pools(weights)
        pools_path.write_text(json.dumps(pools) + '\n')
        print(f'pools built: {len(pools)} topics x 50 candidates')

    # ---- stage 1 configs -------------------------------------------------
    configs = []
    for a in ALPHAS:
        configs.append(frame_a(f'A_alpha_{a}', a, 'sigmoid'))
    for m in MAPS:
        if m == 'sigmoid':
            continue  # A_alpha_0.6 already carries plain-sigmoid maxProbs
        configs.append(frame_a(f'A_map_{m}', 0.6, m))
    # full-function silence verification (analytic application cross-check)
    configs.append(frame_a('V_plain_003', 0.6, 'sigmoid', thr=0.03))
    configs.append(frame_a('V_plain_006', 0.6, 'sigmoid', thr=0.06))
    run_fuse(outdir, pools_path, configs, 'stage1')

    def rankings_of(name):
        return load_rankings(rank_dir / f'{name}.jsonl')

    def topics_of(name):
        return json.loads((rank_dir / f'{name}.topics.json').read_text())

    sweep = {'alphas': {}, 'maps': {}, 'verification': {}, 'frame_b': {}}

    # ---- alpha sweep (no silence: threshold 0 never fires) ---------------
    for a in ALPHAS:
        card = score_rankings(rankings_of(f'A_alpha_{a}'), topics, qrels)
        sweep['alphas'][str(a)] = card['overall']
        print(f"alpha {a}: nDCG@10 {card['overall']['ndcg@10']}")

    # ---- per-topic reference data ----------------------------------------
    pure = rankings_of('A_alpha_0')  # alpha 0 == pure MiniLM rerank order
    pure_ndcg = {}
    for t in topics:
        v = ndcg_at_k(pure[t['id']], qrels[t['id']])
        pure_ndcg[t['id']] = v if v is not None else 0.0
    pool_rel = {}   # topic -> (any rel>=1 in pool, any rel>=2 in pool)
    for pool in json.loads(pools_path.read_text()):
        rels = qrels[pool['topic_id']]
        grades = [rels.get(c['id'], 0) for c in pool['candidates']]
        pool_rel[pool['topic_id']] = (any(g >= 1 for g in grades),
                                      any(g >= 2 for g in grades))

    def silence_analysis(map_name, maxprob, fused_name):
        """Apply thresholds analytically on the function's own returned
        maxRerankProb values; score end-to-end (silenced topic = empty)."""
        fused = rankings_of(fused_name)
        rows = []
        for thr in THRESHOLDS:
            silenced = [tid for tid, mp in maxprob.items() if mp < thr]
            sil_set = set(silenced)
            e2e = {tid: ([] if tid in sil_set else r)
                   for tid, r in fused.items()}
            card = score_rankings(e2e, topics, qrels)
            strong = [tid for tid in maxprob if pure_ndcg[tid] >= 0.5]
            rows.append({
                'threshold': thr,
                'silenced': len(silenced),
                'silenced_frac': round(len(silenced) / len(maxprob), 4),
                'e2e_ndcg@10': card['overall']['ndcg@10'],
                'silenced_mean_pure_ndcg': round(
                    sum(pure_ndcg[t] for t in silenced) / len(silenced), 4)
                    if silenced else None,
                'silenced_with_rel_in_pool_frac': round(
                    sum(1 for t in silenced if pool_rel[t][0]) / len(silenced), 4)
                    if silenced else None,
                'silenced_with_grade2_in_pool_frac': round(
                    sum(1 for t in silenced if pool_rel[t][1]) / len(silenced), 4)
                    if silenced else None,
                'strong_topics': len(strong),
                'strong_silenced': sum(1 for t in strong if t in sil_set),
            })
        return rows

    # maxProb source per mapping: A_alpha_0.6 topics for sigmoid, else A_map_*
    maxprobs = {}
    info = topics_of('A_alpha_0.6')
    maxprobs['sigmoid'] = {tid: v['maxRerankProb'] for tid, v in info.items()}
    for m in MAPS:
        if m == 'sigmoid':
            continue
        info = topics_of(f'A_map_{m}')
        maxprobs[m] = {tid: v['maxRerankProb'] for tid, v in info.items()}
    for m in MAPS:
        sweep['maps'][m] = silence_analysis(m, maxprobs[m], 'A_alpha_0.6')
        r06 = next(r for r in sweep['maps'][m] if r['threshold'] == 0.06)
        print(f"map {m}: @0.06 silenced {r06['silenced']} "
              f"e2e {r06['e2e_ndcg@10']} strong-silenced {r06['strong_silenced']}")

    # ---- verification: analytic silence == function's own silent flags ---
    for tag, thr in (('V_plain_003', 0.03), ('V_plain_006', 0.06)):
        info = topics_of(tag)
        fn_silent = {tid for tid, v in info.items() if v['silent']}
        analytic = {tid for tid, mp in maxprobs['sigmoid'].items() if mp < thr}
        sweep['verification'][tag] = {
            'function_silenced': len(fn_silent),
            'analytic_silenced': len(analytic),
            'identical': fn_silent == analytic,
        }
        print(f'{tag}: function {len(fn_silent)} vs analytic '
              f'{len(analytic)} identical={fn_silent == analytic}')

    # ---- stage 2: app-literal frame at the chosen constants --------------
    if args.star_alpha is not None:
        a, m = args.star_alpha, args.star_map
        tj, tr = args.thr_journal, args.thr_reader
        cfgs = [
            {'name': 'B_journal', 'alpha': a, 'silenceThreshold': tj,
             'perWorkCap': 2, 'perBibleBookCap': 1, 'topK': 6,
             'probMap': MAPS[m]},
            {'name': 'B_reader', 'alpha': a, 'silenceThreshold': tr,
             'perWorkCap': 2, 'perBibleBookCap': 1, 'topK': 8,
             'probMap': MAPS[m]},
            {'name': 'B_capped10', 'alpha': a, 'silenceThreshold': tj,
             'perWorkCap': 2, 'perBibleBookCap': 1, 'topK': 10,
             'probMap': MAPS[m]},
            {'name': 'B_nocaps10', 'alpha': a, 'silenceThreshold': tj,
             'perWorkCap': 50, 'perBibleBookCap': 0, 'topK': 10,
             'probMap': MAPS[m]},
            # chosen config end-to-end through the function itself (frame A)
            frame_a('STAR_e2e_journal', a, m, thr=tj),
            frame_a('STAR_e2e_reader', a, m, thr=tr),
        ]
        run_fuse(outdir, pools_path, cfgs, 'stage2')
        for name in ('B_journal', 'B_reader', 'B_capped10', 'B_nocaps10',
                     'STAR_e2e_journal', 'STAR_e2e_reader'):
            card = score_rankings(rankings_of(name), topics, qrels)
            sweep['frame_b'][name] = card['overall']
            info = topics_of(name)
            sweep['frame_b'][name]['silenced'] = sum(
                1 for v in info.values() if v['silent'])
            print(f"{name}: nDCG@10 {card['overall']['ndcg@10']} "
                  f"silenced {sweep['frame_b'][name]['silenced']}")

    (outdir / 'sweep.json').write_text(json.dumps(sweep, indent=1) + '\n')
    print(f'wrote {outdir / "sweep.json"}')


if __name__ == '__main__':
    main()
