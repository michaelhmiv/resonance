/**
 * Expo config plugin: Android Foreground Service (`dataSync`) + partial WakeLock
 * so long-running embedding, library re-embedding, and file imports continue
 * seamlessly after the user leaves the app or locks the screen.
 *
 * Zero external npm dependencies — injects 3 minimal Kotlin files directly into
 * the app's native package (`app.resonance.journal`), declares the required Android
 * 14/15/16 foreground service permissions + `<service android:foregroundServiceType="dataSync">`,
 * registers `ResonanceBackgroundPackage` in `MainApplication.kt`, and adds
 * R8/ProGuard keep rules.
 */

const fs = require('fs');
const path = require('path');
const {
  withAndroidManifest,
  withDangerousMod,
  withMainApplication,
} = require('@expo/config-plugins');

const REQUIRED_PERMISSIONS = [
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_DATA_SYNC',
  'android.permission.WAKE_LOCK',
  'android.permission.POST_NOTIFICATIONS',
];

const SERVICE_CLASS_NAME = '.ResonanceBackgroundService';

function buildServiceKotlin(packageName) {
  return `package ${packageName}

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat

/**
 * Quiet Android dataSync Foreground Service that keeps the React Native JS runtime,
 * SQLite writes, ONNX Runtime threads, and OpenRouter HTTP batches alive when the
 * user switches apps or turns off the screen.
 */
class ResonanceBackgroundService : Service() {

  companion object {
    const val CHANNEL_ID = "resonance_background_work"
    const val CHANNEL_NAME = "Background Library & Embeddings"
    const val NOTIFICATION_ID = 42071

    const val ACTION_START_OR_UPDATE = "${packageName}.action.BG_START_OR_UPDATE"
    const val ACTION_STOP = "${packageName}.action.BG_STOP"

    const val EXTRA_TITLE = "title"
    const val EXTRA_TEXT = "text"
    const val EXTRA_PROGRESS = "progress"
    const val EXTRA_MAX = "max"

    private const val WAKELOCK_TIMEOUT_MS = 30L * 60L * 1000L // 30m rolling timeout

    @Volatile
    var isRunning: Boolean = false
      private set

    private val lock = Any()
    private var activeInstance: ResonanceBackgroundService? = null

    fun ensureChannel(context: Context) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (manager.getNotificationChannel(CHANNEL_ID) == null) {
          val channel = NotificationChannel(
            CHANNEL_ID,
            CHANNEL_NAME,
            NotificationManager.IMPORTANCE_LOW
          ).apply {
            description = "Keeps library loading and passage embedding running in the background."
            setShowBadge(false)
            enableLights(false)
            enableVibration(false)
            setSound(null, null)
          }
          manager.createNotificationChannel(channel)
        }
      }
    }

    fun buildNotification(
      context: Context,
      title: String,
      text: String,
      progress: Int,
      max: Int
    ): Notification {
      ensureChannel(context)

      val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
      }
      val pendingFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      } else {
        PendingIntent.FLAG_UPDATE_CURRENT
      }
      val contentIntent = launchIntent?.let {
        PendingIntent.getActivity(context, 0, it, pendingFlags)
      }

      val iconRes = if (context.applicationInfo.icon != 0) {
        context.applicationInfo.icon
      } else {
        android.R.drawable.stat_sys_download
      }

      val builder = NotificationCompat.Builder(context, CHANNEL_ID)
        .setContentTitle(title)
        .setContentText(text)
        .setSmallIcon(iconRes)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setSilent(true)
        .setPriority(NotificationCompat.PRIORITY_LOW)
        .setCategory(NotificationCompat.CATEGORY_PROGRESS)
        .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)

      if (contentIntent != null) {
        builder.setContentIntent(contentIntent)
      }

      if (max > 0) {
        val clamped = progress.coerceIn(0, max)
        builder.setProgress(max, clamped, false)
      } else {
        builder.setProgress(0, 0, true)
      }

      return builder.build()
    }

    fun updateNotificationIfRunning(
      context: Context,
      title: String,
      text: String,
      progress: Int,
      max: Int
    ): Boolean {
      val instance = synchronized(lock) { activeInstance }
      if (!isRunning || instance == null) return false
      try {
        instance.refreshWakeLock()
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        manager.notify(NOTIFICATION_ID, buildNotification(context, title, text, progress, max))
        return true
      } catch (_: Throwable) {
        return false
      }
    }

    fun stopIfRunning() {
      val instance = synchronized(lock) { activeInstance }
      instance?.stopServiceInternal()
    }
  }

  private var wakeLock: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    synchronized(lock) {
      activeInstance = this
    }
    ensureChannel(this)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      stopServiceInternal()
      return START_NOT_STICKY
    }

    val title = intent?.getStringExtra(EXTRA_TITLE) ?: "Resonance"
    val text = intent?.getStringExtra(EXTRA_TEXT) ?: "Embedding in background…"
    val progress = intent?.getIntExtra(EXTRA_PROGRESS, 0) ?: 0
    val max = intent?.getIntExtra(EXTRA_MAX, 0) ?: 0

    val notification = buildNotification(this, title, text, progress, max)

    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(
          NOTIFICATION_ID,
          notification,
          ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
        )
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
      isRunning = true
      refreshWakeLock()
    } catch (_: Throwable) {
      // Never crash if Android denies FGS start under rare OEM/quota conditions
      stopServiceInternal()
    }

    return START_NOT_STICKY
  }

  // Android 15+ (API 35) dataSync foreground service timeout callback — stop cleanly
  override fun onTimeout(startId: Int, fgsType: Int) {
    stopServiceInternal()
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    // If the user force-swipes the app out of Recents, clean up the notification & lock.
    stopServiceInternal()
    super.onTaskRemoved(rootIntent)
  }

  override fun onDestroy() {
    releaseWakeLock()
    synchronized(lock) {
      if (activeInstance === this) {
        activeInstance = null
      }
    }
    isRunning = false
    super.onDestroy()
  }

  private fun refreshWakeLock() {
    synchronized(lock) {
      try {
        if (wakeLock == null) {
          val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
          wakeLock = pm.newWakeLock(
            PowerManager.PARTIAL_WAKE_LOCK,
            "Resonance:BackgroundEmbedding"
          ).apply {
            setReferenceCounted(false)
          }
        }
        wakeLock?.acquire(WAKELOCK_TIMEOUT_MS)
      } catch (_: Throwable) {
        // Ignore if OEM blocks WakeLock
      }
    }
  }

  private fun releaseWakeLock() {
    synchronized(lock) {
      try {
        val wl = wakeLock
        if (wl != null && wl.isHeld) {
          wl.release()
        }
      } catch (_: Throwable) {
        // Ignore release race
      } finally {
        wakeLock = null
      }
    }
  }

  private fun stopServiceInternal() {
    isRunning = false
    releaseWakeLock()
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
        stopForeground(STOP_FOREGROUND_REMOVE)
      } else {
        @Suppress("DEPRECATION")
        stopForeground(true)
      }
    } catch (_: Throwable) {
      // Ignore if not currently foreground
    }
    stopSelf()
  }
}
`;
}

