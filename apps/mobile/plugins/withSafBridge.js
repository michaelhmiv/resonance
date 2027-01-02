/**
 * Expo config plugin: Zero-dependency native Android SAF Bridge
 * (`ResonanceSafBridgeModule`) for:
 *  1. Fast, deep, background-thread folder tree listing via Android
 *     `DocumentsContract.buildChildDocumentsUriUsingTree()` + `ContentResolver.query()`,
 *     reading real `COLUMN_DISPLAY_NAME`, `COLUMN_MIME_TYPE`, `COLUMN_SIZE`,
 *     and `COLUMN_LAST_MODIFIED` in a single IPC query per folder and properly
 *     waiting on cloud-provider `DocumentsContract.EXTRA_LOADING` hydration
 *     (Google Drive, OneDrive, Dropbox, Nextcloud).
 *  2. Resolving a SAF tree URI's real human folder display name (e.g. "Christianity").
 *  3. In-place Markdown text file upsert into a user-picked SAF folder
 *     (for Live Automatic Markdown Mirror without Android creating `file (1).md` duplicates).
 */

const fs = require('fs');
const path = require('path');
const {
  withDangerousMod,
  withMainApplication,
} = require('@expo/config-plugins');

function buildModuleKotlin(packageName) {
  return `package ${packageName}

import android.content.ContentResolver
import android.database.ContentObserver
import android.database.Cursor
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.DocumentsContract
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStream
import java.util.ArrayDeque
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

class ResonanceSafBridgeModule(
  private val reactContext: ReactApplicationContext
) : ReactContextBaseJavaModule(reactContext) {

  // Separate cached pool for read/scan calls from single-thread writer so cancelled
  // or slow cloud SAF scans never starve Markdown mirror writes or display-name queries.
  private val scanExecutor = Executors.newCachedThreadPool()
  private val writeExecutor = Executors.newSingleThreadExecutor()
  private val scanGeneration = AtomicLong(0L)

  override fun getName(): String = "ResonanceSafBridge"

  private fun normalizeTreeUri(raw: String): Uri {
    val trimmed = raw.trim().trimEnd('/')
    return Uri.parse(trimmed)
  }

  private fun querySingleDisplayName(cr: ContentResolver, docUri: Uri): String? {
    val projection = arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
    var cursor: Cursor? = null
    return try {
      cursor = cr.query(docUri, projection, null, null, null)
      if (cursor != null && cursor.moveToFirst()) {
        val idx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
        if (idx >= 0) cursor.getString(idx) else null
      } else {
        null
      }
    } catch (_: Throwable) {
      null
    } finally {
      try {
        cursor?.close()
      } catch (_: Throwable) {
      }
    }
  }

  private data class ChildDocRow(
    val docId: String,
    val displayName: String,
    val mimeType: String,
    val sizeBytes: Long,
    val lastModifiedMs: Long
  )

  private data class QueueNode(
    val docId: String,
    val relativePath: String,
    val depth: Int
  )

  private fun readCursorRows(cursor: Cursor): List<ChildDocRow> {
    val rows = ArrayList<ChildDocRow>()
    val idIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
    val nameIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
    val mimeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE)
    val sizeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE)
    val modIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED)

    while (cursor.moveToNext()) {
      val docId = if (idIdx >= 0) cursor.getString(idIdx) else null
      if (docId.isNullOrEmpty()) continue
      val name = if (nameIdx >= 0 && !cursor.isNull(nameIdx)) cursor.getString(nameIdx) ?: "" else ""
      val mime = if (mimeIdx >= 0 && !cursor.isNull(mimeIdx)) cursor.getString(mimeIdx) ?: "" else ""
      val size = if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) cursor.getLong(sizeIdx) else 0L
      val mod = if (modIdx >= 0 && !cursor.isNull(modIdx)) cursor.getLong(modIdx) else 0L
      rows.add(ChildDocRow(docId, name, mime, size, mod))
    }
    return rows
  }

  /**
   * Query children of a SAF folder while properly respecting Android's cloud
   * DocumentsProvider \`EXTRA_LOADING\` protocol (used by Google Drive / OneDrive
   * when hydrating cold remote folders).
   */
  private fun queryChildrenWithCloudWait(
    cr: ContentResolver,
    childrenUri: Uri,
    isCloudAuthority: Boolean,
    isCancelled: () -> Boolean,
    deadlineMs: Long
  ): List<ChildDocRow> {
    val projection = arrayOf(
      DocumentsContract.Document.COLUMN_DOCUMENT_ID,
      DocumentsContract.Document.COLUMN_DISPLAY_NAME,
      DocumentsContract.Document.COLUMN_MIME_TYPE,
      DocumentsContract.Document.COLUMN_SIZE,
      DocumentsContract.Document.COLUMN_LAST_MODIFIED
    )

    val maxAttempts = if (isCloudAuthority) 4 else 1
    var lastRows: List<ChildDocRow> = emptyList()

    for (attempt in 0 until maxAttempts) {
      if (isCancelled() || System.currentTimeMillis() >= deadlineMs) {
        return lastRows
      }
      var cursor: Cursor? = null
      var isLoading = false
      try {
        cursor = cr.query(childrenUri, projection, null, null, null)
        if (cursor == null) {
          return lastRows
        }
        val extras = cursor.extras
        isLoading = extras != null && extras.getBoolean(DocumentsContract.EXTRA_LOADING, false)
        lastRows = readCursorRows(cursor)

        if (!isLoading) {
          // On cold cloud folders, Google Drive occasionally returns an empty initial
          // snapshot right before pushing its async cache update. Retry once quickly.
          if (isCloudAuthority && lastRows.isEmpty() && attempt == 0) {
            Thread.sleep(350)
            continue
          }
          return lastRows
        }

        // Wait on ContentObserver notification (or timeout) for Drive to finish loading
        val latch = CountDownLatch(1)
        val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
          override fun onChange(selfChange: Boolean) {
            latch.countDown()
          }
        }
        try {
          cursor.registerContentObserver(observer)
          val remainingMs = (deadlineMs - System.currentTimeMillis()).coerceIn(100L, 1200L)
          latch.await(remainingMs, TimeUnit.MILLISECONDS)
        } catch (_: Throwable) {
          Thread.sleep(600)
        } finally {
          try {
            cursor.unregisterContentObserver(observer)
          } catch (_: Throwable) {
          }
        }
      } finally {
        try {
          cursor?.close()
        } catch (_: Throwable) {
        }
      }
    }

    return lastRows
  }

  @ReactMethod
  fun cancelDirectoryScan() {
    scanGeneration.incrementAndGet()
  }

  @ReactMethod
  fun getTreeDisplayName(treeUriString: String, promise: Promise) {
    scanExecutor.execute {
      try {
        val cr = reactContext.contentResolver
        val treeUri = normalizeTreeUri(treeUriString)
        val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
        val rootDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, rootDocId)
        val name = querySingleDisplayName(cr, rootDocUri)
        promise.resolve(name)
      } catch (_: Throwable) {
        promise.resolve(null)
      }
    }
  }

  @ReactMethod
  fun listDirectoryTree(
    treeUriString: String,
    maxDepth: Int,
    maxFolders: Int,
    maxFiles: Int,
    promise: Promise
  ) {
    val myGen = scanGeneration.incrementAndGet()
    val isCancelled = { scanGeneration.get() != myGen }
    val deadlineMs = System.currentTimeMillis() + 90_000L
    scanExecutor.execute {
      val result = JSONObject()
      val entriesArray = JSONArray()
      try {
        val cr = reactContext.contentResolver
        val treeUri = normalizeTreeUri(treeUriString)
        val authority = (treeUri.authority ?: "").lowercase()
        val isCloudAuthority =
          authority.contains("docs.storage") ||
            authority.contains("onedrive") ||
            authority.contains("skydrive") ||
            authority.contains("dropbox") ||
            authority.contains("box.android") ||
            authority.contains("nextcloud") ||
            authority.contains("owncloud")

        val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
        val rootDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, rootDocId)
        val rootDisplayName = querySingleDisplayName(cr, rootDocUri)

        val queue = ArrayDeque<QueueNode>()
        val visited = HashSet<String>()
        queue.add(QueueNode(rootDocId, "", 0))
        visited.add(rootDocId)

        var foldersScanned = 0
        var filesFound = 0
        var failedSubfolders = 0
        var hitLimit = false
        var timedOut = false

        while (queue.isNotEmpty()) {
          if (isCancelled()) {
            break
          }
          if (System.currentTimeMillis() >= deadlineMs) {
            timedOut = true
            break
          }
          if (foldersScanned >= maxFolders || filesFound >= maxFiles) {
            hitLimit = true
            break
          }
          val node = queue.removeFirst()
          val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, node.docId)
          val children: List<ChildDocRow> = try {
            queryChildrenWithCloudWait(cr, childrenUri, isCloudAuthority, isCancelled, deadlineMs)
          } catch (sec: SecurityException) {
            if (node.depth == 0) {
              result.put("permissionLost", true)
              result.put("rootDisplayName", rootDisplayName ?: JSONObject.NULL)
              result.put("foldersScanned", 0)
              result.put("failedSubfolders", 0)
              result.put("hitLimit", false)
              result.put("entries", entriesArray)
              promise.resolve(result.toString())
              return@execute
            }
            failedSubfolders++
            continue
          } catch (_: Throwable) {
            if (node.depth == 0) {
              throw RuntimeException("Could not read folder contents.")
            }
            failedSubfolders++
            continue
          }

          foldersScanned++

          for (child in children) {
            val isDir = child.mimeType == DocumentsContract.Document.MIME_TYPE_DIR
            if (isDir) {
              val trimmedName = child.displayName.trim()
              if (trimmedName.startsWith(".")) continue
              if (
                node.depth < maxDepth &&
                !visited.contains(child.docId) &&
                foldersScanned + queue.size < maxFolders
              ) {
                visited.add(child.docId)
                val folderName = if (trimmedName.isNotEmpty()) trimmedName else "Subfolder"
                val nextRel = if (node.relativePath.isEmpty()) folderName else "\${node.relativePath}/\$folderName"
                queue.add(QueueNode(child.docId, nextRel, node.depth + 1))
              }
              continue
            }

            if (filesFound >= maxFiles) {
              hitLimit = true
              break
            }

            val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, child.docId)
            val obj = JSONObject()
            obj.put("uri", docUri.toString())
            obj.put("docId", child.docId)
            obj.put("displayName", child.displayName)
            obj.put("mimeType", child.mimeType)
            obj.put("sizeBytes", child.sizeBytes)
            obj.put("lastModifiedMs", child.lastModifiedMs)
            obj.put("relativePath", node.relativePath)
            entriesArray.put(obj)
            filesFound++
          }
        }

        result.put("permissionLost", false)
        result.put("rootDisplayName", rootDisplayName ?: JSONObject.NULL)
        result.put("foldersScanned", foldersScanned)
        result.put("failedSubfolders", failedSubfolders)
        result.put("hitLimit", hitLimit)
        result.put("timedOut", timedOut)
        result.put("entries", entriesArray)
        promise.resolve(result.toString())
      } catch (sec: SecurityException) {
        result.put("permissionLost", true)
        result.put("rootDisplayName", JSONObject.NULL)
        result.put("foldersScanned", 0)
        result.put("failedSubfolders", 0)
        result.put("hitLimit", false)
        result.put("entries", entriesArray)
        promise.resolve(result.toString())
      } catch (t: Throwable) {
        promise.reject("SAF_SCAN_ERROR", t.message ?: "Could not scan folder", t)
      }
    }
  }

  private fun findChildByName(
    cr: ContentResolver,
    treeUri: Uri,
    parentDocId: String,
    targetName: String,
    wantDir: Boolean
  ): String? {
    val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId)
    val projection = arrayOf(
      DocumentsContract.Document.COLUMN_DOCUMENT_ID,
      DocumentsContract.Document.COLUMN_DISPLAY_NAME,
      DocumentsContract.Document.COLUMN_MIME_TYPE
    )
    var cursor: Cursor? = null
    return try {
      cursor = cr.query(childrenUri, projection, null, null, null)
      if (cursor == null) return null
      val idIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
      val nameIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
      val mimeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE)
      while (cursor.moveToNext()) {
        val name = if (nameIdx >= 0 && !cursor.isNull(nameIdx)) cursor.getString(nameIdx) else null
        if (name != targetName) continue
        val mime = if (mimeIdx >= 0 && !cursor.isNull(mimeIdx)) cursor.getString(mimeIdx) else ""
        val isDir = mime == DocumentsContract.Document.MIME_TYPE_DIR
        if (isDir == wantDir) {
          return if (idIdx >= 0) cursor.getString(idIdx) else null
        }
      }
      null
    } catch (_: Throwable) {
      null
    } finally {
      try {
        cursor?.close()
      } catch (_: Throwable) {
      }
    }
  }

  private fun openTruncateOutputStream(cr: ContentResolver, uri: Uri): OutputStream? {
    return try {
      cr.openOutputStream(uri, "wt")
    } catch (_: Throwable) {
      try {
        cr.openOutputStream(uri, "w")
      } catch (_: Throwable) {
        null
      }
    }
  }

  /**
   * Upsert a batch of UTF-8 text/Markdown files inside a SAF tree URI, creating
   * intermediate directories as needed and overwriting existing files in place
   * (zero \`file (1).md\` duplicates).
   */
  @ReactMethod
  fun writeTextFilesToTree(treeUriString: String, filesJson: String, promise: Promise) {
    writeExecutor.execute {
      val result = JSONObject()
      val writtenPaths = JSONArray()
      try {
        val cr = reactContext.contentResolver
        val treeUri = normalizeTreeUri(treeUriString)
        val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
        val items = JSONArray(filesJson)

        val dirCache = HashMap<String, String>()
        dirCache[""] = rootDocId
        // Cache child lookup maps per parentDocId so N files in one folder cost 1 IPC query
        val childDirsCache = HashMap<String, HashMap<String, String>>()
        val childFilesCache = HashMap<String, HashMap<String, String>>()

        fun loadChildrenMap(parentDocId: String) {
          if (childFilesCache.containsKey(parentDocId)) return
          val dirs = HashMap<String, String>()
          val files = HashMap<String, String>()
          val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId)
          val projection = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE
          )
          var cursor: Cursor? = null
          try {
            cursor = cr.query(childrenUri, projection, null, null, null)
            if (cursor != null) {
              val idIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
              val nameIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
              val mimeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE)
              while (cursor.moveToNext()) {
                val id = if (idIdx >= 0 && !cursor.isNull(idIdx)) cursor.getString(idIdx) else null
                val name = if (nameIdx >= 0 && !cursor.isNull(nameIdx)) cursor.getString(nameIdx) else null
                if (id.isNullOrEmpty() || name.isNullOrEmpty()) continue
                val mime = if (mimeIdx >= 0 && !cursor.isNull(mimeIdx)) cursor.getString(mimeIdx) else ""
                if (mime == DocumentsContract.Document.MIME_TYPE_DIR) {
                  dirs[name] = id
                } else {
                  files[name] = id
                }
              }
            }
          } catch (_: Throwable) {
          } finally {
            try {
              cursor?.close()
            } catch (_: Throwable) {
            }
          }
          childDirsCache[parentDocId] = dirs
          childFilesCache[parentDocId] = files
        }

        var written = 0
        var failed = 0
        var lastError: String? = null

        fun ensureDir(relDir: String): String {
          dirCache[relDir]?.let { return it }
          val parts = relDir.split("/").filter { it.isNotEmpty() }
          var curPath = ""
          var curDocId = rootDocId
          for (segment in parts) {
            curPath = if (curPath.isEmpty()) segment else "\$curPath/\$segment"
            val cached = dirCache[curPath]
            if (cached != null) {
              curDocId = cached
              continue
            }
            loadChildrenMap(curDocId)
            val existing = childDirsCache[curDocId]?.get(segment)
            if (existing != null) {
              dirCache[curPath] = existing
              curDocId = existing
            } else {
              val parentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, curDocId)
              val createdUri = DocumentsContract.createDocument(
                cr,
                parentUri,
                DocumentsContract.Document.MIME_TYPE_DIR,
                segment
              ) ?: throw IllegalStateException("Could not create folder '\$segment'")
              val createdId = DocumentsContract.getDocumentId(createdUri)
              childDirsCache[curDocId]?.put(segment, createdId)
              dirCache[curPath] = createdId
              curDocId = createdId
            }
          }
          return curDocId
        }

        for (i in 0 until items.length()) {
          val item = items.getJSONObject(i)
          val relPath = item.getString("relativePath").trim().trimStart('/')
          val content = item.getString("content")
          val mimeType = item.optString("mimeType", "text/markdown").ifEmpty { "text/markdown" }
          if (relPath.isEmpty()) continue

          try {
            val slashIdx = relPath.lastIndexOf('/')
            val parentRel = if (slashIdx >= 0) relPath.substring(0, slashIdx) else ""
            val fileName = if (slashIdx >= 0) relPath.substring(slashIdx + 1) else relPath
            val parentDocId = ensureDir(parentRel)

            loadChildrenMap(parentDocId)
            val existingDocId = childFilesCache[parentDocId]?.get(fileName)
            val targetUri = if (existingDocId != null) {
              DocumentsContract.buildDocumentUriUsingTree(treeUri, existingDocId)
            } else {
              val parentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, parentDocId)
              val createdUri = DocumentsContract.createDocument(cr, parentUri, mimeType, fileName)
                ?: throw IllegalStateException("Could not create file '\$fileName'")
              childFilesCache[parentDocId]?.put(fileName, DocumentsContract.getDocumentId(createdUri))
              createdUri
            }

            val out = openTruncateOutputStream(cr, targetUri)
              ?: throw IllegalStateException("Could not open output stream for '\$fileName'")
            out.use { stream ->
              stream.write(content.toByteArray(Charsets.UTF_8))
              stream.flush()
            }
            written++
            writtenPaths.put(relPath)
          } catch (sec: SecurityException) {
            result.put("written", written)
            result.put("failed", items.length() - written)
            result.put("permissionLost", true)
            result.put("writtenPaths", writtenPaths)
            result.put("error", sec.message ?: "Folder write permission lost")
            promise.resolve(result.toString())
            return@execute
          } catch (t: Throwable) {
            failed++
            lastError = t.message
          }
        }

        result.put("written", written)
        result.put("failed", failed)
        result.put("permissionLost", false)
        result.put("writtenPaths", writtenPaths)
        if (lastError != null) result.put("error", lastError)
        promise.resolve(result.toString())
      } catch (sec: SecurityException) {
        result.put("written", 0)
        result.put("failed", 0)
        result.put("permissionLost", true)
        result.put("writtenPaths", writtenPaths)
        result.put("error", sec.message ?: "Folder write permission lost")
        promise.resolve(result.toString())
      } catch (t: Throwable) {
        promise.reject("SAF_WRITE_ERROR", t.message ?: "Could not write files to folder", t)
      }
    }
  }

  /**
   * Delete stale mirrored files by relative path inside a SAF tree URI.
   */
  @ReactMethod
  fun deleteFilesFromTree(treeUriString: String, pathsJson: String, promise: Promise) {
    writeExecutor.execute {
      val result = JSONObject()
      var deleted = 0
      try {
        val cr = reactContext.contentResolver
        val treeUri = normalizeTreeUri(treeUriString)
        val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
        val paths = JSONArray(pathsJson)
        val dirCache = HashMap<String, String>()
        dirCache[""] = rootDocId

        fun resolveDir(relDir: String): String? {
          dirCache[relDir]?.let { return it }
          val parts = relDir.split("/").filter { it.isNotEmpty() }
          var curPath = ""
          var curDocId = rootDocId
          for (segment in parts) {
            curPath = if (curPath.isEmpty()) segment else "\$curPath/\$segment"
            val cached = dirCache[curPath]
            if (cached != null) {
              curDocId = cached
              continue
            }
            val next = findChildByName(cr, treeUri, curDocId, segment, true) ?: return null
            dirCache[curPath] = next
            curDocId = next
          }
          return curDocId
        }

        for (i in 0 until paths.length()) {
          val relPath = paths.getString(i).trim().trimStart('/')
          if (relPath.isEmpty()) continue
          try {
            val slashIdx = relPath.lastIndexOf('/')
            val parentRel = if (slashIdx >= 0) relPath.substring(0, slashIdx) else ""
            val fileName = if (slashIdx >= 0) relPath.substring(slashIdx + 1) else relPath
            val parentDocId = resolveDir(parentRel) ?: continue
            val existingDocId = findChildByName(cr, treeUri, parentDocId, fileName, false) ?: continue
            val targetUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, existingDocId)
            if (DocumentsContract.deleteDocument(cr, targetUri)) {
              deleted++
            }
          } catch (_: Throwable) {
          }
        }
        result.put("deleted", deleted)
        promise.resolve(result.toString())
      } catch (t: Throwable) {
        result.put("deleted", deleted)
        result.put("error", t.message ?: "Could not delete stale files")
        promise.resolve(result.toString())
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

class ResonanceSafBridgePackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(ResonanceSafBridgeModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
`;
}

