/**
 * Expo config plugin: opt-in Android FLAG_SECURE privacy screen module.
 *
 * Exposes `ResonancePrivacyModule.setSecureFlag(enabled: boolean)` to hide
 * journal text in the Android Recents thumbnail when the user opts in via
 * Settings -> Privacy & Security.
 */

const fs = require('fs');
const path = require('path');
const {
  withDangerousMod,
  withMainApplication,
} = require('@expo/config-plugins');

function buildModuleKotlin(packageName) {
  return `package ${packageName}

import android.view.WindowManager
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class ResonancePrivacyModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  companion object {
    const val MODULE_NAME = "ResonancePrivacyModule"
  }

  override fun getName(): String = MODULE_NAME

  @ReactMethod
  fun setSecureFlag(enabled: Boolean, promise: Promise) {
    val activity = reactContext.currentActivity
    if (activity == null) {
      promise.resolve(false)
      return
    }
    activity.runOnUiThread {
      try {
        if (enabled) {
          activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        } else {
          activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
        }
        promise.resolve(true)
      } catch (e: Exception) {
        promise.resolve(false)
      }
    }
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

class ResonancePrivacyPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(ResonancePrivacyModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
`;
}

function buildProguardRules(packageName) {
  return `
# ResonancePrivacyModule (FLAG_SECURE opt-in privacy screen)
-keep class ${packageName}.ResonancePrivacyModule { *; }
-keep class ${packageName}.ResonancePrivacyPackage { *; }
`;
}

module.exports = function withPrivacyScreen(config) {
  config = withMainApplication(config, (modConfig) => {
    let contents = modConfig.modResults.contents;
    if (!contents.includes('ResonancePrivacyPackage')) {
      const ktAnchor = 'PackageList(this).packages.apply {';
      if (contents.includes(ktAnchor)) {
        contents = contents.replace(
          ktAnchor,
          `${ktAnchor}\n              add(ResonancePrivacyPackage())`
        );
      } else {
        throw new Error(
          '[withPrivacyScreen] Could not locate "PackageList(this).packages.apply {" in MainApplication.kt'
        );
      }
      modConfig.modResults.contents = contents;
    }
    return modConfig;
  });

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
        path.join(javaDir, 'ResonancePrivacyModule.kt'),
        buildModuleKotlin(packageName),
        'utf8'
      );
      fs.writeFileSync(
        path.join(javaDir, 'ResonancePrivacyPackage.kt'),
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
        if (!current.includes('ResonancePrivacyModule')) {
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