function buildModuleKotlin(packageName) {
  return `package ${packageName}

import android.content.Intent
import android.os.Build
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class ResonanceBackgroundModule(
  private val reactContext: ReactApplicationContext
) : ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "ResonanceBackgroundService"

  @ReactMethod
  fun startOrUpdate(
    title: String,
    text: String,
    progress: Int,
    max: Int,
    promise: Promise
  ) {
    try {
      // Fast path: if the foreground service is already running, update notification
      // and renew WakeLock in-place without invoking startForegroundService() again.
      if (ResonanceBackgroundService.updateNotificationIfRunning(
          reactContext,
          title,
          text,
          progress,
          max
        )
      ) {
        promise.resolve(true)
        return
      }

      val intent = Intent(reactContext, ResonanceBackgroundService::class.java).apply {
        action = ResonanceBackgroundService.ACTION_START_OR_UPDATE
        putExtra(ResonanceBackgroundService.EXTRA_TITLE, title)
        putExtra(ResonanceBackgroundService.EXTRA_TEXT, text)
        putExtra(ResonanceBackgroundService.EXTRA_PROGRESS, progress)
        putExtra(ResonanceBackgroundService.EXTRA_MAX, max)
      }

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        ContextCompat.startForegroundService(reactContext, intent)
      } else {
        reactContext.startService(intent)
      }
      promise.resolve(true)
    } catch (_: Throwable) {
      // Gracefully resolve false if OS blocks FGS start while already backgrounded
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun stop(promise: Promise) {
    try {
      ResonanceBackgroundService.stopIfRunning()
      val intent = Intent(reactContext, ResonanceBackgroundService::class.java)
      reactContext.stopService(intent)
      promise.resolve(true)
    } catch (_: Throwable) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun isRunning(promise: Promise) {
    promise.resolve(ResonanceBackgroundService.isRunning)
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

class ResonanceBackgroundPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(ResonanceBackgroundModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
`;
}

