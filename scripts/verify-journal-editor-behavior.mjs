#!/usr/bin/env node
/**
 * Layer 1 Behavioral Unit & Component Verification for Journal Caret & Scroll QC.
 *
 * Unlike substring checks, this script compiles and executes:
 *  1. Pure `@resonance/core` `computeLocalCaretY` and `computeScrollTargetForCaret`
 *     math, including the exact multi-day coordinate regression from PR #184.
 *  2. The real `apps/mobile/src/components/JournalTextBlock.tsx` component mounted
 *     in a stateful React hook test harness wired to a simulated multi-day
 *     ScrollView coordinator (`itemYRef` + `computeScrollTargetForCaret`),
 *     firing `onLayout`, `onFocus`, `onChangeText`, `onSelectionChange`, and
 *     `onContentSizeChange` to guarantee `scrollTo` never yanks backward (`y < rowY`
 *     or `y = 0`) while typing at the bottom of a multi-day journal stream.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(process.cwd());

let tmpDir = null;

/**
 * Minimal synchronous React hooks + element renderer for executing real
 * function components (`memo`, `useRef`, `useState`, `useCallback`, `useEffect`)
 * without needing a full DOM or React Native runtime.
 */
function createReactTestHarness() {
  let hookIndex = 0;
  const hooks = [];
  const pendingEffects = [];
  const cleanups = [];
  let currentRenderFn = null;
  let lastTree = null;

  function useRef(initialValue) {
    const idx = hookIndex++;
    if (hooks[idx] === undefined) {
      hooks[idx] = { current: initialValue };
    }
    return hooks[idx];
  }

  function useState(initial) {
    const idx = hookIndex++;
    if (hooks[idx] === undefined) {
      hooks[idx] = typeof initial === 'function' ? initial() : initial;
    }
    const setState = (next) => {
      const prev = hooks[idx];
      const val = typeof next === 'function' ? next(prev) : next;
      if (!Object.is(prev, val)) {
        hooks[idx] = val;
        if (currentRenderFn) render();
      }
    };
    return [hooks[idx], setState];
  }

  function depsChanged(prevDeps, nextDeps) {
    if (!prevDeps || !nextDeps) return true;
    if (prevDeps.length !== nextDeps.length) return true;
    for (let i = 0; i < prevDeps.length; i++) {
      if (!Object.is(prevDeps[i], nextDeps[i])) return true;
    }
    return false;
  }

  function useCallback(fn, deps) {
    const idx = hookIndex++;
    const prev = hooks[idx];
    if (!prev || depsChanged(prev.deps, deps)) {
      hooks[idx] = { fn, deps };
    }
    return hooks[idx].fn;
  }

  function useEffect(effect, deps) {
    const idx = hookIndex++;
    const prev = hooks[idx];
    if (!prev || depsChanged(prev.deps, deps)) {
      hooks[idx] = { effect, deps, cleanup: prev?.cleanup };
      pendingEffects.push(idx);
    }
  }

  function memo(comp) {
    return comp;
  }

  function render() {
    hookIndex = 0;
    lastTree = currentRenderFn();
    while (pendingEffects.length > 0) {
      const idx = pendingEffects.shift();
      const slot = hooks[idx];
      if (typeof slot.cleanup === 'function') {
        slot.cleanup();
      }
      const cleanup = slot.effect();
      slot.cleanup = typeof cleanup === 'function' ? cleanup : undefined;
      cleanups[idx] = slot.cleanup;
    }
    return lastTree;
  }

  function mount(Component, initialProps) {
    let props = initialProps;
    currentRenderFn = () => Component(props);
    render();
    return {
      getTree: () => lastTree,
      rerender: (nextProps) => {
        props = nextProps;
        return render();
      },
      unmount: () => {
        for (const fn of cleanups) {
          if (typeof fn === 'function') fn();
        }
      },
    };
  }

  const reactMock = {
    memo,
    useRef,
    useState,
    useCallback,
    useEffect,
    createElement: (type, props, ...children) => ({
      type,
      props: { ...(props || {}), children: children.length <= 1 ? children[0] : children },
    }),
  };

  const jsxRuntimeMock = {
    jsx: (type, props, key) => ({ type, props: props || {}, key }),
    jsxs: (type, props, key) => ({ type, props: props || {}, key }),
    Fragment: Symbol.for('react.fragment'),
  };

  return { mount, reactMock, jsxRuntimeMock };
}

