/**
 * Expo config plugin: Zero-dependency native Android Editor Metrics Bridge
 * (`ResonanceEditorMetrics`) for:
 *  1. Exact Android `EditText` caret rectangle measurement (`measureCaretInView`)
 *     using native `Layout.getLineForOffset` / `getLineTop` / `getLineBottom` /
 *     `getPrimaryHorizontal` converted to dp.
 *  2. Exact Android `TextView` glyph-level tap hit-testing (`hitTestTextView`)
 *     via `TextView.getOffsetForPosition(xPx, yPx)`.
 *  3. Frame-synced `WindowInsetsCompat` / `WindowInsetsAnimationCompat` IME
 *     inset & animation progress events (`ResonanceImeFrame`) covering Android
 *     14–16 edge-to-edge and emoji-panel height changes where `keyboardDidShow`
 *     does not re-fire.
 *
 * iOS, web, older dev clients without prebuild, and Node tests gracefully fall
 * back to the cross-platform JS path inside `editorMetricsBridge.ts`.
 */

const fs = require('fs');
const path = require('path');
const { withDangerousMod, withMainApplication } = require('@expo/config-plugins');

function buildModuleKotlin(packageName) {
  return `package ${packageName}

import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.uimanager.UIManagerHelper
import kotlin.math.max
import kotlin.math.min

class ResonanceEditorMetricsModule(
  private val reactContext: ReactApplicationContext
) : ReactContextBaseJavaModule(reactContext) {

  private val mainHandler = Handler(Looper.getMainLooper())
  private var listeningIme = false
  private var imeTargetView: View? = null

  override fun getName(): String = "ResonanceEditorMetrics"

  @ReactMethod
  fun addListener(eventName: String) {
    // Required for NativeEventEmitter compatibility.
  }

  @ReactMethod
  fun removeListeners(count: Int) {
    // Required for NativeEventEmitter compatibility.
  }

  private fun resolveViewOnUi(viewTag: Int): View? {
    return try {
      val uiManager = UIManagerHelper.getUIManagerForReactTag(reactContext, viewTag)
      uiManager?.resolveView(viewTag)
    } catch (_: Throwable) {
      null
    }
  }

  @ReactMethod
  fun measureCaretInView(viewTag: Int, selectionStart: Int, promise: Promise) {
    mainHandler.post {
      try {
        val view = resolveViewOnUi(viewTag)
        if (view !is EditText) {
          promise.resolve(null)
          return@post
        }
        val layout = view.layout
        if (layout == null) {
          promise.resolve(null)
          return@post
        }
        val textLen = view.text?.length ?: 0
        val offset = max(0, min(selectionStart, textLen))
        val line = layout.getLineForOffset(offset)
        val density = view.resources.displayMetrics.density.toDouble().coerceAtLeast(1.0)
        val topPx = layout.getLineTop(line) + view.totalPaddingTop - view.scrollY
        val bottomPx = layout.getLineBottom(line) + view.totalPaddingTop - view.scrollY
        val xPx = layout.getPrimaryHorizontal(offset) + view.totalPaddingLeft - view.scrollX

        val map = Arguments.createMap()
        map.putDouble("top", topPx / density)
        map.putDouble("bottom", bottomPx / density)
        map.putDouble("x", xPx / density)
        map.putInt("lineIndex", line)
        promise.resolve(map)
      } catch (_: Throwable) {
        promise.resolve(null)
      }
    }
  }

  @ReactMethod
  fun hitTestTextView(viewTag: Int, xDp: Double, yDp: Double, promise: Promise) {
    mainHandler.post {
      try {
        val view = resolveViewOnUi(viewTag)
        if (view !is TextView) {
          promise.resolve(null)
          return@post
        }
        val layout = view.layout
        if (layout == null) {
          promise.resolve(null)
          return@post
        }
        val density = view.resources.displayMetrics.density.toFloat().coerceAtLeast(1f)
        val xPx = xDp.toFloat() * density
        val yPx = yDp.toFloat() * density
        val localY = (yPx - view.totalPaddingTop + view.scrollY).toInt().coerceAtLeast(0)
        val line = layout.getLineForVertical(localY)
        val localX = xPx - view.totalPaddingLeft + view.scrollX
        val offset = if (localX >= layout.getLineRight(line)) {
          val lineEnd = layout.getLineEnd(line)
          if (line < layout.lineCount - 1 && lineEnd > layout.getLineStart(line)) lineEnd - 1 else lineEnd
        } else {
          view.getOffsetForPosition(xPx, yPx)
        }
        promise.resolve(offset)
      } catch (_: Throwable) {
        promise.resolve(null)
      }
    }
  }

  private fun emitImeFrame(
    insets: WindowInsetsCompat,
    density: Double,
    progress: Double,
    animating: Boolean
  ) {
    try {
      val imeBottom = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
      val navBottom = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom
      val heightDp = imeBottom / density
      val navBarDp = navBottom / density
      val effectiveOverlapDp = max(0.0, (imeBottom - navBottom) / density)

      val payload = Arguments.createMap()
      payload.putDouble("heightDp", heightDp)
      payload.putDouble("navBarDp", navBarDp)
      payload.putDouble("effectiveOverlapDp", effectiveOverlapDp)
      payload.putDouble("progress", progress)
      payload.putBoolean("animating", animating)

      reactContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit("ResonanceImeFrame", payload)
    } catch (_: Throwable) {
      // Ignore if JS catalyst instance is tearing down.
    }
  }

  @ReactMethod
  fun startImeInsetsListener() {
    mainHandler.post {
      if (listeningIme) return@post
      val activity = reactContext.currentActivity ?: return@post
      val content = activity.findViewById<ViewGroup>(android.R.id.content) ?: return@post
      val density = content.resources.displayMetrics.density.toDouble().coerceAtLeast(1.0)
      val probe = View(activity).apply {
        layoutParams = ViewGroup.LayoutParams(0, 0)
        isFocusable = false
        isClickable = false
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
      }
      content.addView(probe)
      listeningIme = true
      imeTargetView = probe

      ViewCompat.setOnApplyWindowInsetsListener(probe) { v, insets ->
        emitImeFrame(insets, density, if (insets.isVisible(WindowInsetsCompat.Type.ime())) 1.0 else 0.0, false)
        ViewCompat.onApplyWindowInsets(v, insets)
      }

      ViewCompat.setWindowInsetsAnimationCallback(
        probe,
        object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
          override fun onProgress(
            insets: WindowInsetsCompat,
            runningAnimations: MutableList<WindowInsetsAnimationCompat>
          ): WindowInsetsCompat {
            val imeAnim = runningAnimations.firstOrNull {
              (it.typeMask and WindowInsetsCompat.Type.ime()) != 0
            }
            if (imeAnim != null) {
              emitImeFrame(insets, density, imeAnim.interpolatedFraction.toDouble(), true)
            }
            return insets
          }

          override fun onEnd(animation: WindowInsetsAnimationCompat) {
            if ((animation.typeMask and WindowInsetsCompat.Type.ime()) != 0) {
              val current = ViewCompat.getRootWindowInsets(probe) ?: return
              val visible = current.isVisible(WindowInsetsCompat.Type.ime())
              emitImeFrame(current, density, if (visible) 1.0 else 0.0, false)
            }
          }
        }
      )

      ViewCompat.requestApplyInsets(probe)
      ViewCompat.getRootWindowInsets(content)?.let { current ->
        val visible = current.isVisible(WindowInsetsCompat.Type.ime())
        emitImeFrame(current, density, if (visible) 1.0 else 0.0, false)
      }
    }
  }

  @ReactMethod
  fun stopImeInsetsListener() {
    mainHandler.post {
      if (!listeningIme) return@post
      listeningIme = false
      val probe = imeTargetView
      imeTargetView = null
      if (probe != null) {
        try {
          ViewCompat.setWindowInsetsAnimationCallback(probe, null)
          ViewCompat.setOnApplyWindowInsetsListener(probe, null)
          (probe.parent as? ViewGroup)?.removeView(probe)
        } catch (_: Throwable) {
          // ignore
        }
      }
    }
  }

  override fun invalidate() {
    super.invalidate()
    stopImeInsetsListener()
  }
}
`;
}