function buildProguardRules(packageName) {
  return `
# ResonanceBackgroundService native bridge (added by withBackgroundKeepAlive)
-keep class ${packageName}.ResonanceBackgroundService { *; }
-keep class ${packageName}.ResonanceBackgroundModule { *; }
-keep class ${packageName}.ResonanceBackgroundPackage { *; }
`;
}

module.exports = function withBackgroundKeepAlive(config) {
  // 1. Declare permissions + dataSync foreground service in AndroidManifest.xml
  config = withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults.manifest;

    if (!Array.isArray(manifest['uses-permission'])) {
      manifest['uses-permission'] = [];
    }
    const existingPerms = new Set(
      manifest['uses-permission'].map((p) => p?.$?.['android:name']).filter(Boolean)
    );
    for (const perm of REQUIRED_PERMISSIONS) {
      if (!existingPerms.has(perm)) {
        manifest['uses-permission'].push({
          $: { 'android:name': perm },
        });
      }
    }

    const app = manifest.application?.[0];
    if (app) {
      if (!Array.isArray(app.service)) {
        app.service = [];
      }
      const hasService = app.service.some(
        (s) => s?.$?.['android:name'] === SERVICE_CLASS_NAME
      );
      if (!hasService) {
        app.service.push({
          $: {
            'android:name': SERVICE_CLASS_NAME,
            'android:exported': 'false',
            'android:foregroundServiceType': 'dataSync',
          },
        });
      }
    }

    return modConfig;
  });

  // 2. Register ResonanceBackgroundPackage inside MainApplication.kt
  config = withMainApplication(config, (modConfig) => {
    let contents = modConfig.modResults.contents;
    if (!contents.includes('ResonanceBackgroundPackage')) {
      const ktAnchor = 'PackageList(this).packages.apply {';
      if (contents.includes(ktAnchor)) {
        contents = contents.replace(
          ktAnchor,
          `${ktAnchor}\n              add(ResonanceBackgroundPackage())`
        );
      } else {
        throw new Error(
          '[withBackgroundKeepAlive] Could not locate "PackageList(this).packages.apply {" in MainApplication.kt'
        );
      }
      modConfig.modResults.contents = contents;
    }
    return modConfig;
  });

  // 3. Emit Kotlin source files + ProGuard keep rules into generated android/ project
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
        path.join(javaDir, 'ResonanceBackgroundService.kt'),
        buildServiceKotlin(packageName),
        'utf8'
      );
      fs.writeFileSync(
        path.join(javaDir, 'ResonanceBackgroundModule.kt'),
        buildModuleKotlin(packageName),
        'utf8'
      );
      fs.writeFileSync(
        path.join(javaDir, 'ResonanceBackgroundPackage.kt'),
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
        if (!current.includes('ResonanceBackgroundModule')) {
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

// Export generators for unit verification
module.exports._internals = {
  REQUIRED_PERMISSIONS,
  SERVICE_CLASS_NAME,
  buildServiceKotlin,
  buildModuleKotlin,
  buildPackageKotlin,
};
