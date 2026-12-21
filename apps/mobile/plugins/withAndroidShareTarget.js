/**
 * Expo config plugin: Android Share Sheet target ("Share to Resonance").
 *
 * Accepts ACTION_SEND (text/plain, image/*) and ACTION_SEND_MULTIPLE (image/*),
 * copies shared `content://` image URIs safely into `cacheDir/shared_imports/`,
 * and exposes `ResonanceShareModule.consumeInitialShare()` plus live
 * `ResonanceShareReceived` events.
 */

const fs = require('fs');
const path = require('path');
const {
  withAndroidManifest,
  withDangerousMod,
  withMainApplication,
} = require('@expo/config-plugins');

function buildModuleKotlin(packageName) {
  return `package ${packageName}

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.webkit.MimeTypeMap
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.io.File
import java.io.FileOutputStream
import java.util.UUID

class ResonanceShareModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  companion object {
    const val MODULE_NAME = "ResonanceShareModule"
    const val EVENT_NAME = "ResonanceShareReceived"
  }

  private var pendingPayload: WritableMap? = null
  private var lastConsumedSignature: String? = null

  private val activityListener = object : BaseActivityEventListener() {
    override fun onNewIntent(intent: Intent) {
      val payload = extractSharePayload(intent) ?: return
      pendingPayload = payload
      emitShare(payload)
      pendingPayload = null
    }
  }

  init {
    reactContext.addActivityEventListener(activityListener)
  }

  override fun getName(): String = MODULE_NAME

  @ReactMethod
  fun addListener(eventName: String) {
    // Required by RN NativeEventEmitter
  }

  @ReactMethod
  fun removeListeners(count: Int) {
    // Required by RN NativeEventEmitter
  }

  @ReactMethod
  fun consumeInitialShare(promise: Promise) {
    try {
      val existing = pendingPayload
      if (existing != null) {
        pendingPayload = null
        promise.resolve(existing)
        return
      }
      val activity: Activity? = reactContext.currentActivity
      val intent = activity?.intent
      if (intent == null) {
        promise.resolve(null)
        return
      }
      val sig = buildIntentSignature(intent)
      if (sig == null || sig == lastConsumedSignature) {
        promise.resolve(null)
        return
      }
      val payload = extractSharePayload(intent)
      if (payload != null) {
        lastConsumedSignature = sig
        // Clear action/extras so configuration changes do not replay the share
        intent.action = Intent.ACTION_MAIN
        intent.removeExtra(Intent.EXTRA_TEXT)
        intent.removeExtra(Intent.EXTRA_STREAM)
      }
      promise.resolve(payload)
    } catch (e: Exception) {
      promise.resolve(null)
    }
  }

  private fun buildIntentSignature(intent: Intent): String? {
    val action = intent.action ?: return null
    if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return null
    val text = intent.getStringExtra(Intent.EXTRA_TEXT) ?: ""
    val type = intent.type ?: ""
    return "$action|$type|$text|\${System.identityHashCode(intent)}"
  }

  private fun emitShare(payload: WritableMap) {
    try {
      val copy = Arguments.createMap().apply { merge(payload) }
      reactContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit(EVENT_NAME, copy)
    } catch (_: Exception) {
      // Ignore if JS catalyst instance is not yet ready
    }
  }

  private fun copyContentUriToCache(uri: Uri): String? {
    return try {
      val resolver = reactContext.contentResolver
      val mime = resolver.getType(uri) ?: "image/jpeg"
      val ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime) ?: "jpg"
      val dir = File(reactContext.cacheDir, "shared_imports")
      if (!dir.exists()) dir.mkdirs()
      val outFile = File(dir, "share_\${UUID.randomUUID()}.$ext")
      resolver.openInputStream(uri)?.use { input ->
        FileOutputStream(outFile).use { output ->
          input.copyTo(output)
        }
      } ?: return null
      Uri.fromFile(outFile).toString()
    } catch (_: Exception) {
      null
    }
  }

  @Suppress("DEPRECATION")
  private fun extractSharePayload(intent: Intent): WritableMap? {
    val action = intent.action ?: return null
    val type = intent.type ?: return null

    if (action == Intent.ACTION_SEND && type.startsWith("text/")) {
      val text = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim()
      if (text.isNullOrEmpty()) return null
      return Arguments.createMap().apply {
        putString("text", text)
      }
    }

    if (action == Intent.ACTION_SEND && type.startsWith("image/")) {
      val streamUri: Uri? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
      } else {
        intent.getParcelableExtra(Intent.EXTRA_STREAM)
      }
      val copied = streamUri?.let { copyContentUriToCache(it) } ?: return null
      val arr = Arguments.createArray().apply { pushString(copied) }
      return Arguments.createMap().apply {
        putArray("imageUris", arr)
      }
    }

    if (action == Intent.ACTION_SEND_MULTIPLE && type.startsWith("image/")) {
      val list: ArrayList<Uri>? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
      } else {
        intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM)
      }
      if (list.isNullOrEmpty()) return null
      val arr = Arguments.createArray()
      for (u in list) {
        val copied = copyContentUriToCache(u)
        if (copied != null) arr.pushString(copied)
      }
      if (arr.size() == 0) return null
      return Arguments.createMap().apply {
        putArray("imageUris", arr)
      }
    }

    return null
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

class ResonanceSharePackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(ResonanceShareModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
`;
}