function buildPackageKotlin(packageName) {
  return `package ${packageName}

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class ResonanceEditorMetricsPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(ResonanceEditorMetricsModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
`;
}

function buildProguardRules(packageName) {
  return `
# Resonance Editor Metrics Bridge
-keep class ${packageName}.ResonanceEditorMetricsModule { *; }
-keep class ${packageName}.ResonanceEditorMetricsPackage { *; }
`;
}

module.exports = function withEditorMetricsBridge(config) {
  config = withMainApplication(config, (modConfig) => {
    let contents = modConfig.modResults.contents;
    if (!contents.includes('ResonanceEditorMetricsPackage()')) {
      if (contents.includes('PackageList(this).packages.apply {')) {
        contents = contents.replace(
          'PackageList(this).packages.apply {',
          `PackageList(this).packages.apply {\n              add(ResonanceEditorMetricsPackage())`
        );
      } else {
        throw new Error(
          '[withEditorMetricsBridge] Could not locate "PackageList(this).packages.apply {" in MainApplication.kt'
        );
      }
      modConfig.modResults.contents = contents;
    }
    return modConfig;
  });

  config = withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const packageName = modConfig.android?.package || 'app.resonance.journal';
      const javaDir = path.join(
        modConfig.modRequest.platformProjectRoot,
        'app',
        'src',
        'main',
        'java',
        ...packageName.split('.')
      );
      fs.mkdirSync(javaDir, { recursive: true });

      fs.writeFileSync(
        path.join(javaDir, 'ResonanceEditorMetricsModule.kt'),
        buildModuleKotlin(packageName),
        'utf8'
      );
      fs.writeFileSync(
        path.join(javaDir, 'ResonanceEditorMetricsPackage.kt'),
        buildPackageKotlin(packageName),
        'utf8'
      );

      const proguardPath = path.join(
        modConfig.modRequest.platformProjectRoot,
        'app',
        'proguard-rules.pro'
      );
      if (fs.existsSync(proguardPath)) {
        const current = fs.readFileSync(proguardPath, 'utf8');
        if (!current.includes('ResonanceEditorMetricsModule')) {
          fs.writeFileSync(
            proguardPath,
            `${current.trimEnd()}\n${buildProguardRules(packageName)}`,
            'utf8'
          );
        }
      }

      return modConfig;
    },
  ]);

  return config;
};

module.exports._internals = {
  buildModuleKotlin,
  buildPackageKotlin,
  buildProguardRules,
};