function findNodeByType(node, typeName) {
  if (!node || typeof node !== 'object') return null;
  if (node.type === typeName) return node;
  const children = node.props?.children;
  if (Array.isArray(children)) {
    for (const child of children) {
      const found = findNodeByType(child, typeName);
      if (found) return found;
    }
  } else if (children && typeof children === 'object') {
    return findNodeByType(children, typeName);
  }
  return null;
}

try {
  console.log('1) Compiling @resonance/core + JournalTextBlock.tsx for behavioral tests…');
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resonance-editor-behavior-'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(tmpDir, 'node_modules'), 'junction');

  const filesToCompile = [
    'packages/core/src/types.ts',
    'packages/core/src/bible-canon.ts',
    'packages/core/src/reader-utils.ts',
    'packages/core/src/editor-helpers.ts',
    'apps/mobile/src/components/JournalTextBlock.tsx',
  ].map((p) => path.join(ROOT, p));

  const tempTsconfigPath = path.join(tmpDir, 'tsconfig.json');
  fs.writeFileSync(
    tempTsconfigPath,
    JSON.stringify({
      compilerOptions: {
        outDir: tmpDir,
        rootDir: ROOT,
        jsx: 'react-jsx',
        module: 'commonjs',
        target: 'ES2022',
        moduleResolution: 'node',
        ignoreDeprecations: '6.0',
        esModuleInterop: true,
        skipLibCheck: true,
        paths: {
          '@resonance/core': [path.join(ROOT, 'packages/core/src/index.ts')],
          '@resonance/core/*': [path.join(ROOT, 'packages/core/src/*')],
        },
      },
      files: filesToCompile,
    }),
    'utf8'
  );

  execFileSync('npx', ['tsc', '-p', tempTsconfigPath], { cwd: ROOT, stdio: 'pipe' });

  const editorHelpers = require(path.join(tmpDir, 'packages/core/src/editor-helpers.js'));
  const { computeLocalCaretY, computeScrollTargetForCaret } = editorHelpers;

  // ── 2. Pure Caret & Scroll Viewport Math Tests ────────────────────────────
  console.log('2) Testing computeLocalCaretY & computeScrollTargetForCaret multi-day math…');

  // Single line at start -> topPadding (8) + 1 * lineHeight (28) = 36
  const line1Y = computeLocalCaretY({
    text: 'Today morning prayer',
    caretOffset: 20,
    blockWidth: 320,
    fontSize: 18,
    lineHeight: 28,
  });
  assert.equal(line1Y, 36, 'Single short line should yield localCaretY = 36');

  // Three explicit lines -> topPadding (8) + 3 * 28 = 92
  const line3Y = computeLocalCaretY({
    text: 'Line 1\nLine 2\nLine 3',
    caretOffset: 20,
    blockWidth: 320,
    fontSize: 18,
    lineHeight: 28,
  });
  assert.equal(line3Y, 92, 'Third explicit line should yield localCaretY = 92');

  // Soft-wrapped long line increases visualLine beyond explicit newlines
  const wrappedY = computeLocalCaretY({
    text: 'a'.repeat(120),
    caretOffset: 120,
    blockWidth: 300,
    fontSize: 18,
    lineHeight: 28,
  });
  assert.ok(wrappedY > line1Y, `Wrapped 120-char line (${wrappedY}) must exceed single-line Y (${line1Y})`);

  // Exact multi-day coordinate regression test:
  // rowY = 600, localCaretY = 36, scrollOffset = 450, viewportHeight = 400
  // absoluteCaretY = 636 is comfortably inside [478, 738] -> must return null (NO scrollTo!)
  assert.equal(
    computeScrollTargetForCaret({
      rowY: 600,
      localCaretY: 36,
      scrollOffset: 450,
      viewportHeight: 400,
      topClearance: 28,
      bottomClearance: 112,
    }),
    null,
    'Visible caret (636 in [478, 738]) must return null (no scrollTo)'
  );

  // Same check with production JournalScreen clearances (top=56, bottom=124 -> [506, 726])
  assert.equal(
    computeScrollTargetForCaret({
      rowY: 600,
      localCaretY: 36,
      scrollOffset: 450,
      viewportHeight: 400,
      topClearance: 56,
      bottomClearance: 124,
    }),
    null,
    'Visible caret (636 in [506, 726]) must return null with production clearances'
  );

  // Negative regression proof: forgetting rowY (passing rowY = 0) WOULD trigger the scroll-up bug
  const buggyTarget = computeScrollTargetForCaret({
    rowY: 0,
    localCaretY: 36,
    scrollOffset: 450,
    viewportHeight: 400,
    topClearance: 28,
    bottomClearance: 112,
  });
  assert.notEqual(
    buggyTarget,
    null,
    'Omitting rowY (passing block-local 36 as absolute Y) must be detected as an out-of-viewport jump'
  );
  assert.ok(buggyTarget < 450, 'Omitting rowY would yank ScrollView backward toward Day 1');

  // Caret crosses below visibleBottom (600 + 200 = 800 > 450 + 400 - 124 = 726) -> scroll down to 524
  assert.equal(
    computeScrollTargetForCaret({
      rowY: 600,
      localCaretY: 200,
      scrollOffset: 450,
      viewportHeight: 400,
      topClearance: 56,
      bottomClearance: 124,
    }),
    524,
    'Caret below visibleBottom must scroll smoothly downward to keep bottomClearance'
  );

  // Caret above visibleTop (100 + 36 = 136 < 450 + 56 = 506) -> scroll up to 80
  assert.equal(
    computeScrollTargetForCaret({
      rowY: 100,
      localCaretY: 36,
      scrollOffset: 450,
      viewportHeight: 400,
      topClearance: 56,
      bottomClearance: 124,
    }),
    80,
    'Caret above visibleTop must scroll smoothly upward to keep topClearance'
  );

  // Unmeasured viewport -> null
  assert.equal(
    computeScrollTargetForCaret({
      rowY: 600,
      localCaretY: 36,
      scrollOffset: 450,
      viewportHeight: 0,
    }),
    null,
    'Zero viewportHeight must never trigger scrollTo'
  );

  console.log('   ✓ Pure caret & scroll viewport math assertions passed');

  // ── 3. Behavioral Component Test: Mounted JournalTextBlock + Scroll Coordinator
  console.log('3) Mounting real JournalTextBlock.tsx in multi-day scroll simulation…');

  const harness = createReactTestHarness();
  const origLoad = Module._load;
  const mockTheme = {
    layout: { screenPaddingX: 20 },
    serifText: { fontFamily: 'serif' },
  };
  const mockRN = {
    StyleSheet: { create: (s) => s },
    TextInput: 'TextInput',
    View: 'View',
    findNodeHandle: () => null,
  };
  const mockBridge = {
    isNativeEditorMetricsAvailable: () => false,
    isNativeImeInsetsAvailable: () => false,
    measureCaretInView: async () => null,
    hitTestTextView: async () => null,
    subscribeImeFrame: () => () => {},
  };

  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'react') return harness.reactMock;
    if (request === 'react/jsx-runtime') return harness.jsxRuntimeMock;
    if (request === 'react-native') return mockRN;
    if (request === '@resonance/core' || request === '@resonance/core/editor-helpers') return editorHelpers;
    if (request === '@resonance/theme') return mockTheme;
    if (request === '../utils/editorMetricsBridge') return mockBridge;
    return origLoad.apply(this, arguments);
  };

  let JournalTextBlock;
  try {
    ({ JournalTextBlock } = require(
      path.join(tmpDir, 'apps/mobile/src/components/JournalTextBlock.js')
    ));
  } finally {
    Module._load = origLoad;
  }

  // Simulated JournalScreen multi-day scroll coordinator
  const itemYRef = new Map();
  let scrollOffset = 450;
  const viewportHeight = 400;
  const scrollCalls = [];
  let registeredHandle = null;
  const syncedTexts = [];

  function simulatedEnsureCaretVisible(segmentId, localCaretY) {
    const rowY = itemYRef.get(segmentId);
    if (rowY == null) return;
    const targetY = computeScrollTargetForCaret({
      rowY,
      localCaretY,
      scrollOffset,
      viewportHeight,
      topClearance: 56,
      bottomClearance: 124,
    });
    if (targetY != null) {
      scrollCalls.push(targetY);
      scrollOffset = targetY;
    }
  }

  const todaySegment = {
    id: 'seg_today',
    journal_id: 'main',
    page_id: null,
    created_at: Date.now(),
    updated_at: Date.now(),
    segment_type: 'text',
    text: 'SEED_TODAY_ANCHOR',
    position_index: 12,
    parent_date: '2026-12-22',
  };

  const mounted = harness.mount(JournalTextBlock, {
    segment: todaySegment,
    fontSize: 18,
    lineHeight: 28,
    colors: {
      textPrimary: '#111',
      placeholder: '#888',
      accent: '#7a5c3a',
    },
    showPlaceholder: true,
    shouldAutoFocus: false,
    smartTypography: false,
    onAutoFocusConsumed: () => {},
    registerHandle: (_id, h) => {
      registeredHandle = h;
    },
    onSyncText: (_id, t) => syncedTexts.push(t),
    onFocusSegment: () => {},
    onBlurSegment: () => {},
    onBackspaceAtStart: () => {},
    onCaretPositionY: simulatedEnsureCaretVisible,
  });

  const tree = mounted.getTree();
  const rowWrap = findNodeByType(tree, 'View');
  const textInput = findNodeByType(tree, 'TextInput');
  assert.ok(rowWrap, 'JournalTextBlock must render outer View');
  assert.ok(textInput, 'JournalTextBlock must render TextInput');
  assert.ok(registeredHandle, 'JournalTextBlock must register its imperative handle');

  // Simulate React Native nested layout:
  // 1) Before outer row onLayout fires, itemYRef has no entry -> focus must NOT scroll to 0
  rowWrap.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 48 } } });
  textInput.props.onFocus();
  assert.equal(
    scrollCalls.length,
    0,
    'Focus before outer row onLayout must not trigger a bogus scrollTo(0)'
  );

  // 2) Outer row onLayout fires with multi-day offset rowY = 600 (10 days above Today)
  itemYRef.set('seg_today', 600);
  textInput.props.onSelectionChange({
    nativeEvent: { selection: { start: todaySegment.text.length, end: todaySegment.text.length } },
  });
  assert.equal(
    scrollCalls.length,
    0,
    'Focusing Today at rowY=600 (caret=636 in [506, 726]) must NOT trigger scrollTo'
  );
  assert.equal(registeredHandle.getCaretY(), 36, 'getCaretY() must return block-local 36');

  // 3) Type 3 lines + press Enter 5 times at the bottom of the multi-day stream
  let buf = todaySegment.text;
  const typedChunks = [
    '\nLine one typing check',
    '\nLine two typing check',
    '\nLine three typing check',
    '\n',
    '\n',
    '\n',
    '\n',
    '\n',
  ];

  for (const chunk of typedChunks) {
    buf += chunk;
    textInput.props.onChangeText(buf);
    textInput.props.onSelectionChange({
      nativeEvent: { selection: { start: buf.length, end: buf.length } },
    });
    textInput.props.onContentSizeChange({
      nativeEvent: { contentSize: { width: 320, height: registeredHandle.getCaretY() + 12 } },
    });
  }

  assert.ok(
    scrollCalls.length > 0,
    'Typing 8 additional lines past visibleBottom should smoothly scroll downward'
  );
  for (const y of scrollCalls) {
    assert.ok(
      y >= 450,
      `scrollTo(${y}) yanked backward below initial scrollOffset 450 (multi-day jitter regression!)`
    );
  }
  for (let i = 1; i < scrollCalls.length; i++) {
    assert.ok(
      scrollCalls[i] >= scrollCalls[i - 1],
      `scrollTo targets must advance monotonically downward (${scrollCalls.join(', ')})`
    );
  }
  assert.ok(
    registeredHandle.getCaretY() > 200,
    `After 8 newlines, getCaretY() should exceed 200 (got ${registeredHandle.getCaretY()})`
  );

  mounted.unmount();
  console.log(
    `   ✓ Mounted JournalTextBlock multi-day scroll simulation passed (${scrollCalls.length} smooth downward scrolls: [${scrollCalls.join(', ')}])`
  );
  console.log('\n✅ ALL JOURNAL EDITOR BEHAVIORAL QC CHECKS PASSED!\n');
} finally {
  if (tmpDir && fs.existsSync(tmpDir)) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