function buildProguardRules(packageName) {
  return `
# ResonanceShareModule (Share to Resonance)
-keep class ${packageName}.ResonanceShareModule { *; }
-keep class ${packageName}.ResonanceSharePackage { *; }
`;
}

function hasIntentFilter(filters, actionName, mimeType) {
  return filters.some((f) => {
    const actions = Array.isArray(f?.action) ? f.action : [];
    const data = Array.isArray(f?.data) ? f.data : [];
    return (
      actions.some((a) => a?.$?.['android:name'] === actionName) &&
      data.some((d) => d?.$?.['android:mimeType'] === mimeType)
    );
  });
}

module.exports = function withAndroidShareTarget(config) {
  // 1. Add SEND & SEND_MULTIPLE intent filters to MainActivity
  config = withAndroidManifest(config, (modConfig) => {
    const app = modConfig.modResults.manifest.application?.[0];
    const activities = Array.isArray(app?.activity) ? app.activity : [];
    const mainActivity =
      activities.find((a) => a?.$?.['android:name'] === '.MainActivity') ||
      activities[0];
    if (mainActivity) {
      const filters = Array.isArray(mainActivity['intent-filter'])
        ? mainActivity['intent-filter']
        : [];
      const specs = [
        { action: 'android.intent.action.SEND', mimeType: 'text/plain' },
        { action: 'android.intent.action.SEND', mimeType: 'image/*' },
        { action: 'android.intent.action.SEND_MULTIPLE', mimeType: 'image/*' },
      ];
      for (const spec of specs) {
        if (!hasIntentFilter(filters, spec.action, spec.mimeType)) {
          filters.push({
            action: [{ $: { 'android:name': spec.action } }],
            category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }],
            data: [{ $: { 'android:mimeType': spec.mimeType } }],
          });
        }
      }
      mainActivity['intent-filter'] = filters;
    }
    return modConfig;
  });

  // 2. Register ResonanceSharePackage in MainApplication.kt
  config = withMainApplication(config, (modConfig) => {
    let contents = modConfig.modResults.contents;
    if (!contents.includes('ResonanceSharePackage')) {
      const ktAnchor = 'PackageList(this).packages.apply {';
      if (contents.includes(ktAnchor)) {
        contents = contents.replace(
          ktAnchor,
          `${ktAnchor}\n              add(ResonanceSharePackage())`
        );
      } else {
        throw new Error(
          '[withAndroidShareTarget] Could not locate "PackageList(this).packages.apply {" in MainApplication.kt'
        );
      }
      modConfig.modResults.contents = contents;
    }
    return modConfig;
  });

  // 3. Emit Kotlin source files + ProGuard rules
  config = withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const packageName =
        modConfig.android?.package || 'app.resonance.journal';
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
        path.join(javaDir, 'ResonanceShareModule.kt'),
        buildModuleKotlin(packageName),
        'utf8'
      );
      fs.writeFileSync(
        path.join(javaDir, 'ResonanceSharePackage.kt'),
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
        if (!current.includes('ResonanceShareModule')) {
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