function buildProguardRules(packageName) {
  return `
# ResonanceSafBridge native module (added by withSafBridge)
-keep class ${packageName}.ResonanceSafBridgeModule { *; }
-keep class ${packageName}.ResonanceSafBridgePackage { *; }
`;
}

module.exports = function withSafBridge(config) {
  // 1. Register ResonanceSafBridgePackage in MainApplication.kt
  config = withMainApplication(config, (modConfig) => {
    let contents = modConfig.modResults.contents;
    if (!contents.includes('ResonanceSafBridgePackage')) {
      const ktAnchor = 'PackageList(this).packages.apply {';
      if (contents.includes(ktAnchor)) {
        contents = contents.replace(
          ktAnchor,
          `${ktAnchor}\n              add(ResonanceSafBridgePackage())`
        );
      } else {
        throw new Error(
          '[withSafBridge] Could not locate "PackageList(this).packages.apply {" in MainApplication.kt'
        );
      }
      modConfig.modResults.contents = contents;
    }
    return modConfig;
  });

  // 2. Emit Kotlin module + package + ProGuard rules into generated android/ project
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
        path.join(javaDir, 'ResonanceSafBridgeModule.kt'),
        buildModuleKotlin(packageName),
        'utf8'
      );
      fs.writeFileSync(
        path.join(javaDir, 'ResonanceSafBridgePackage.kt'),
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
        if (!current.includes('ResonanceSafBridgeModule')) {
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
