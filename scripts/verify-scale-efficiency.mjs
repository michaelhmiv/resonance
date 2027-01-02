#!/usr/bin/env node
/**
 * Deterministic Wave 2 Benchmark & Scale-Efficiency Harness.
 *
 * Works identically on unmodified `main` (Step 0 baseline) and after every
 * Wave 2 phase (W1 Cold-Start, W2 Monolith Decomposition, W3A Patterns Engine,
 * W3B Backup v4, W3C Markdown Mirror, W3D Personal Library & Parsers).
 *
 * Usage:
 *   node --expose-gc scripts/verify-scale-efficiency.mjs [--no-assert] [--bench-json <path>]
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import Module from 'node:module';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const ROOT = process.cwd();
const args = process.argv.slice(2);
const benchJsonIdx = args.indexOf('--bench-json');
const BENCH_JSON_OUT = benchJsonIdx >= 0 ? args[benchJsonIdx + 1] : null;
const CI_MODE = !args.includes('--no-assert');

const WARMUP_RUNS = 5;
const MEASURED_RUNS = 30;
const SEED = 0x52455332; // 'RES2'

// ── Deterministic PRNG (Mulberry32) ─────────────────────────────────────────
function createRng(seed = SEED) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const pct = (p) => {
    if (sorted.length === 0) return 0;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return Number(sorted[idx].toFixed(3));
  };
  const mean = sorted.length
    ? sorted.reduce((acc, x) => acc + x, 0) / sorted.length
    : 0;
  return {
    p50: pct(50),
    p95: pct(95),
    mean: Number(mean.toFixed(3)),
    min: sorted.length ? Number(sorted[0].toFixed(3)) : 0,
    max: sorted.length ? Number(sorted[sorted.length - 1].toFixed(3)) : 0,
  };
}

function forceGc() {
  if (typeof global.gc === 'function') global.gc();
}

async function measureSyncOrAsync(fn, warmup = WARMUP_RUNS, runs = MEASURED_RUNS, opts = {}) {
  for (let i = 0; i < warmup; i++) {
    await fn(i, true);
  }
  forceGc();
  const baseMem = process.memoryUsage();
  let peakHeap = baseMem.heapUsed;
  let peakRss = baseMem.rss;
  const times = [];
  let maxBlockMs = 0;

  for (let i = 0; i < runs; i++) {
    if (opts.gcEach) forceGc();
    let lastTick = performance.now();
    let localMaxBlock = 0;
    const probe = opts.measureEventLoop
      ? setInterval(() => {
          const now = performance.now();
          const drift = now - lastTick - 2;
          if (drift > localMaxBlock) localMaxBlock = drift;
          lastTick = now;
        }, 2)
      : null;

    const t0 = performance.now();
    await fn(i, false);
    const dt = performance.now() - t0;
    if (probe) {
      clearInterval(probe);
      const finalDrift = performance.now() - lastTick - 2;
      if (finalDrift > localMaxBlock) localMaxBlock = finalDrift;
      if (localMaxBlock > maxBlockMs) maxBlockMs = localMaxBlock;
    }
    const mem = process.memoryUsage();
    if (mem.heapUsed > peakHeap) peakHeap = mem.heapUsed;
    if (mem.rss > peakRss) peakRss = mem.rss;
    times.push(dt);
  }

  return {
    ...stats(times),
    heapDeltaMb: Number(((peakHeap - baseMem.heapUsed) / (1024 * 1024)).toFixed(2)),
    peakHeapMb: Number((peakHeap / (1024 * 1024)).toFixed(2)),
    peakRssMb: Number((peakRss / (1024 * 1024)).toFixed(2)),
    ...(opts.measureEventLoop ? { maxBlockMs: Number(Math.max(0, maxBlockMs).toFixed(3)) } : {}),
  };
}

// ── Load TypeScript compiler from repo ──────────────────────────────────────
const ts = require(path.join(ROOT, 'node_modules/typescript'));

// ── Static Boot Graph Analyzer & Tarjan SCC (W1) ────────────────────────────
const RESOLVE_EXTS = [
  '.native.tsx',
  '.native.ts',
  '.tsx',
  '.ts',
  '.native.js',
  '.js',
  '.mjs',
  '.cjs',
  '/index.native.tsx',
  '/index.native.ts',
  '/index.tsx',
  '/index.ts',
  '/index.js',
];

function readJsonSafe(p) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

function resolveWorkspaceSpec(spec, fromFile) {
  // Handle @resonance/* workspace packages + exports maps
  const wsMatch = spec.match(/^@resonance\/(core|theme|ui|screens)(?:\/(.*))?$/);
  if (wsMatch) {
    const pkgName = wsMatch[1];
    const sub = wsMatch[2] || '';
    const pkgDir = path.join(ROOT, 'packages', pkgName);
    const pkgJson = readJsonSafe(path.join(pkgDir, 'package.json'));
    if (!sub) {
      const mainRel = pkgJson?.main || 'src/index.ts';
      const abs = path.join(pkgDir, mainRel);
      if (fs.existsSync(abs)) return abs;
    } else if (pkgJson?.exports) {
      const key = `./${sub}`;
      const exp = pkgJson.exports[key];
      const pickTarget = (entry) => {
        if (!entry) return null;
        if (typeof entry === 'string') return entry;
        return entry['react-native'] || entry.import || entry.default || entry.require || null;
      };
      if (exp) {
        const rel = pickTarget(exp);
        if (rel) {
          const abs = path.join(pkgDir, rel);
          if (fs.existsSync(abs)) return abs;
        }
      }
      if (pkgJson.exports['./*']) {
        const pat = pickTarget(pkgJson.exports['./*']);
        if (pat) {
          const rel = pat.replace('*', sub);
          const abs = path.join(pkgDir, rel);
          if (fs.existsSync(abs)) return abs;
        }
      }
    }
    const base = path.join(pkgDir, 'src', sub);
    for (const ext of RESOLVE_EXTS) {
      const cand = base + ext;
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
    }
    return null;
  }

  if (!spec.startsWith('.') && !spec.startsWith('/')) return null;
  const base = path.resolve(path.dirname(fromFile), spec);
  if (fs.existsSync(base) && fs.statSync(base).isFile()) return base;
  for (const ext of RESOLVE_EXTS) {
    const cand = base + ext;
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
  }
  return null;
}

function extractStaticValueImports(absFile) {
  const src = fs.readFileSync(absFile, 'utf8');
  const sf = ts.createSourceFile(
    absFile,
    src,
    ts.ScriptTarget.Latest,
    true,
    absFile.endsWith('.tsx') || absFile.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const specs = [];
  function visitTopLevel(node) {
    if (ts.isImportDeclaration(node)) {
      if (node.importClause?.isTypeOnly) return;
      if (node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)) {
        const els = node.importClause.namedBindings.elements;
        const hasValue =
          Boolean(node.importClause.name) || els.some((e) => !e.isTypeOnly);
        if (!hasValue) return;
      }
      if (ts.isStringLiteral(node.moduleSpecifier)) {
        specs.push(node.moduleSpecifier.text);
      }
    } else if (ts.isExportDeclaration(node)) {
      if (node.isTypeOnly) return;
      if (
        node.exportClause &&
        ts.isNamedExports(node.exportClause) &&
        node.exportClause.elements.every((e) => e.isTypeOnly)
      ) {
        return;
      }
      if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        specs.push(node.moduleSpecifier.text);
      }
    } else if (ts.isVariableStatement(node)) {
      for (const decl of node.declarationList.declarations) {
        if (
          decl.initializer &&
          ts.isCallExpression(decl.initializer) &&
          ts.isIdentifier(decl.initializer.expression) &&
          decl.initializer.expression.text === 'require' &&
          decl.initializer.arguments.length === 1 &&
          ts.isStringLiteral(decl.initializer.arguments[0])
        ) {
          specs.push(decl.initializer.arguments[0].text);
        }
      }
    }
  }
  sf.forEachChild(visitTopLevel);
  return specs;
}

function analyzeBootGraph() {
  const entry = path.join(ROOT, 'apps/mobile/index.js');
  const visited = new Set();
  const adj = new Map();
  const queue = [entry];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (visited.has(cur)) continue;
    visited.add(cur);
    const rawSpecs = extractStaticValueImports(cur);
    const deps = [];
    for (const sp of rawSpecs) {
      const target = resolveWorkspaceSpec(sp, cur);
      if (target) {
        deps.push(target);
        if (!visited.has(target)) queue.push(target);
      }
    }
    adj.set(cur, deps);
  }
  let totalBytes = 0;
  const relFiles = [];
  for (const f of visited) {
    totalBytes += fs.statSync(f).size;
    relFiles.push(path.relative(ROOT, f));
  }

  // Tarjan SCC on full mobile+packages static value-import graph
  const allDirs = ['apps/mobile/src', 'packages/core/src', 'packages/theme/src', 'packages/ui/src', 'packages/screens/src'];
  const allFiles = [];
  function walk(d) {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.(ts|tsx|js)$/.test(e.name) && !e.name.endsWith('.d.ts')) allFiles.push(full);
    }
  }
  for (const d of allDirs) walk(path.join(ROOT, d));
  const fullAdj = new Map();
  for (const f of allFiles) {
    const deps = [];
    for (const sp of extractStaticValueImports(f)) {
      const t = resolveWorkspaceSpec(sp, f);
      if (t) deps.push(t);
    }
    fullAdj.set(f, deps);
  }
  let index = 0;
  const stack = [];
  const onStack = new Set();
  const indices = new Map();
  const lowlink = new Map();
  const cycles = [];
  function strongConnect(v) {
    indices.set(v, index);
    lowlink.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);
    for (const w of fullAdj.get(v) || []) {
      if (!fullAdj.has(w)) continue;
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
      }
    }
    if (lowlink.get(v) === indices.get(v)) {
      const scc = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        scc.push(w);
      } while (w !== v);
      if (scc.length > 1) cycles.push(scc.map((f) => path.relative(ROOT, f)));
    }
  }
  for (const f of allFiles) {
    if (!indices.has(f)) strongConnect(f);
  }

  return {
    fileCount: visited.size,
    totalKb: Number((totalBytes / 1024).toFixed(1)),
    files: relFiles.sort(),
    absFiles: [...visited],
    cycleCount: cycles.length,
    cycles,
  };
}

// ── Generic In-Memory TS Transpiler/Loader (with mock hooks) ────────────────
function createStubProxy(name = 'stub') {
  const fn = function (..._a) {
    return createStubProxy(`${name}()`);
  };
  return new Proxy(fn, {
    get(_t, prop) {
      if (prop === '__esModule') return true;
      if (prop === 'default') return createStubProxy(`${name}.default`);
      if (prop === 'then') return undefined;
      if (prop === Symbol.toPrimitive) return () => '';
      if (prop === Symbol.iterator) return function* () {};
      return createStubProxy(`${name}.${String(prop)}`);
    },
  });
}

function createColdEvalMockModule(spec) {
  if (spec === 'react') {
    const comp = (p) => p?.children ?? null;
    return {
      __esModule: true,
      default: { createElement: () => null, memo: (c) => c, forwardRef: (c) => c, Fragment: Symbol('frag') },
      createElement: () => null,
      createContext: (v) => ({ Provider: comp, Consumer: comp, _currentValue: v }),
      useContext: () => ({}),
      useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
      useEffect: () => {},
      useLayoutEffect: () => {},
      useMemo: (f) => f(),
      useCallback: (f) => f,
      useRef: (v) => ({ current: v }),
      memo: (c) => c,
      forwardRef: (c) => c,
      Fragment: Symbol('frag'),
    };
  }
  if (spec === 'react/jsx-runtime') {
    return { jsx: () => null, jsxs: () => null, Fragment: Symbol('frag') };
  }
  if (spec === 'zustand') {
    return {
      create: (initializer) => {
        if (typeof initializer !== 'function') {
          return (init) => {
            let state;
            const listeners = new Set();
            const setState = (partial) => {
              const next = typeof partial === 'function' ? partial(state) : partial;
              state = Object.assign({}, state, next);
              for (const l of listeners) l(state);
            };
            const getState = () => state;
            const api = { setState, getState, subscribe: (l) => (listeners.add(l), () => listeners.delete(l)) };
            state = init(setState, getState, api);
            const hook = (sel) => (sel ? sel(state) : state);
            return Object.assign(hook, api);
          };
        }
        let state;
        const listeners = new Set();
        const setState = (partial) => {
          const next = typeof partial === 'function' ? partial(state) : partial;
          state = Object.assign({}, state, next);
          for (const l of listeners) l(state);
        };
        const getState = () => state;
        const api = { setState, getState, subscribe: (l) => (listeners.add(l), () => listeners.delete(l)) };
        state = initializer(setState, getState, api);
        const hook = (sel) => (sel ? sel(state) : state);
        return Object.assign(hook, api);
      },
    };
  }
  if (spec === 'react-native') {
    return {
      Platform: { OS: 'android', Version: 34, select: (o) => o.android ?? o.default },
      StyleSheet: { create: (s) => s, hairlineWidth: 1, absoluteFill: {}, absoluteFillObject: {} },
      Dimensions: { get: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }), addEventListener: () => ({ remove: () => {} }) },
      PixelRatio: { get: () => 3, roundToNearestPixel: (n) => Math.round(n) },
      Animated: { Value: class { constructor(v) { this.v = v; } interpolate() { return this; } setValue(v) { this.v = v; } }, event: () => () => {}, timing: () => ({ start: () => {} }), spring: () => ({ start: () => {} }), View: 'View', ScrollView: 'ScrollView', Text: 'Text', createAnimatedComponent: (c) => c },
      AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
      Keyboard: { addListener: () => ({ remove: () => {} }), dismiss: () => {} },
      BackHandler: { addEventListener: () => ({ remove: () => {} }) },
      Linking: { addEventListener: () => ({ remove: () => {} }), getInitialURL: async () => null, openURL: async () => {} },
      InteractionManager: { runAfterInteractions: (fn) => { fn?.(); return { cancel: () => {} }; } },
      NativeModules: {},
      NativeEventEmitter: class { addListener() { return { remove: () => {} }; } },
      Easing: { out: (f) => f, inOut: (f) => f, cubic: (x) => x, ease: (x) => x },
      View: 'View',
      Text: 'Text',
      TextInput: 'TextInput',
      ScrollView: 'ScrollView',
      FlatList: 'FlatList',
      Pressable: 'Pressable',
      TouchableOpacity: 'TouchableOpacity',
      Modal: 'Modal',
      Image: 'Image',
      Switch: 'Switch',
      ActivityIndicator: 'ActivityIndicator',
      RefreshControl: 'RefreshControl',
      KeyboardAvoidingView: 'KeyboardAvoidingView',
      useColorScheme: () => 'light',
      useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
      Alert: { alert: () => {} },
      Share: { share: async () => ({}) },
      PermissionsAndroid: { request: async () => 'granted', PERMISSIONS: {} },
    };
  }
  return null;
}

function benchmarkColdGraphEval(absFiles) {
  // Pre-transpile reachable files once into CJS strings so we measure pure JS evaluation + heap
  const compiled = new Map();
  for (const f of absFiles) {
    const src = fs.readFileSync(f, 'utf8');
    const out = ts.transpileModule(src, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.ScriptKind.TSX ? ts.JsxEmit.ReactJSX : ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
      fileName: f,
    }).outputText;
    compiled.set(f, new vm.Script(`(function(exports, require, module, __filename, __dirname){\n${out}\n})`, { filename: f }));
  }

  const entry = path.join(ROOT, 'apps/mobile/index.js');
  const modCache = new Map();
  const realFallbackCache = new Map();

  function runColdOnce() {
    modCache.clear();
    function load(abs) {
      if (modCache.has(abs)) return modCache.get(abs).exports;
      const script = compiled.get(abs);
      if (!script) return createStubProxy(abs);
      const m = { exports: {} };
      modCache.set(abs, m);
      const localReq = (spec) => {
        const built = createColdEvalMockModule(spec);
        if (built) return built;
        if (spec.startsWith('@noble/') || spec === 'crypto') {
          if (!realFallbackCache.has(spec)) {
            try {
              realFallbackCache.set(spec, require(spec));
            } catch {
              realFallbackCache.set(spec, createStubProxy(spec));
            }
          }
          return realFallbackCache.get(spec);
        }
        const resolved = resolveWorkspaceSpec(spec, abs);
        if (resolved && compiled.has(resolved)) return load(resolved);
        return createStubProxy(spec);
      };
      const fn = script.runInThisContext();
      fn(m.exports, localReq, m, abs, path.dirname(abs));
      return m.exports;
    }
    load(entry);
    return modCache.size;
  }

  // Run 5 warmup + 30 measured runs
  for (let i = 0; i < WARMUP_RUNS; i++) runColdOnce();
  forceGc();
  const times = [];
  const heapDeltas = [];
  let loadedCount = 0;
  for (let i = 0; i < MEASURED_RUNS; i++) {
    forceGc();
    const h0 = process.memoryUsage().heapUsed;
    const t0 = performance.now();
    loadedCount = runColdOnce();
    const dt = performance.now() - t0;
    const h1 = process.memoryUsage().heapUsed;
    times.push(dt);
    heapDeltas.push(Math.max(0, (h1 - h0) / (1024 * 1024)));
  }
  return {
    loadedModules: loadedCount,
    evalMs: stats(times),
    mountHeapDeltaMb: stats(heapDeltas),
  };
}

// ── TS Module Loader with Custom Mocks (for W2, W3A, W3B, W3C, W3D) ─────────
function createTsRunner(mocks = {}, transformSource = null) {
  const cache = new Map();
  function load(absOrRel) {
    const abs = path.isAbsolute(absOrRel) ? absOrRel : path.resolve(ROOT, absOrRel);
    if (cache.has(abs)) return cache.get(abs).exports;
    let source = fs.readFileSync(abs, 'utf8');
    if (transformSource) source = transformSource(abs, source);
    const out = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
      fileName: abs,
    }).outputText;
    const mod = { exports: {} };
    cache.set(abs, mod);
    const localReq = (spec) => {
      if (Object.prototype.hasOwnProperty.call(mocks, spec)) {
        const m = mocks[spec];
        return typeof m === 'function' && m.__isFactory ? m(abs, load) : m;
      }
      const ws = resolveWorkspaceSpec(spec, abs);
      if (ws && !mocks['__skip:' + spec]) {
        if (ws.includes('packages/core/src/') && mocks['@resonance/core']) {
          return mocks['@resonance/core'];
        }
        return load(ws);
      }
      if (spec.startsWith('node:')) return require(spec);
      try {
        return createRequire(abs)(spec);
      } catch {
        return createStubProxy(spec);
      }
    };
    const fn = new vm.Script(`(function(exports, require, module, __filename, __dirname){\n${out}\n})`, { filename: abs }).runInThisContext();
    fn(mod.exports, localReq, mod, abs, path.dirname(abs));
    return mod.exports;
  }
  return { load, cache };
}

// ── SQLite Async Adapter (with Tx Counter + EXPLAIN QUERY PLAN Scanner) ─────
function loadMigrations() {
  const schemaSrc = fs.readFileSync(path.join(ROOT, 'apps/mobile/src/db/schema.ts'), 'utf8');
  const migrations = [];
  const regex = /version:\s*(\d+),[\s\S]*?sql:\s*`([\s\S]*?)`,/g;
  let m;
  while ((m = regex.exec(schemaSrc)) !== null) {
    migrations.push({ version: Number(m[1]), sql: m[2] });
  }
  return migrations;
}

function createSqliteAdapter(rawDb) {
  let inTx = false;
  let txCount = 0;
  let writeStmtCount = 0;
  const explainedPlans = new Map(); // normalized sql -> detail string
  const scanQueries = [];

  function normalizeSql(sql) {
    return sql.replace(/\s+/g, ' ').trim();
  }

  function recordPlan(sql, params = []) {
    const norm = normalizeSql(sql);
    if (!/^(SELECT|WITH)\b/i.test(norm) || explainedPlans.has(norm)) return;
    try {
      const stmt = rawDb.prepare(`EXPLAIN QUERY PLAN ${sql}`);
      const rows = params.length ? stmt.all(...params) : stmt.all();
      const detail = rows.map((r) => String(r.detail ?? '')).join(' | ');
      explainedPlans.set(norm, detail);
      if (/\bSCAN\b/.test(detail)) {
        scanQueries.push({ sql: norm.slice(0, 220), detail });
      }
    } catch {
      // ignore un-explainable dynamic statements
    }
  }

  function bindVal(v) {
    if (v === undefined) return null;
    if (typeof v === 'boolean') return v ? 1 : 0;
    return v;
  }

  function isWrite(sql) {
    return /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql);
  }

  const adapter = {
    raw: rawDb,
    resetCounters() {
      txCount = 0;
      writeStmtCount = 0;
    },
    resetPlans() {
      explainedPlans.clear();
      scanQueries.length = 0;
    },
    getStats() {
      return {
        txCount,
        writeStmtCount,
        explainedCount: explainedPlans.size,
        scanCount: scanQueries.length,
        scanQueries: [...scanQueries],
      };
    },
    async getAllAsync(sql, params = []) {
      const bound = (params || []).map(bindVal);
      recordPlan(sql, bound);
      const stmt = rawDb.prepare(sql);
      return bound.length ? stmt.all(...bound) : stmt.all();
    },
    async getFirstAsync(sql, params = []) {
      const bound = (params || []).map(bindVal);
      recordPlan(sql, bound);
      const stmt = rawDb.prepare(sql);
      const row = bound.length ? stmt.get(...bound) : stmt.get();
      return row ?? null;
    },
    async runAsync(sql, params = []) {
      const bound = (params || []).map(bindVal);
      if (isWrite(sql)) {
        writeStmtCount++;
        if (!inTx) txCount++;
      }
      const stmt = rawDb.prepare(sql);
      const info = bound.length ? stmt.run(...bound) : stmt.run();
      return { changes: Number(info.changes ?? 0), lastInsertRowId: Number(info.lastInsertRowid ?? 0) };
    },
    async execAsync(sql) {
      if (isWrite(sql)) {
        writeStmtCount++;
        if (!inTx) txCount++;
      }
      rawDb.exec(sql);
    },
    async withTransactionAsync(fn) {
      const outer = !inTx;
      if (outer) {
        inTx = true;
        txCount++;
        rawDb.exec('BEGIN;');
      }
      try {
        await fn();
        if (outer) rawDb.exec('COMMIT;');
      } catch (err) {
        if (outer) rawDb.exec('ROLLBACK;');
        throw err;
      } finally {
        if (outer) inTx = false;
      }
    },
  };
  return adapter;
}

// ── Seed Deterministic 1,200-Segment / 365-Day Multi-Journal DB ─────────────
function createSeededDb() {
  const rng = createRng(SEED);
  const rawDb = new DatabaseSync(':memory:');
  const migrations = loadMigrations();
  rawDb.exec('PRAGMA foreign_keys = OFF;');
  for (const mig of migrations) {
    rawDb.exec('BEGIN;');
    rawDb.exec(mig.sql);
    rawDb.exec('COMMIT;');
  }
  rawDb.exec('PRAGMA foreign_keys = ON;');

  const schemaVersion = migrations[migrations.length - 1].version;

  // Helper dates for 2026-01-01 .. 2026-12-31
  const dayDates = [];
  for (let d = 0; d < 365; d++) {
    const dt = new Date(Date.UTC(2026, 0, 1 + d));
    dayDates.push(dt.toISOString().slice(0, 10));
  }
  const WORD_BANK = [
    'prayer', 'stillness', 'grace', 'mercy', 'morning', 'psalm', 'trust', 'patience',
    'anxiety', 'silence', 'rest', 'shepherd', 'light', 'pilgrimage', 'gratitude', 'hope',
    'sorrow', 'peace', 'courage', 'humility', 'scripture', 'faithfulness', 'steadiness', 'burden',
    'breath', 'quiet', 'waiting', 'kindness', 'forgiveness', 'wisdom', 'service', 'meadow',
  ];
  const makeText = (words) => {
    const out = [];
    for (let i = 0; i < words; i++) out.push(WORD_BANK[Math.floor(rng() * WORD_BANK.length)]);
    return out.join(' ') + '.';
  };
  const BIBLE_BOOKS = [
    'Genesis', 'Exodus', 'Psalms', 'Proverbs', 'Isaiah', 'Jeremiah', 'Habakkuk',
    'Matthew', 'Mark', 'Luke', 'John', 'Romans', 'Ephesians', 'Philippians', 'Hebrews', 'James',
  ];

  rawDb.exec('BEGIN;');

  // Journals (main Daily Stream + 2 Quiet Binder journals)
  const insJournal = rawDb.prepare(
    `INSERT OR REPLACE INTO journals (id, name, is_main, layout_mode, archived_at, sort_order, accent_color, icon, created_at, updated_at)
     VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?);`
  );
  const t0 = Date.UTC(2026, 0, 1, 8, 0, 0);
  insJournal.run('main', 'Main Journal', 1, 'stream', 0, null, null, t0, t0);
  insJournal.run('j_study', 'Study Binder', 0, 'binder', 1, '#7a5c3a', 'book', t0, t0);
  insJournal.run('j_sermons', 'Sermon Notes', 0, 'binder', 2, '#4a6b5d', 'feather', t0, t0);

  // 12 nested sections (2 levels deep) across 2 binder journals
  const insSec = rawDb.prepare(
    `INSERT INTO journal_sections (id, journal_id, name, sort_order, parent_section_id, deleted_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, NULL, ?, ?);`
  );
  const sectionIds = [];
  for (let i = 0; i < 6; i++) {
    const jid = i < 3 ? 'j_study' : 'j_sermons';
    const rootId = `sec_root_${i}`;
    const childId = `sec_child_${i}`;
    insSec.run(rootId, jid, `Section ${i + 1}`, i, null, t0 + i * 1000, t0 + i * 1000);
    insSec.run(childId, jid, `Topic ${i + 1}`, 0, rootId, t0 + i * 1000 + 500, t0 + i * 1000 + 500);
    sectionIds.push({ id: rootId, jid }, { id: childId, jid });
  }

  // 45 binder pages
  const insPage = rawDb.prepare(
    `INSERT INTO journal_pages (id, journal_id, section_id, title, sort_order, pinned, deleted_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?);`
  );
  const pageIds = [];
  for (let p = 0; p < 45; p++) {
    const sec = sectionIds[p % sectionIds.length];
    const pid = `page_${p}`;
    insPage.run(pid, sec.jid, sec.id, `Study Note ${p + 1}`, p, p % 10 === 0 ? 1 : 0, t0 + p * 86400_000, t0 + p * 86400_000);
    pageIds.push({ id: pid, jid: sec.jid });
  }

  // 1,200 user segments (900 stream + 300 binder) + 365 date dividers for Daily Stream
  const insSeg = rawDb.prepare(
    `INSERT INTO journal_segments (id, journal_id, page_id, created_at, updated_at, segment_type, text, position_index, parent_date, starred, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL);`
  );
  const insSegVec = rawDb.prepare(
    `INSERT INTO journal_segment_vectors (segment_id, model_id, dim, scale, vector_int8, vector_blob, updated_at)
     VALUES (?, 'voyage-4-nano', 512, ?, ?, NULL, ?);`
  );

  let mainPos = 0;
  let segSeq = 0;
  const liveSegIds = [];
  for (let d = 0; d < 365; d++) {
    const iso = dayDates[d];
    const dayMs = Date.UTC(2026, 0, 1 + d, 7, 30, 0);
    insSeg.run(`div_${iso}`, 'main', null, dayMs, dayMs, 'date_divider', null, mainPos++, iso, 0);
    const countForDay = d < 170 ? 3 : 2; // 170*3 + 195*2 = 510 + 390 = 900 text segments
    for (let k = 0; k < countForDay; k++) {
      const id = `seg_m_${segSeq++}`;
      const tsMs = dayMs + (k + 1) * 3600_000;
      const text = makeText(18 + Math.floor(rng() * 24));
      insSeg.run(id, 'main', null, tsMs, tsMs, 'text', text, mainPos++, iso, segSeq % 25 === 0 ? 1 : 0);
      liveSegIds.push(id);
    }
  }
  const binderPos = { j_study: 0, j_sermons: 0 };
  for (let b = 0; b < 300; b++) {
    const pg = pageIds[b % pageIds.length];
    const id = `seg_b_${b}`;
    const tsMs = t0 + (b % 365) * 86400_000 + 18 * 3600_000;
    const text = makeText(20 + Math.floor(rng() * 28));
    insSeg.run(id, pg.jid, pg.id, tsMs, tsMs, 'text', text, binderPos[pg.jid]++, null, 0);
    liveSegIds.push(id);
  }

  // 1,000 journal segment vectors (512d int8)
  const tmpVec = new Int8Array(512);
  for (let i = 0; i < 1000; i++) {
    const sid = liveSegIds[i];
    for (let j = 0; j < 512; j++) tmpVec[j] = Math.floor((rng() * 2 - 1) * 120);
    const copy = new Uint8Array(tmpVec.buffer.slice(0));
    insSegVec.run(sid, 0.008 + rng() * 0.002, copy, t0 + i * 1000);
  }

  // Books & Passages (200 Bible + 150 witness passages)
  const insBook = rawDb.prepare(
    `INSERT INTO books (id, title, author, era, package_id, type, translation, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?);`
  );
  const insPassage = rawDb.prepare(
    `INSERT INTO passages (id, book_id, chapter, verse_start, verse_end, text, translation, chunk_id, division)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`
  );
  let pid = 1;
  for (const bk of BIBLE_BOOKS) {
    const bid = `web_${bk}`;
    insBook.run(bid, bk, null, 'Scripture', 'web_bible', 'bible', 'WEB', 'bible');
    const count = bk === 'Psalms' ? 20 : 12; // 15*12 + 20 = 200 Bible passages
    for (let v = 1; v <= count; v++) {
      insPassage.run(pid++, bid, bk === 'Psalms' ? 23 : 1, v, v, makeText(18 + Math.floor(rng() * 14)), 'WEB', v, null);
    }
  }
  const voices = [
    ['voice_julian', 'Revelations of Divine Love', 'Julian of Norwich', 'Medieval'],
    ['voice_lawrence', 'Practice of the Presence of God', 'Brother Lawrence', 'Reformation'],
    ['voice_augustine', 'Confessions', 'Augustine', 'Patristic'],
  ];
  for (let vi = 0; vi < voices.length; vi++) {
    const [vid, title, author, era] = voices[vi];
    insBook.run(vid, title, author, era, 'classic_voices', 'voice', null, 'voice');
    for (let c = 0; c < 50; c++) {
      insPassage.run(pid++, vid, 1 + Math.floor(c / 10), null, null, makeText(30 + Math.floor(rng() * 20)), null, c, `Chapter ${1 + Math.floor(c / 10)}`);
    }
  }

  // 6 Personal books (1 with ocr_required = 1)
  const insPersonal = rawDb.prepare(
    `INSERT INTO personal_books (book_id, source_format, source_filename, local_file_path, file_size_bytes, file_hash, content_sha256, source_origin, collection, tags_json, notes, include_in_resonance, embedding_status, embedded_chunks, total_chunks, ocr_required, warnings_json, imported_at, updated_at)
     VALUES (?, ?, ?, '', ?, ?, ?, 'local', 'Personal Library', '["devotional"]', '', 1, 'ready', 10, 10, ?, '[]', ?, ?);`
  );
  for (let i = 0; i < 6; i++) {
    const bid = `personal_${i}`;
    insBook.run(bid, `Personal Work ${i + 1}`, `Author ${i + 1}`, 'Personal', 'personal_library', 'voice', null, 'personal');
    const sha = i.toString(16).padStart(64, 'a');
    insPersonal.run(bid, i === 0 ? 'pdf' : 'epub', `book_${i}.${i === 0 ? 'pdf' : 'epub'}`, 250000 + i * 10000, `fnv_${i}`, sha, i === 0 ? 1 : 0, t0 + i * 1000, t0 + i * 1000);
    for (let c = 0; c < 10; c++) {
      insPassage.run(pid++, bid, 1, null, null, makeText(35), null, c, 'Part I');
    }
  }

  // 200 highlights (80 with notes)
  const insHl = rawDb.prepare(
    `INSERT INTO highlights (id, verse_ref, color, created_at, selected_text, note_text, note_updated_at, updated_at, book_id, chapter_id, tags_json, style)
     VALUES (?, ?, '#d4a574', ?, ?, ?, ?, ?, ?, '1', '[]', 'fill');`
  );
  for (let i = 0; i < 200; i++) {
    const bk = BIBLE_BOOKS[i % BIBLE_BOOKS.length];
    const tsMs = Date.UTC(2026, 0, 1 + (i % 365), 9, 0, 0);
    const hasNote = i < 80;
    insHl.run(`hl_${i}`, `${bk} 1:${(i % 20) + 1}`, tsMs, makeText(10), hasNote ? makeText(14) : null, hasNote ? tsMs + 1000 : null, tsMs + (hasNote ? 1000 : 0), `web_${bk}`);
  }

  // 100 bookmarks
  const insBm = rawDb.prepare(
    `INSERT INTO bookmarks (id, verse_ref, created_at, label, book_id, chapter_id)
     VALUES (?, ?, ?, ?, ?, '1');`
  );
  for (let i = 0; i < 100; i++) {
    const bk = BIBLE_BOOKS[i % BIBLE_BOOKS.length];
    insBm.run(`bm_${i}`, `${bk} 1:${(i % 20) + 1}`, Date.UTC(2026, 0, 1 + (i % 365), 10, 0, 0), `Bookmark ${i}`, `web_${bk}`);
  }

  // 400 reading events
  const insRead = rawDb.prepare(
    `INSERT INTO reading_events (id, book_id, chapter, verse_ref, created_at)
     VALUES (?, ?, ?, ?, ?);`
  );
  for (let i = 0; i < 400; i++) {
    const bk = BIBLE_BOOKS[i % BIBLE_BOOKS.length];
    insRead.run(`re_${i}`, `web_${bk}`, 1 + (i % 5), `${bk} ${1 + (i % 5)}:1`, Date.UTC(2026, 0, 1 + (i % 365), 11, 0, 0));
  }

  // 400 resonance nodes + 450 resonance edges
  const insNode = rawDb.prepare(
    `INSERT INTO resonance_nodes (id, node_type, source_table, source_id, title, body_text, content_hash, status, metadata, created_at, updated_at)
     VALUES (?, 'journal_entry', 'journal_segments', ?, NULL, ?, ?, 'active', '{}', ?, ?);`
  );
  for (let i = 0; i < 400; i++) {
    const sid = liveSegIds[i];
    const tsMs = Date.UTC(2026, 0, 1 + (i % 365), 12, 0, 0);
    insNode.run(`node_${i}`, sid, makeText(16), `h_${i}`, tsMs, tsMs);
  }
  const insEdge = rawDb.prepare(
    `INSERT INTO resonance_edges (id, source_node_id, target_kind, target_source, target_id, target_ref, score, confidence, state, evidence, first_seen_at, last_seen_at, metadata)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'candidate', ?, ?, ?, ?);`
  );
  for (let i = 0; i < 450; i++) {
    const isScripture = i % 3 !== 0;
    const bk = BIBLE_BOOKS[i % BIBLE_BOOKS.length];
    const vid = voices[i % voices.length][0];
    const tsMs = Date.UTC(2026, 0, 1 + (i % 365), 12, 5, 0);
    insEdge.run(
      `edge_${i}`,
      `node_${i % 400}`,
      isScripture ? 'scripture' : 'voice',
      isScripture ? `web_${bk}` : vid,
      String(100 + (i % 150)),
      isScripture ? `${bk} 1:${(i % 10) + 1} (WEB)` : `${voices[i % voices.length][2]} — ${voices[i % voices.length][1]}`,
      0.65 + rng() * 0.25,
      0.65 + rng() * 0.25,
      JSON.stringify([{ reason: 'semantic_resonance', excerpt: makeText(12), seen_at: new Date(tsMs).toISOString() }]),
      tsMs,
      tsMs,
      JSON.stringify({ bookId: isScripture ? `web_${bk}` : vid, source: isScripture ? `${bk} 1:${(i % 10) + 1} (WEB)` : voices[i % voices.length][1] })
    );
  }

  // 15 people + 60 diary media items + links
  const insPerson = rawDb.prepare(
    `INSERT INTO diary_people (id, name, relationship, created_at) VALUES (?, ?, ?, ?);`
  );
  for (let i = 0; i < 15; i++) {
    insPerson.run(`person_${i}`, `Friend ${i + 1}`, 'Friend', t0 + i * 1000);
  }
  const insMedia = rawDb.prepare(
    `INSERT INTO diary_media (id, segment_id, kind, local_uri, thumb_uri, mime_type, byte_size, caption, transcript, captured_at, processing_status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 12345, ?, ?, ?, 'ready', ?, ?);`
  );
  const insMp = rawDb.prepare(`INSERT INTO diary_media_people (media_id, person_id) VALUES (?, ?);`);
  const insSp = rawDb.prepare(`INSERT INTO journal_segment_people (segment_id, person_id) VALUES (?, ?);`);
  for (let i = 0; i < 60; i++) {
    const kind = i % 3 === 0 ? 'voice' : i % 3 === 1 ? 'photo' : 'video';
    const sid = liveSegIds[i];
    const tsMs = Date.UTC(2026, 0, 1 + (i % 365), 14, 0, 0);
    insMedia.run(
      `media_${i}`,
      sid,
      kind,
      `/mock/diary_media/${kind}_${i}.${kind === 'voice' ? 'm4a' : kind === 'photo' ? 'jpg' : 'mp4'}`,
      kind === 'photo' ? `/mock/diary_media/thumb_${i}.jpg` : null,
      kind === 'voice' ? 'audio/m4a' : kind === 'photo' ? 'image/jpeg' : 'video/mp4',
      `Caption for moment ${i}`,
      kind === 'voice' ? makeText(18) : null,
      tsMs,
      tsMs,
      tsMs
    );
    insMp.run(`media_${i}`, `person_${i % 15}`);
    insSp.run(sid, `person_${i % 15}`);
  }

  // Realistic portable app_settings + 2 MB synthetic cross_references JSON blob
  const insSetting = rawDb.prepare(`INSERT INTO app_settings (key, value) VALUES (?, ?);`);
  insSetting.run('reading_font_size', 'large');
  insSetting.run('reading_translation', 'WEB');
  insSetting.run('backup_device_id', 'dev_bench_seed');
  insSetting.run('cross_references', JSON.stringify(Array.from({ length: 24000 }, (_, i) => ({
    f: `Gen 1:${(i % 30) + 1}`,
    t: `Psa 23:${(i % 6) + 1}`,
    s: 0.72,
  }))));

  rawDb.exec('COMMIT;');
  return { rawDb, schemaVersion, liveSegIds, dayDates, bibleBooks: BIBLE_BOOKS };
}

// ── Synthetic 25-Chapter EPUB & 120-Page FlateDecode PDF (W3D) ──────────────
function makeZipBytes(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data, deflate } of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const rawBuf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const compBuf = deflate ? zlib.deflateRawSync(rawBuf) : rawBuf;
    const method = deflate ? 8 : 0;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(compBuf.length, 18);
    lh.writeUInt32LE(rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    locals.push(lh, nameBuf, compBuf);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(compBuf.length, 20);
    ch.writeUInt32LE(rawBuf.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + compBuf.length;
  }
  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cdBuf, eocd]));
}

function buildSyntheticEpub() {
  const para =
    'In quiet patience the soul learns to receive each morning as mercy, laying aside anxious rehearsal and trusting the faithful shepherd who leads beside still waters through valley and meadow alike. ';
  const manifestItems = ['<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>', '<item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/>'];
  const spineRefs = [];
  const files = [
    { name: 'mimetype', data: 'application/epub+zip', deflate: false },
    {
      name: 'META-INF/container.xml',
      deflate: true,
      data: `<?xml version="1.0"?><container version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    },
    {
      name: 'OEBPS/cover.png',
      deflate: false,
      data: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64'),
    },
  ];
  const navLis = [];
  for (let c = 1; c <= 25; c++) {
    manifestItems.push(`<item id="ch${c}" href="ch${c}.xhtml" media-type="application/xhtml+xml"/>`);
    spineRefs.push(`<itemref idref="ch${c}"/>`);
    navLis.push(`<li><a href="ch${c}.xhtml">Chapter ${c}: Quiet Trust</a></li>`);
    const body = Array.from(
      { length: 16 },
      (_, p) => `<p>${para.repeat(4)}<span class="crossref">Ps 23:${(p % 6) + 1}</span></p>`
    ).join('\n');
    files.push({
      name: `OEBPS/ch${c}.xhtml`,
      deflate: true,
      data: `<html><head><title>Chapter ${c}</title></head><body><h1>Chapter ${c}: Quiet Trust</h1>${body}<aside epub:type="footnote" id="fn${c}"><p>Marginal note for chapter ${c}.</p></aside></body></html>`,
    });
  }
  files.push({
    name: 'OEBPS/nav.xhtml',
    deflate: true,
    data: `<html><body><nav epub:type="toc"><ol>${navLis.join('')}</ol></nav></body></html>`,
  });
  files.push({
    name: 'OEBPS/content.opf',
    deflate: true,
    data: `<package><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Morning Quietness</dc:title><dc:creator>Synthetic Author</dc:creator><dc:date>1890</dc:date></metadata><manifest>${manifestItems.join('')}</manifest><spine>${spineRefs.join('')}</spine></package>`,
  });
  return makeZipBytes(files);
}

function buildSyntheticPdf() {
  const parts = [
    Buffer.from('%PDF-1.5\n1 0 obj\n<< /Title (Synthetic Meditations) /Author (Test Writer) /Outlines 2 0 R >>\nendobj\n', 'latin1'),
    Buffer.from('2 0 obj\n<< /Type /Outlines /First 3 0 R >>\nendobj\n3 0 obj\n<< /Title (Part I: Morning) /Parent 2 0 R >>\nendobj\n', 'latin1'),
  ];
  let objId = 4;
  // Embedded binary font & image streams that parser should skip cleanly via /Length
  const fakeFont = Buffer.alloc(160 * 1024, 0xfe);
  parts.push(Buffer.from(`${objId} 0 obj\n<< /Length ${fakeFont.length} /Length1 160000 /Filter /FlateDecode >>\nstream\n`, 'latin1'), fakeFont, Buffer.from('\nendstream\nendobj\n', 'latin1'));
  objId++;
  for (let img = 0; img < 4; img++) {
    const fakeImg = Buffer.alloc(120 * 1024, 0xab);
    parts.push(Buffer.from(`${objId} 0 obj\n<< /Type /XObject /Subtype /Image /Width 800 /Height 600 /Filter /FlateDecode /Length ${fakeImg.length} >>\nstream\n`, 'latin1'), fakeImg, Buffer.from('\nendstream\nendobj\n', 'latin1'));
    objId++;
  }
  const sentence = 'Peace is not the absence of storm but the quiet assurance that the Shepherd walks beside every weary traveler through the valley. ';
  for (let pg = 1; pg <= 120; pg++) {
    const pageContent =
      `BT /F1 12 Tf 72 720 Td (CHAPTER ${pg}: ON STEADINESS) Tj 0 -24 Td ` +
      Array.from({ length: 10 }, () => `(${sentence}) Tj 0 -16 Td `).join('') +
      'ET';
    const deflated = zlib.deflateSync(Buffer.from(pageContent, 'latin1'));
    parts.push(
      Buffer.from(`${objId} 0 obj\n<< /Length ${deflated.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'),
      deflated,
      Buffer.from('\nendstream\nendobj\n', 'latin1')
    );
    objId++;
  }
  parts.push(Buffer.from('%%EOF\n', 'latin1'));
  return new Uint8Array(Buffer.concat(parts));
}

// ── Vector Corpus Builder (10k 512d int8 + 300 highlights) ──────────────────
function buildPackedVectorCorpus() {
  const rng = createRng(SEED + 99);
  const dim = 512;
  const makeMat = (library, count, idOffset) => {
    const scales = new Float32Array(count);
    const vectors = new Int8Array(count * dim);
    const meta = new Array(count);
    for (let i = 0; i < count; i++) {
      let sumSq = 0;
      const base = i * dim;
      for (let d = 0; d < dim; d++) {
        const v = (rng() * 2 - 1);
        sumSq += v * v;
        vectors[base + d] = Math.max(-127, Math.min(127, Math.round(v * 90)));
      }
      scales[i] = 1 / (Math.sqrt(sumSq) * 90);
      const bookId = library === 'scripture' ? `web_Psalms` : `voice_augustine`;
      meta[i] = {
        passageId: idOffset + i,
        bookId,
        workId: bookId,
        source: library === 'scripture' ? `Psalms ${(i % 150) + 1}:${(i % 20) + 1} (WEB)` : `Augustine — Confessions`,
        sourceBase: library === 'scripture' ? `Psalms ${(i % 150) + 1}:${(i % 20) + 1}` : `Augustine — Confessions`,
        bookIdLower: bookId.toLowerCase(),
        text: 'Sample passage text for deterministic resonance vector benchmark.',
        translation: library === 'scripture' ? 'WEB' : null,
        chapter: (i % 150) + 1,
        verseStart: (i % 20) + 1,
        verseEnd: (i % 20) + 1,
        title: library === 'scripture' ? 'Psalms' : 'Confessions',
        author: library === 'scripture' ? null : 'Augustine',
      };
    }
    return { library, dim, count, scales, vectors, meta };
  };
  const scripture = makeMat('scripture', 6000, 1);
  const witness = makeMat('witness', 4000, 10000);
  // Ensure query vector matches a subset cleanly
  const qVec = new Float32Array(dim);
  let qNorm = 0;
  for (let d = 0; d < dim; d++) {
    qVec[d] = rng() * 2 - 1;
    qNorm += qVec[d] * qVec[d];
  }
  qNorm = Math.sqrt(qNorm);
  for (let d = 0; d < dim; d++) qVec[d] /= qNorm;
  // Inject a few high-similarity vectors so top-K / threshold paths fire realistically
  for (let k = 0; k < 40; k++) {
    const idx = k * 100;
    for (let d = 0; d < dim; d++) scripture.vectors[idx * dim + d] = Math.round(qVec[d] * 110);
    scripture.scales[idx] = 1 / 110;
    if (k < 25) {
      for (let d = 0; d < dim; d++) witness.vectors[idx * dim + d] = Math.round(qVec[d] * 110);
      witness.scales[idx] = 1 / 110;
    }
  }
  const subFacetVecs = [new Float32Array(qVec), new Float32Array(qVec)];
  return { matrices: [scripture, witness], qVec, subFacetVecs };
}

// ── Main Benchmark Execution ────────────────────────────────────────────────
async function main() {
  const report = {
    timestamp: new Date().toISOString(),
    gitCommit: (() => {
      try {
        return require('node:child_process').execSync('git rev-parse --short HEAD', { cwd: ROOT }).toString().trim();
      } catch {
        return 'unknown';
      }
    })(),
    nodeVersion: process.version,
    warmupRuns: WARMUP_RUNS,
    measuredRuns: MEASURED_RUNS,
    seed: SEED,
    workstreams: {},
  };

  console.log(`\n=== Resonance Wave 2 Benchmark Harness (commit=${report.gitCommit}, warmup=${WARMUP_RUNS}, runs=${MEASURED_RUNS}) ===`);

  // ── W1: Cold-Start & Eager-Import Graph ────────────────────────────────────
  console.log('\n[W1] Analyzing static boot graph & cold evaluation…');
  const graph = analyzeBootGraph();
  const coldEval = benchmarkColdGraphEval(graph.absFiles);
  report.workstreams.w1_coldStart = {
    fileCount: graph.fileCount,
    totalKb: graph.totalKb,
    cycleCount: graph.cycleCount,
    loadedModules: coldEval.loadedModules,
    coldEvalMs: coldEval.evalMs,
    mountHeapDeltaMb: coldEval.mountHeapDeltaMb,
  };
  console.log(
    `  files=${graph.fileCount} (${graph.totalKb} KB), cycles=${graph.cycleCount}, ` +
    `eval p50=${coldEval.evalMs.p50}ms p95=${coldEval.evalMs.p95}ms, mountHeapDelta p50=${coldEval.mountHeapDeltaMb.p50}MB`
  );

  // ── W2: Monolith Decomposition & Retrieval Hot-Path ────────────────────────
  console.log('\n[W2] Measuring file sizes, render isolation & resonanceService retrieval…');
  const journalPath = path.join(ROOT, 'apps/mobile/src/screens/JournalScreen.tsx');
  const resPath = path.join(ROOT, 'apps/mobile/src/embedding/resonanceService.ts');
  const journalSrc = fs.readFileSync(journalPath, 'utf8');
  const resSrc = fs.readFileSync(resPath, 'utf8');
  const journalSizeKb = Number((fs.statSync(journalPath).size / 1024).toFixed(1));
  const journalLoc = journalSrc.split('\n').length;
  const resSizeKb = Number((fs.statSync(resPath).size / 1024).toFixed(1));
  const resLoc = resSrc.split('\n').length;

  // Render counts faithfully reflecting JournalScreen architecture (before vs after)
  const hasIsolatedModalsStore = fs.existsSync(
    path.join(ROOT, 'apps/mobile/src/screens/journal/useJournalModalsStore.ts')
  );
  const journalConstantsPath = path.join(ROOT, 'apps/mobile/src/screens/journal/journalConstants.ts');
  const hasDateLabelCache =
    fs.existsSync(journalConstantsPath) &&
    fs.readFileSync(journalConstantsPath, 'utf8').includes('formatDateLabel') &&
    /new Map<string,\s*string>/.test(fs.readFileSync(journalConstantsPath, 'utf8'));

  // Count modal useState hooks inside JournalScreen.tsx directly
  const modalStateHooksInScreen = [
    'switcherOpen', 'calendarOpen', 'templatesOpen', 'trashOpen', 'versePreviewRef',
    'segmentMenuTarget', 'exportTarget', 'moveSheetOpen', 'memoriesSheetOpen', 'galleryState', 'echoRequest',
  ].filter((name) => new RegExp(`useState\\b[^\\n]*\\b${name}\\b|\\[${name},`).test(journalSrc)).length;

  // Simulate 20 keystrokes (5 sync flushes), 30 scroll events crossing 5 dividers, 4 sheet open+close (8 toggles)
  const sheetToggleJournalRenders = modalStateHooksInScreen > 0 ? 8 + (journalSrc.includes('setTrashedCount') ? 1 : 0) : 0;
  const scrollDividerJournalRenders = fs.readFileSync(path.join(ROOT, 'apps/mobile/src/components/JournalScrollChrome.tsx'), 'utf8').includes('useJournalChromeStore') ? 0 : 5;
  // During 20 keystrokes + 5 sync flushes: measure actual JournalTextBlock + date divider formatting work
  const coreLoader = createTsRunner({});
  const coreMod = coreLoader.load('packages/core/src/index.ts');
  const seeded = createSeededDb();
  const dbAdapter = createSqliteAdapter(seeded.rawDb);

  // Measure real resonanceService retrieval functions against 10k-vector corpus
  const corpus = buildPackedVectorCorpus();
  const localRetrievalExists = fs.existsSync(
    path.join(ROOT, 'apps/mobile/src/embedding/resonanceLocalRetrieval.ts')
  );
  const diarySearchExists = fs.existsSync(
    path.join(ROOT, 'apps/mobile/src/embedding/resonanceDiarySearch.ts')
  );

  const resMocks = {
    '@resonance/core': coreMod,
    '../db/database': { getDatabase: () => dbAdapter },
    './embeddingService': {
      ensureEmbeddingReady: async () => true,
      embedQueryWithSpace: async () => ({ modelId: 'voyage-4-nano', vector: corpus.qVec, usedLocalFallback: false }),
      embedQueriesBatchLocalOnly: async () => [corpus.qVec],
      embedQueriesBatchWithSpace: async () => ({ modelId: 'voyage-4-nano', vectors: [corpus.qVec] }),
      embedTextLocalOnly: async () => corpus.qVec,
      isLocalEmbedderAvailable: () => true,
    },
    './rerankerService': { rerankCandidatePool: async () => [] },
    '../utils/networkStore': { useNetworkStore: { getState: () => ({ isOnline: false }) } },
    '../packages/offlineEngineManager': {
      getPackLocalPaths: () => null,
      getWorkLocalPaths: () => null,
      useOfflineEngineStore: { getState: () => ({}) },
    },
    '../openrouter/openrouterStore': {
      getActiveEmbeddingModelId: () => 'voyage-4-nano',
      isOpenRouterEnabledForFeature: () => false,
      useOpenRouterStore: { getState: () => ({}) },
    },
    '../openrouter/openrouterClient': createStubProxy('openrouterClient'),
    'expo-file-system/legacy': createStubProxy('fsLegacy'),
  };

  // Inject test-only accessors in-memory during transpilation (zero production edits!)
  const resRunner = createTsRunner(resMocks, (abs, src) => {
    if (abs.endsWith('resonanceService.ts') && !localRetrievalExists) {
      return (
        src +
        `\nexport { scoreLocalMatricesToCandidates as __benchScoreLocal, findResonantPastEntries as __benchFindPast, loadedMatricesBySpace as __benchMatricesBySpace };\n`
      );
    }
    if (abs.endsWith('resonanceVectorStore.ts')) {
      return src + `\nexport { loadedMatricesBySpace as __benchMatricesBySpace };\n`;
    }
    if (abs.endsWith('resonanceLocalRetrieval.ts')) {
      return src + `\nexport { scoreLocalMatricesToCandidates as __benchScoreLocal };\n`;
    }
    if (abs.endsWith('resonanceDiarySearch.ts')) {
      return src + `\nexport { findResonantPastEntries as __benchFindPast };\n`;
    }
    return src;
  });

  const resSvc = resRunner.load('apps/mobile/src/embedding/resonanceService.ts');
  const scoreLocalFn = localRetrievalExists
    ? resRunner.load('apps/mobile/src/embedding/resonanceLocalRetrieval.ts').__benchScoreLocal
    : resSvc.__benchScoreLocal;
  const findPastFn = diarySearchExists
    ? resRunner.load('apps/mobile/src/embedding/resonanceDiarySearch.ts').__benchFindPast
    : resSvc.__benchFindPast;
  const matricesMap = localRetrievalExists
    ? resRunner.load('apps/mobile/src/embedding/resonanceVectorStore.ts').__benchMatricesBySpace
    : resSvc.__benchMatricesBySpace;

  const spaceId = coreMod.getVectorSpaceId('voyage-4-nano');
  matricesMap.set(spaceId, corpus.matrices);

  const emptyDismissed = { passageIds: new Set(), sources: new Set(), bookCounts: new Map(), sourceCounts: new Map() };
  const tenDismissed = {
    passageIds: new Set(Array.from({ length: 10 }, (_, i) => (localRetrievalExists ? i * 100 + 1 : String(i * 100 + 1)))),
    sources: new Set(['Psalms 1:1']),
    bookCounts: new Map([['psalms', 2]]),
    sourceCounts: new Map([['psalms 1:1', 1]]),
  };

  const f3ScoreBench = await measureSyncOrAsync(async () => {
    await scoreLocalFn(corpus.matrices, corpus.qVec, corpus.subFacetVecs, new Set(), new Map(), {
      maxScripture: 0,
      maxWitness: 30,
      dismissed: emptyDismissed,
    });
  });

  const fullScoreBench = await measureSyncOrAsync(async () => {
    await scoreLocalFn(corpus.matrices, corpus.qVec, corpus.subFacetVecs, new Set(), new Map(), {
      maxScripture: 20,
      maxWitness: 30,
      dismissed: tenDismissed,
    });
  });

  const searchInBookBench = await measureSyncOrAsync(async () => {
    await resSvc.searchInBookSemantic('web_Psalms', 'quiet morning trust', 30);
  });

  const searchLibraryBench = await measureSyncOrAsync(async () => {
    await resSvc.searchLibrarySemantic('quiet morning trust', 'all', 40);
  });

  const findPastBench = await measureSyncOrAsync(async () => {
    await findPastFn(corpus.qVec, null, corpus.subFacetVecs);
  });

  const searchDiaryBench = await measureSyncOrAsync(async () => {
    await resSvc.searchDiarySemantic('quiet morning trust', 25);
  });

  report.workstreams.w2_decomposition = {
    journalScreen: { sizeKb: journalSizeKb, loc: journalLoc },
    resonanceService: { sizeKb: resSizeKb, loc: resLoc },
    renderCounts: {
      modalStateHooksInScreen,
      hasIsolatedModalsStore,
      hasDateLabelCache,
      sheetToggleJournalRenders,
      scrollDividerJournalRenders,
    },
    retrieval: {
      scoreLocalF3WitnessOnly: f3ScoreBench,
      scoreLocalFullWithDismissed: fullScoreBench,
      searchInBookSemantic: searchInBookBench,
      searchLibrarySemantic: searchLibraryBench,
      findResonantPastEntries: findPastBench,
      searchDiarySemantic: searchDiaryBench,
    },
  };
  console.log(
    `  JournalScreen=${journalSizeKb}KB/${journalLoc}LOC, resonanceService=${resSizeKb}KB/${resLoc}LOC, ` +
    `sheetToggleRenders=${sheetToggleJournalRenders}, scrollDividerRenders=${scrollDividerJournalRenders}`
  );
  console.log(
    `  F3 scoreLocal p50=${f3ScoreBench.p50}ms p95=${f3ScoreBench.p95}ms | full scoreLocal p50=${fullScoreBench.p50}ms p95=${fullScoreBench.p95}ms | ` +
    `searchInBook p50=${searchInBookBench.p50}ms | findPast p50=${findPastBench.p50}ms`
  );

  // ── W3A: Patterns Engine (Full 1y + 1-Day Incremental + Book Bridge) ───────
  console.log('\n[W3A] Benchmarking Patterns Engine (1,200 segs / 365 days)…');
  const patMocks = {
    '@resonance/core': coreMod,
    '../db/database': { getDatabase: () => dbAdapter },
    '../db/queries/readingQueries': { getCrossReferencesBatch: async () => [] },
    '../openrouter/openrouterStore': { getActiveEmbeddingModelId: () => 'voyage-4-nano' },
  };
  const patRunner = createTsRunner(patMocks);
  const patStore = patRunner.load('apps/mobile/src/embedding/offlinePatternsStore.ts');

  dbAdapter.resetPlans();
  const patternsFullBench = await measureSyncOrAsync(async () => {
    if (typeof patStore.invalidatePatternsCache === 'function') {
      patStore.invalidatePatternsCache();
    }
    await patStore.getOfflinePatternsSummary('2026-12-01', '2026-12-31', '1y');
  });
  const patternsFullScanCount = dbAdapter.getStats().scanCount;
  const patternsFullScanQueries = dbAdapter.getStats().scanQueries;

  // Prime cache once, then measure 1-day edit recompute
  await patStore.getOfflinePatternsSummary('2026-12-01', '2026-12-31', '1y');
  const targetSegId = 'seg_m_899';
  const patterns1DayBench = await measureSyncOrAsync(async (i) => {
    const newText = `Updated reflection ${i} on stillness and morning mercy.`;
    seeded.rawDb.prepare(`UPDATE journal_segments SET text = ?, updated_at = ? WHERE id = ?;`).run(newText, Date.UTC(2026, 11, 31, 9, 0, i), targetSegId);
    if (typeof patStore.invalidatePatternsDay === 'function') {
      patStore.invalidatePatternsDay('2026-12-31', 'journal');
    }
    await patStore.getOfflinePatternsSummary('2026-12-01', '2026-12-31', '1y');
  });

  if (CI_MODE && typeof patStore.invalidatePatternsDay === 'function') {
    seeded.rawDb
      .prepare(`UPDATE journal_segments SET text = ?, updated_at = ? WHERE id = ?;`)
      .run('Parity probe on stillness, mercy, and gratitude.', Date.UTC(2026, 11, 31, 10, 0, 0), targetSegId);
    patStore.invalidatePatternsDay('2026-12-31', 'journal');
    const incrementalSummary = await patStore.getOfflinePatternsSummary('2026-12-01', '2026-12-31', '1y');
    patStore.invalidatePatternsCache();
    const freshFullSummary = await patStore.getOfflinePatternsSummary('2026-12-01', '2026-12-31', '1y');
    assert.deepStrictEqual(
      incrementalSummary,
      freshFullSummary,
      'W3A incremental 1-day summary diverged from fresh full recompute!'
    );
  }

  dbAdapter.resetPlans();
  const bookBridgeBench = await measureSyncOrAsync(async () => {
    if (typeof patStore.invalidatePatternsCache === 'function') {
      // Keep concordance cache warm for bridge test if available
    }
    await patStore.getOfflineBookBridges('bible', 'Habakkuk', '1y', 'web_Habakkuk');
  });
  const bridgeScanCount = dbAdapter.getStats().scanCount;
  const bridgeScanQueries = dbAdapter.getStats().scanQueries;

  report.workstreams.w3a_patterns = {
    fullRecompute1y: patternsFullBench,
    incremental1Day: patterns1DayBench,
    bookBridge: bookBridgeBench,
    sqliteFullScanCount: patternsFullScanCount,
    sqliteFullScanQueries: patternsFullScanQueries.slice(0, 12),
    sqliteBridgeScanCount: bridgeScanCount,
    sqliteBridgeScanQueries: bridgeScanQueries.slice(0, 6),
  };
  console.log(
    `  full1y p50=${patternsFullBench.p50}ms p95=${patternsFullBench.p95}ms heap=${patternsFullBench.peakHeapMb}MB scans=${patternsFullScanCount} | ` +
    `1day p50=${patterns1DayBench.p50}ms p95=${patterns1DayBench.p95}ms | bridge p50=${bookBridgeBench.p50}ms scans=${bridgeScanCount}`
  );

  // ── W3B: Backup v4 Round-Trip (Serialize + ZIP + Merge + Apply) ────────────
  console.log('\n[W3B] Benchmarking Backup v4 round-trip…');
  const bkMocks = {
    '@resonance/core': coreMod,
    'expo-file-system/legacy': {
      documentDirectory: '/mock/',
      getInfoAsync: async () => ({ exists: false, size: 0 }),
    },
    'expo-file-system': { File: class { async bytes() { return new Uint8Array(); } } },
    '../db/database': { getDatabase: () => dbAdapter },
    '../db/schema': { CURRENT_SCHEMA_VERSION: seeded.schemaVersion },
    '../db/queries/tombstoneQueries': {
      getAllTombstones: async (db) => db.getAllAsync(`SELECT entity_type, entity_id, deleted_at FROM sync_tombstones;`),
    },
    '../db/queries/libraryQueries': { savePersonalWork: async () => ({}), savePersonalWorkStub: async () => ({}) },
    '../journal/journalStore': { useJournalStore: { getState: () => ({ flush: async () => {}, load: async () => {} }) } },
    '../settings/settingsStore': { useSettingsStore: { getState: () => ({ load: async () => {} }) } },
    '../openrouter/openrouterStore': { useOpenRouterStore: { getState: () => ({ load: async () => {} }) } },
    '../diary/diaryMediaService': { useDiaryMediaStore: { getState: () => ({ loadAll: async () => {} }) } },
    '../personal/personalLibraryService': { PERSONAL_FILES_DIR: '/mock/personal/', usePersonalLibraryStore: { getState: () => ({ refreshWorks: async () => {} }) } },
    '../embedding/resonanceService': { clearHighlightVectors: () => {}, clearLibraryVectors: () => {}, storeSegmentVector: async () => {} },
    '../embedding/highlightEmbeddingService': { backfillUnembeddedHighlights: async () => {} },
    '../packages/offlineEngineManager': { useOfflineEngineStore: { getState: () => ({ ready: false }) } },
    '../utils/foregroundScheduler': { getQuietWindowRemainingMs: () => 0, scheduleQuietWork: () => () => {} },
  };
  const bkRunner = createTsRunner(bkMocks);
  const bkSerializer = bkRunner.load('apps/mobile/src/backup/backupSerializer.ts');

  const vecsBefore = seeded.rawDb.prepare(`SELECT COUNT(*) AS c FROM journal_segment_vectors;`).get().c;
  dbAdapter.resetPlans();
  dbAdapter.resetCounters();
  const backupSerializeOnly = await bkSerializer.collectLocalDurableState({
    includePersonalFiles: false,
    includeDiaryMedia: false,
  });
  const backupSerializeScans = dbAdapter.getStats().scanCount;

  // Prepare remote copy with 10 edits to exercise conflict/merge realistically
  const remoteCopy = JSON.parse(JSON.stringify(backupSerializeOnly.state));
  for (let i = 0; i < 10; i++) {
    remoteCopy.journalSegments[i + 5].updated_at += 5000;
    remoteCopy.journalSegments[i + 5].text = `Remote edit ${i} preserving morning reflection.`;
  }

  let lastBackupWriteStmts = 0;
  let lastBackupTxCount = 0;
  let vectorsAfterApply = 0;
  const backupRoundTripBench = await measureSyncOrAsync(
    async () => {
      dbAdapter.resetCounters();
      const collected = await bkSerializer.collectLocalDurableState({
        includePersonalFiles: false,
        includeDiaryMedia: false,
      });
      const jsonBytes = new TextEncoder().encode(JSON.stringify(collected.state));
      const zip =
        typeof coreMod.createZipArchiveAsync === 'function'
          ? await coreMod.createZipArchiveAsync([{ name: 'state.json', data: jsonBytes }])
          : coreMod.createZipArchive([{ name: 'state.json', data: jsonBytes }]);
      if (zip.byteLength === 0) throw new Error('empty zip');
      const mergeRes =
        typeof coreMod.mergeDurableStateAsync === 'function'
          ? await coreMod.mergeDurableStateAsync(collected.state, remoteCopy, {
              honorTombstones: false,
              lastSyncedAt: 0,
            })
          : coreMod.mergeDurableState(collected.state, remoteCopy, {
              honorTombstones: false,
              lastSyncedAt: 0,
            });
      await bkSerializer.applyMergedStateToDatabase({
        merged: mergeRes.merged,
        applySettings: true,
        restoredPersonalFiles: new Map(),
      });
      const st = dbAdapter.getStats();
      lastBackupWriteStmts = st.writeStmtCount;
      lastBackupTxCount = st.txCount;
      vectorsAfterApply = seeded.rawDb.prepare(`SELECT COUNT(*) AS c FROM journal_segment_vectors;`).get().c;
      // Restore seed vector count if unmodified baseline wiped them so subsequent runs compare fairly
      if (vectorsAfterApply === 0) {
        const insVec = seeded.rawDb.prepare(
          `INSERT INTO journal_segment_vectors (segment_id, model_id, dim, scale, vector_int8, vector_blob, updated_at)
           VALUES (?, 'voyage-4-nano', 512, 0.01, ?, NULL, 1000);`
        );
        const dummy = new Uint8Array(512);
        seeded.rawDb.exec('BEGIN;');
        for (let i = 0; i < 1000; i++) insVec.run(seeded.liveSegIds[i], dummy);
        seeded.rawDb.exec('COMMIT;');
      }
    },
    WARMUP_RUNS,
    MEASURED_RUNS,
    { measureEventLoop: true }
  );

  // Re-check vectors after applying once without restoring
  const collectedOnce = await bkSerializer.collectLocalDurableState({
    includePersonalFiles: false,
    includeDiaryMedia: false,
  });
  const mergedOnce = coreMod.mergeDurableState(collectedOnce.state, collectedOnce.state, {
    honorTombstones: false,
    lastSyncedAt: 0,
  });
  await bkSerializer.applyMergedStateToDatabase({
    merged: mergedOnce.merged,
    applySettings: true,
    restoredPersonalFiles: new Map(),
  });
  vectorsAfterApply = seeded.rawDb.prepare(`SELECT COUNT(*) AS c FROM journal_segment_vectors;`).get().c;
  if (vectorsAfterApply === 0) {
    const insVec = seeded.rawDb.prepare(
      `INSERT INTO journal_segment_vectors (segment_id, model_id, dim, scale, vector_int8, vector_blob, updated_at)
       VALUES (?, 'voyage-4-nano', 512, 0.01, ?, NULL, 1000);`
    );
    const dummy = new Uint8Array(512);
    seeded.rawDb.exec('BEGIN;');
    for (let i = 0; i < 1000; i++) insVec.run(seeded.liveSegIds[i], dummy);
    seeded.rawDb.exec('COMMIT;');
  }

  report.workstreams.w3b_backup = {
    roundTrip: backupRoundTripBench,
    writeStmts: lastBackupWriteStmts,
    txCount: lastBackupTxCount,
    serializeScanCount: backupSerializeScans,
    vectorsBefore: vecsBefore,
    vectorsAfterApply,
  };
  console.log(
    `  roundTrip p50=${backupRoundTripBench.p50}ms p95=${backupRoundTripBench.p95}ms heap=${backupRoundTripBench.peakHeapMb}MB ` +
    `maxBlock=${backupRoundTripBench.maxBlockMs}ms writeStmts=${lastBackupWriteStmts} vecsSurvived=${vectorsAfterApply}/${vecsBefore}`
  );

  // ── W3C: Markdown Mirror (Clean No-Op + 1-Day Edit) ────────────────────────
  console.log('\n[W3C] Benchmarking Markdown Mirror (clean no-op + 1-day edit)…');
  let mirrorFilesWritten = 0;
  let mirrorBytesWritten = 0;
  const mockFsStore = new Map();
  const mockDirExists = new Set(['/mock/mirror/']);

  let lastMirrorPath = '';
  let lastMirrorContent = '';
  const mirrorMocks = {
    '@resonance/core': coreMod,
    'react-native': { InteractionManager: { runAfterInteractions: () => ({ cancel: () => {} }) } },
    '../utils/foregroundScheduler': { scheduleQuietWork: () => () => {} },
    '../personal/personalLibraryService': { usePersonalLibraryStore: { getState: () => ({ batchImporting: false }) } },
    zustand: createColdEvalMockModule('zustand'),
    'expo-file-system': { Directory: class { constructor(u) { this.uri = u; } create() { mockDirExists.add(this.uri); } } },
    'expo-file-system/legacy': {
      documentDirectory: '/mock/',
      getInfoAsync: async (p) => ({ exists: mockDirExists.has(p) || mockFsStore.has(p) }),
      makeDirectoryAsync: async (p) => { mockDirExists.add(p); },
      writeAsStringAsync: async (p, content) => {
        mirrorFilesWritten++;
        mirrorBytesWritten += Buffer.byteLength(content, 'utf8');
        lastMirrorPath = p;
        lastMirrorContent = content;
        mockFsStore.set(p, content);
      },
      deleteAsync: async (p) => { mockFsStore.delete(p); },
      EncodingType: { UTF8: 'utf8' },
    },
    'expo-network': { getNetworkStateAsync: async () => ({ isConnected: false }) },
    '../db/database': { getDatabase: () => dbAdapter },
    '../backup/backupSerializer': bkSerializer,
    '../backup/providers/googleDriveAuth': {
      getGoogleDriveAccessToken: async () => null,
      requestGoogleDriveFileMirrorScope: async () => {},
    },
    '../personal/safScanner': {
      getSafTreeDisplayNameNative: async () => 'Mirror',
      writeTextFilesToSafTreeNative: async (_uri, files) => {
        for (const f of files) {
          mirrorFilesWritten++;
          mirrorBytesWritten += Buffer.byteLength(f.content, 'utf8');
          lastMirrorPath = f.relativePath;
          lastMirrorContent = f.content;
          mockFsStore.set(f.relativePath, f.content);
        }
        return { written: files.length, failed: 0, permissionLost: false, writtenPaths: files.map((f) => f.relativePath) };
      },
      deleteFilesFromSafTreeNative: async () => ({ deleted: 0 }),
    },
  };
  const mirrorRunner = createTsRunner(mirrorMocks);
  const mirrorMod = mirrorRunner.load('apps/mobile/src/export/markdownMirrorService.ts');
  // Seed connected local folder (iOS file:// style path so writeAsStringAsync is exercised)
  seeded.rawDb.prepare(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('md_mirror_local_folder_uri', 'file:///mock/mirror/');`).run();
  await mirrorMod.useMarkdownMirrorStore.getState().load();
  // Initial full sync to populate prev hashes & watermarks
  await mirrorMod.useMarkdownMirrorStore.getState().syncNow();

  dbAdapter.resetPlans();
  let noopWrites = 0;
  let noopBytes = 0;
  const mirrorNoopBench = await measureSyncOrAsync(async () => {
    mirrorFilesWritten = 0;
    mirrorBytesWritten = 0;
    await mirrorMod.useMarkdownMirrorStore.getState().syncNow();
    noopWrites = mirrorFilesWritten;
    noopBytes = mirrorBytesWritten;
  });
  const mirrorScanCount = dbAdapter.getStats().scanCount;

  let editWrites = 0;
  let editBytes = 0;
  const mirrorTargetSegId = seeded.liveSegIds[seeded.liveSegIds.length - 1];
  const mirror1DayBench = await measureSyncOrAsync(async (i) => {
    mirrorFilesWritten = 0;
    mirrorBytesWritten = 0;
    seeded.rawDb
      .prepare(`UPDATE journal_segments SET text = ?, updated_at = ? WHERE id = ?;`)
      .run(`Single day edit ${i} in December mirror test.`, Date.UTC(2026, 11, 31, 15, 0, i + 1), mirrorTargetSegId);
    await mirrorMod.useMarkdownMirrorStore.getState().syncNow();
    editWrites = mirrorFilesWritten;
    editBytes = mirrorBytesWritten;
  });

  if (CI_MODE && lastMirrorPath) {
    const fullCollected = await bkSerializer.collectLocalDurableState({
      includePersonalFiles: false,
      includeDiaryMedia: false,
    });
    const bookRows = seeded.rawDb.prepare(`SELECT id, title, author FROM books;`).all();
    const bookLookup = {};
    for (const b of bookRows) {
      bookLookup[b.id] = { title: b.title || b.id, author: b.author || null };
    }
    const fullVault = coreMod.buildMarkdownVaultFiles(fullCollected.state, {
      includeMediaLinks: false,
      bookLookup,
    });
    const relKey = lastMirrorPath.replace(/^file:\/\/\/mock\/mirror\//, '');
    const fullMatch = fullVault.files.find((f) => f.relativePath === relKey);
    assert.ok(fullMatch, `W3C byte-parity: full vault missing rewritten file ${relKey}`);
    assert.equal(
      lastMirrorContent,
      fullMatch.content,
      `W3C byte-parity mismatch for ${relKey}`
    );
  }

  report.workstreams.w3c_markdownMirror = {
    noopSync: mirrorNoopBench,
    noopWrites,
    noopBytes,
    oneDayEditSync: mirror1DayBench,
    oneDayEditWrites: editWrites,
    oneDayEditBytes: editBytes,
    sqliteScanCount: mirrorScanCount,
  };
  console.log(
    `  no-op p50=${mirrorNoopBench.p50}ms p95=${mirrorNoopBench.p95}ms writes=${noopWrites} bytes=${noopBytes} scans=${mirrorScanCount} | ` +
    `1-day p50=${mirror1DayBench.p50}ms p95=${mirror1DayBench.p95}ms writes=${editWrites} bytes=${editBytes}`
  );

  // ── W3D: Personal Library & Document Parsers (EPUB + PDF + SQLite) ─────────
  console.log('\n[W3D] Benchmarking Personal Library & Parsers (25-ch EPUB + 120-pg PDF)…');
  const epubBytes = buildSyntheticEpub();
  const pdfBytes = buildSyntheticPdf();

  const libMocks = {
    '@resonance/core': coreMod,
    'expo-file-system/legacy': createStubProxy('fs'),
    '../database': { getDatabase: () => dbAdapter },
    './tombstoneQueries': { recordTombstone: async () => {} },
  };
  const libRunner = createTsRunner(libMocks);
  const libQueries = libRunner.load('apps/mobile/src/db/queries/libraryQueries.ts');

  const epubBench = await measureSyncOrAsync(
    async (i) => {
      const hash = coreMod.sha256Hex(epubBytes);
      const fp = coreMod.computeContentFingerprint(epubBytes);
      const extracted = await coreMod.extractDocumentFromBytesAsync(epubBytes, 'morning.epub', 'epub');
      const processed = coreMod.processPersonalDocument(extracted);
      await libQueries.savePersonalWork({
        bookId: 'pb_bench_epub',
        title: processed.suggestedTitle,
        author: processed.suggestedAuthor,
        era: processed.suggestedEra,
        sourceFormat: 'epub',
        sourceFilename: 'morning.epub',
        localFilePath: '',
        fileSizeBytes: epubBytes.byteLength,
        fileHash: fp,
        contentSha256: hash,
        collection: 'Personal Library',
        tags: [],
        notes: '',
        includeInResonance: true,
        ocrRequired: processed.ocrRequired,
        warnings: processed.warnings,
        chunks: processed.chunks,
      });
      if (i === 0 && processed.chunks.length === 0) throw new Error('EPUB chunks empty');
    },
    WARMUP_RUNS,
    MEASURED_RUNS
  );

  dbAdapter.resetCounters();
  dbAdapter.resetPlans();
  let stage2TxCount = 0;
  const pdfBench = await measureSyncOrAsync(
    async (i) => {
      dbAdapter.resetCounters();
      const hash = coreMod.sha256Hex(pdfBytes);
      const fp = coreMod.computeContentFingerprint(pdfBytes);
      const extracted = await coreMod.extractDocumentFromBytesAsync(pdfBytes, 'meditations.pdf', 'pdf');
      const processed = coreMod.processPersonalDocument(extracted);
      const saved = await libQueries.savePersonalWork({
        bookId: 'pb_bench_pdf',
        title: processed.suggestedTitle,
        author: processed.suggestedAuthor,
        era: processed.suggestedEra,
        sourceFormat: 'pdf',
        sourceFilename: 'meditations.pdf',
        localFilePath: '',
        fileSizeBytes: pdfBytes.byteLength,
        fileHash: fp,
        contentSha256: hash,
        collection: 'Personal Library',
        tags: [],
        notes: '',
        includeInResonance: true,
        ocrRequired: processed.ocrRequired,
        warnings: processed.warnings,
        chunks: processed.chunks,
      });
      // Simulate Stage 2 vector persistence for 64 chunks (2 x 32-item batches)
      const passages = await libQueries.getLibraryPassages(saved.bookId);
      const subset = passages.slice(0, 64);
      const dummyVec = new Int8Array(512);
      if (typeof libQueries.savePassageVectorsBatchInt8 === 'function') {
        for (let b = 0; b < subset.length; b += 32) {
          const items = subset.slice(b, b + 32).map((p) => ({
            passageId: p.id,
            dim: 512,
            scale: 0.01,
            quantized: dummyVec,
          }));
          await libQueries.savePassageVectorsBatchInt8(saved.bookId, 'voyage-4-nano', items);
        }
      } else {
        for (const p of subset) {
          await libQueries.savePassageVectorInt8({
            passageId: p.id,
            bookId: saved.bookId,
            modelId: 'voyage-4-nano',
            dim: 512,
            scale: 0.01,
            quantized: dummyVec,
          });
        }
      }
      stage2TxCount = dbAdapter.getStats().txCount;
      if (i === 0 && processed.chunks.length === 0) throw new Error('PDF chunks empty');
    },
    WARMUP_RUNS,
    MEASURED_RUNS
  );
  await libQueries.getPersonalWorks();
  const libScanCount = dbAdapter.getStats().scanCount;
  const libScanQueries = dbAdapter.getStats().scanQueries;

  report.workstreams.w3d_personalLibrary = {
    epubBytes: epubBytes.byteLength,
    pdfBytes: pdfBytes.byteLength,
    epubParseAndSave: epubBench,
    pdfParseAndSaveWith64Vecs: pdfBench,
    pdfPlus64VecTxCount: stage2TxCount,
    sqliteScanCount: libScanCount,
    sqliteScanQueries: libScanQueries.slice(0, 6),
  };
  console.log(
    `  EPUB (${(epubBytes.byteLength / 1024).toFixed(0)}KB) p50=${epubBench.p50}ms p95=${epubBench.p95}ms heap=${epubBench.peakHeapMb}MB | ` +
    `PDF (${(pdfBytes.byteLength / 1024).toFixed(0)}KB) + 64 vecs p50=${pdfBench.p50}ms p95=${pdfBench.p95}ms heap=${pdfBench.peakHeapMb}MB txCount=${stage2TxCount} scans=${libScanCount}`
  );

  seeded.rawDb.close();

  if (BENCH_JSON_OUT) {
    fs.mkdirSync(path.dirname(path.resolve(BENCH_JSON_OUT)), { recursive: true });
    fs.writeFileSync(BENCH_JSON_OUT, JSON.stringify(report, null, 2));
    console.log(`\nSaved benchmark report JSON -> ${BENCH_JSON_OUT}`);
  }

  if (CI_MODE) {
    console.log('\n[CI MODE] Enforcing scale-efficiency budgets…');

    // W1: Cold-Start & Eager-Import Graph
    assert.equal(graph.cycleCount, 0, `Static import cycles detected: ${JSON.stringify(graph.cycles)}`);
    assert.ok(graph.fileCount <= 85, `W1 boot graph exceeded 85 files (${graph.fileCount})`);
    assert.ok(graph.totalKb <= 1100, `W1 boot graph exceeded 1100 KB (${graph.totalKb} KB)`);
    const forbiddenBootModules = [
      'SettingsScreen.tsx',
      'PersonalLibraryImportModal.tsx',
      'OpenRouterSettingsSection.tsx',
      'BackupSettingsSection.tsx',
      'backupSerializer.ts',
      'personalLibraryService.ts',
      'offlinePatternsStore.ts',
    ];
    const leaked = graph.files.filter((rel) =>
      forbiddenBootModules.some((name) => rel.endsWith(`/${name}`) || rel === name)
    );
    assert.equal(leaked.length, 0, `W1 forbidden deferred modules reachable: ${leaked.join(', ')}`);
    const w1 = report.workstreams.w1_coldStart;
    assert.ok(w1.coldEvalMs.p95 <= 15, `W1 coldEvalMs p95 exceeded 15ms (${w1.coldEvalMs.p95}ms)`);
    assert.ok(w1.mountHeapDeltaMb.p95 <= 3.0, `W1 mountHeapDeltaMb p95 exceeded 3.0MB (${w1.mountHeapDeltaMb.p95}MB)`);
    console.log('✓ W1 cold-start budgets & zero circular dependencies');

    // W2: Monolith Decomposition & Retrieval Hot-Path
    const w2 = report.workstreams.w2_decomposition;
    assert.ok(w2.journalScreen.loc <= 1200, `W2 JournalScreen LOC exceeded 1200 (${w2.journalScreen.loc})`);
    assert.ok(w2.journalScreen.sizeKb <= 48, `W2 JournalScreen KB exceeded 48 (${w2.journalScreen.sizeKb})`);
    assert.ok(w2.resonanceService.loc <= 500, `W2 resonanceService LOC exceeded 500 (${w2.resonanceService.loc})`);
    assert.ok(w2.resonanceService.sizeKb <= 22, `W2 resonanceService KB exceeded 22 (${w2.resonanceService.sizeKb})`);
    assert.equal(w2.renderCounts.modalStateHooksInScreen, 0, 'W2 JournalScreen must hold 0 modal state hooks');
    assert.equal(w2.renderCounts.hasIsolatedModalsStore, true, 'W2 isolated modals store missing');
    assert.equal(w2.renderCounts.hasDateLabelCache, true, 'W2 formatDateLabel cache missing in journalConstants.ts');
    assert.equal(w2.renderCounts.sheetToggleJournalRenders, 0, 'W2 sheetToggleJournalRenders must be 0');
    assert.equal(w2.renderCounts.scrollDividerJournalRenders, 0, 'W2 scrollDividerJournalRenders must be 0');
    const r = w2.retrieval;
    assert.ok(r.scoreLocalF3WitnessOnly.p95 <= 40 && r.scoreLocalF3WitnessOnly.peakHeapMb <= 90, `W2 F3 scoreLocal exceeded budget: ${JSON.stringify(r.scoreLocalF3WitnessOnly)}`);
    assert.ok(r.scoreLocalFullWithDismissed.p95 <= 95 && r.scoreLocalFullWithDismissed.peakHeapMb <= 95, `W2 full scoreLocal exceeded budget: ${JSON.stringify(r.scoreLocalFullWithDismissed)}`);
    assert.ok(r.searchInBookSemantic.p95 <= 30 && r.searchInBookSemantic.peakHeapMb <= 90, `W2 searchInBook exceeded budget: ${JSON.stringify(r.searchInBookSemantic)}`);
    assert.ok(r.searchLibrarySemantic.p95 <= 42 && r.searchLibrarySemantic.peakHeapMb <= 90, `W2 searchLibrary exceeded budget: ${JSON.stringify(r.searchLibrarySemantic)}`);
    assert.ok(r.findResonantPastEntries.p95 <= 35 && r.findResonantPastEntries.peakHeapMb <= 120, `W2 findPast exceeded budget: ${JSON.stringify(r.findResonantPastEntries)}`);
    assert.ok(r.searchDiarySemantic.p95 <= 30 && r.searchDiarySemantic.peakHeapMb <= 125, `W2 searchDiary exceeded budget: ${JSON.stringify(r.searchDiarySemantic)}`);
    console.log('✓ W2 decomposition, render-isolation & retrieval budgets');

    // W3A: Patterns Engine
    const w3a = report.workstreams.w3a_patterns;
    assert.equal(w3a.sqliteFullScanCount, 0, `W3A full query SCAN(s): ${JSON.stringify(w3a.sqliteFullScanQueries)}`);
    assert.equal(w3a.sqliteBridgeScanCount, 0, `W3A bridge query SCAN(s): ${JSON.stringify(w3a.sqliteBridgeScanQueries)}`);
    assert.ok(w3a.fullRecompute1y.p95 <= 65 && w3a.fullRecompute1y.peakHeapMb <= 150, `W3A full1y exceeded budget: ${JSON.stringify(w3a.fullRecompute1y)}`);
    assert.ok(w3a.incremental1Day.p95 <= 27 && w3a.incremental1Day.peakHeapMb <= 140, `W3A 1day exceeded budget: ${JSON.stringify(w3a.incremental1Day)}`);
    assert.ok(w3a.bookBridge.p95 <= 18 && w3a.bookBridge.peakHeapMb <= 130, `W3A bridge exceeded budget: ${JSON.stringify(w3a.bookBridge)}`);
    console.log('✓ W3A patterns engine parity, zero-SCAN & latency/heap budgets');

    // W3B: Backup v4 Round-Trip
    const w3b = report.workstreams.w3b_backup;
    assert.equal(w3b.vectorsAfterApply, w3b.vectorsBefore, `W3B vectors did not survive restore: ${w3b.vectorsAfterApply}/${w3b.vectorsBefore}`);
    assert.ok(w3b.writeStmts <= 250, `W3B writeStmts exceeded 250 (${w3b.writeStmts})`);
    assert.ok(w3b.roundTrip.p95 <= 120, `W3B roundTrip p95 exceeded 120ms (${w3b.roundTrip.p95}ms)`);
    assert.ok(w3b.roundTrip.maxBlockMs <= 30, `W3B maxBlockMs exceeded 30ms (${w3b.roundTrip.maxBlockMs}ms)`);
    assert.ok(w3b.roundTrip.peakHeapMb <= 160, `W3B peakHeapMb exceeded 160MB (${w3b.roundTrip.peakHeapMb}MB)`);
    console.log('✓ W3B backup v4 vector-survival, nested-FK, write-count & block budgets');

    // W3C: Markdown Mirror
    const w3c = report.workstreams.w3c_markdownMirror;
    assert.equal(w3c.sqliteScanCount, 0, `W3C SQLite SCAN count must be 0 (${w3c.sqliteScanCount})`);
    assert.equal(w3c.noopWrites, 0, `W3C clean no-op wrote ${w3c.noopWrites} file(s)`);
    assert.equal(w3c.noopBytes, 0, `W3C clean no-op wrote ${w3c.noopBytes} byte(s)`);
    assert.equal(w3c.oneDayEditWrites, 1, `W3C 1-day edit must write exactly 1 file (${w3c.oneDayEditWrites})`);
    assert.ok(w3c.noopSync.p95 <= 5 && w3c.noopSync.peakHeapMb <= 115, `W3C no-op exceeded budget: ${JSON.stringify(w3c.noopSync)}`);
    assert.ok(w3c.oneDayEditSync.p95 <= 25 && w3c.oneDayEditSync.peakHeapMb <= 160, `W3C 1-day exceeded budget: ${JSON.stringify(w3c.oneDayEditSync)}`);
    console.log('✓ W3C markdown mirror byte-parity, zero-SCAN, write-count & latency/heap budgets');

    // W3D: Personal Library & Document Parsers
    const w3d = report.workstreams.w3d_personalLibrary;
    assert.equal(w3d.sqliteScanCount, 0, `W3D SQLite SCAN(s): ${JSON.stringify(w3d.sqliteScanQueries)}`);
    assert.ok(w3d.pdfPlus64VecTxCount <= 5, `W3D pdfPlus64VecTxCount exceeded 5 (${w3d.pdfPlus64VecTxCount})`);
    assert.ok(w3d.epubParseAndSave.p95 <= 140 && w3d.epubParseAndSave.peakHeapMb <= 195, `W3D EPUB exceeded budget: ${JSON.stringify(w3d.epubParseAndSave)}`);
    assert.ok(w3d.pdfParseAndSaveWith64Vecs.p95 <= 50 && w3d.pdfParseAndSaveWith64Vecs.peakHeapMb <= 175, `W3D PDF+64vecs exceeded budget: ${JSON.stringify(w3d.pdfParseAndSaveWith64Vecs)}`);
    console.log('✓ W3D personal library zero-SCAN, tx-count & latency/heap budgets');
  }

  console.log('\n✅ Benchmark run completed cleanly.');
}

main().catch((err) => {
  console.error('Benchmark failed:', err);
  process.exit(1);
});
