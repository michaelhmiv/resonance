/**
 * Backup & Sync Settings Section (Q1–Q19).
 *
 * Quiet, reverent controls for:
 *  - Opt-in Google Drive `appDataFolder` automatic backup & restore
 *  - Optional end-to-end passphrase encryption + printable Recovery Key (Q8, Q9)
 *  - Manual single-file `.resbackup` export/import via OS share sheet (Q10, Q11)
 *  - Pre-restore safety snapshot rollback ("Undo last restore", Q12)
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useKeyboardHeight } from '../utils/useKeyboardHeight';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  radii,
  spacing,
  useReducedMotion,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import { hapticLight, showToast } from '@resonance/ui';
import type { BackupManifest, DriveRemoteManifest, RestoreSummary } from '@resonance/core';
import {
  ActionRow,
  InfoRow,
  QuietNote,
  RowDivider,
  Section,
  ToggleRow,
} from '../screens/settings/components';
import { formatBytes } from '../db/queries/settingsQueries';
import { useBackupStore } from '../backup/backupStore';
import { estimateBackupAttachmentBytes } from '../backup/backupSerializer';
import {
  exportManualBackup,
  pickBackupFileForPreview,
  restoreFromBackupFile,
} from '../backup/backupService';
import {
  exportCombinedMarkdownFile,
  exportMarkdownVaultZip,
} from '../export/markdownVaultExporter';
import { useMarkdownMirrorStore } from '../export/markdownMirrorService';
import { googleDriveProvider } from '../backup/providers/googleDriveProvider';
import { useJournalStore } from '../journal/journalStore';

function formatRelativeTime(ts: number | null): string {
  if (!ts) return 'Never';
  const diffMin = Math.floor((Date.now() - ts) / 60_000);
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(ts).toLocaleDateString();
}

export function BackupSettingsSection(): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const reducedMotion = useReducedMotion();
  const insets = useSafeAreaInsets();

  const loaded = useBackupStore((s) => s.loaded);
  const status = useBackupStore((s) => s.status);
  const connectedEmail = useBackupStore((s) => s.connectedEmail);
  const autoBackupEnabled = useBackupStore((s) => s.autoBackupEnabled);
  const includePersonalFiles = useBackupStore((s) => s.includePersonalFiles);
  const includeDiaryMedia = useBackupStore((s) => s.includeDiaryMedia);
  const wifiOnlyBlobs = useBackupStore((s) => s.wifiOnlyBlobs);
  const encryptionEnabled = useBackupStore((s) => s.encryptionEnabled);
  const hasConfiguredPassphrase = useBackupStore((s) => s.hasConfiguredPassphrase);
  const lastBackupAt = useBackupStore((s) => s.lastBackupAt);
  const lastErrorKind = useBackupStore((s) => s.lastErrorKind);
  const lastErrorMessage = useBackupStore((s) => s.lastErrorMessage);
  const skippedBlobsForCellular = useBackupStore((s) => s.skippedBlobsForCellular);
  const snapshots = useBackupStore((s) => s.snapshots);
  const load = useBackupStore((s) => s.load);
  const connectGoogleDrive = useBackupStore((s) => s.connectGoogleDrive);
  const disconnectGoogleDrive = useBackupStore((s) => s.disconnectGoogleDrive);
  const setAutoBackupEnabled = useBackupStore((s) => s.setAutoBackupEnabled);
  const setIncludePersonalFiles = useBackupStore((s) => s.setIncludePersonalFiles);
  const setIncludeDiaryMedia = useBackupStore((s) => s.setIncludeDiaryMedia);
  const setWifiOnlyBlobs = useBackupStore((s) => s.setWifiOnlyBlobs);
  const enableEncryption = useBackupStore((s) => s.enableEncryption);
  const disableEncryption = useBackupStore((s) => s.disableEncryption);
  const backupNow = useBackupStore((s) => s.backupNow);
  const restoreFromDrive = useBackupStore((s) => s.restoreFromDrive);
  const undoRestore = useBackupStore((s) => s.undoRestore);

  const mirrorLoaded = useMarkdownMirrorStore((s) => s.loaded);
  const mirrorStatus = useMarkdownMirrorStore((s) => s.status);
  const mirrorLocalUri = useMarkdownMirrorStore((s) => s.localFolderUri);
  const mirrorLocalLabel = useMarkdownMirrorStore((s) => s.localFolderLabel);
  const mirrorLocalPermLost = useMarkdownMirrorStore((s) => s.localPermissionLost);
  const driveMirrorEnabled = useMarkdownMirrorStore((s) => s.driveMirrorEnabled);
  const mirrorLastSyncedAt = useMarkdownMirrorStore((s) => s.lastSyncedAt);
  const mirrorLastError = useMarkdownMirrorStore((s) => s.lastError);
  const loadMirror = useMarkdownMirrorStore((s) => s.load);
  const connectMirrorLocalFolder = useMarkdownMirrorStore((s) => s.connectLocalFolder);
  const disconnectMirrorLocalFolder = useMarkdownMirrorStore((s) => s.disconnectLocalFolder);
  const setDriveMirrorEnabled = useMarkdownMirrorStore((s) => s.setDriveMirrorEnabled);
  const syncMirrorNow = useMarkdownMirrorStore((s) => s.syncNow);

  const localSegmentCount = useJournalStore((s) => s.segments.length);

  const [sizes, setSizes] = useState({
    personalFilesBytes: 0,
    personalFilesCount: 0,
    driveSyncedBooksCount: 0,
    diaryMediaBytes: 0,
    diaryMediaCount: 0,
  });
  const [notice, setNotice] = useState<string | null>(null);
  const [markdownNotice, setMarkdownNotice] = useState<string | null>(null);
  const [includeMediaInMdVault, setIncludeMediaInMdVault] = useState(false);
  const [busy, setBusy] = useState(false);

  // Passphrase setup modal state (Q8, Q9)
  const [encryptModalOpen, setEncryptModalOpen] = useState(false);
  const [passInput, setPassInput] = useState('');
  const [passConfirm, setPassConfirm] = useState('');
  const passConfirmRef = useRef<TextInput>(null);
  const [generatedRecoveryKey, setGeneratedRecoveryKey] = useState<string | null>(null);
  const [ackChecked, setAckChecked] = useState(false);
  const [encryptError, setEncryptError] = useState<string | null>(null);

  // Manual export modal state (Q10: defaults to existing passphrase if set)
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [exportEncrypt, setExportEncrypt] = useState(false);
  const [exportCustomPass, setExportCustomPass] = useState('');

  // Pre-restore preview modal state (Q11)
  const [restorePreview, setRestorePreview] = useState<{
    source: 'file' | 'drive';
    fileUri?: string;
    manifest: BackupManifest | DriveRemoteManifest;
  } | null>(null);
  const modalKbHeight = useKeyboardHeight(encryptModalOpen || exportModalOpen || restorePreview !== null);
  const [restoreSecret, setRestoreSecret] = useState('');
  const [restoreApplySettings, setRestoreApplySettings] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!loaded) void load();
    if (!mirrorLoaded) void loadMirror();
    void estimateBackupAttachmentBytes().then((next) => {
      if (!cancelled) setSizes(next);
    });
    return () => {
      cancelled = true;
    };
  }, [loaded, load, mirrorLoaded, loadMirror]);

  const handleConnectDrive = useCallback(async () => {
    setBusy(true);
    setNotice(null);
    try {
      const email = await connectGoogleDrive();
      setNotice(
        `Connected ${email ?? 'Google Drive'}. Backups run automatically to your own Drive app folder.`
      );
    } catch (err) {
      setNotice(
        err instanceof Error ? err.message : 'Could not connect to Google Drive.'
      );
    } finally {
      setBusy(false);
    }
  }, [connectGoogleDrive]);

  const handleDisconnectDrive = useCallback(async () => {
    setBusy(true);
    try {
      if (driveMirrorEnabled) {
        await setDriveMirrorEnabled(false).catch(() => {});
      }
      await disconnectGoogleDrive();
      setNotice('Disconnected Google Drive. Local data is untouched.');
    } finally {
      setBusy(false);
    }
  }, [disconnectGoogleDrive, driveMirrorEnabled, setDriveMirrorEnabled]);

  const handleBackupNow = useCallback(async () => {
    setBusy(true);
    setNotice(null);
    try {
      const manifest = await backupNow();
      if (manifest) {
        setNotice(
          `Backed up ${manifest.counts.journalSegments} segments, ${manifest.counts.highlights} highlights, and ${manifest.counts.personalBooks} personal book(s).`
        );
        showToast({ message: 'Backup complete', tone: 'success' });
      } else {
        setNotice('Offline — your backup is queued and will run when connected.');
        showToast({ message: 'Backup queued — will run when online', tone: 'default' });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Backup failed.';
      setNotice(msg);
      showToast({ message: msg, tone: 'warning' });
    } finally {
      setBusy(false);
    }
  }, [backupNow]);

  const handleStartDriveRestore = useCallback(async () => {
    setBusy(true);
    setNotice(null);
    setRestoreError(null);
    try {
      const remoteManifest = await googleDriveProvider.getRemoteManifest();
      if (!remoteManifest) {
        setNotice('No Resonance backup was found in your Google Drive.');
        return;
      }
      setRestoreApplySettings(localSegmentCount === 0);
      setRestoreSecret('');
      setRestorePreview({ source: 'drive', manifest: remoteManifest });
    } catch (err) {
      setNotice(
        err instanceof Error ? err.message : 'Could not read Google Drive backup.'
      );
    } finally {
      setBusy(false);
    }
  }, [localSegmentCount]);

  const handleExportMarkdownVault = useCallback(async () => {
    setBusy(true);
    setMarkdownNotice(null);
    try {
      const res = await exportMarkdownVaultZip({ includeMedia: includeMediaInMdVault });
      const mediaNote =
        res.mediaIncludedCount > 0 ? ` · ${res.mediaIncludedCount} media file(s)` : '';
      setMarkdownNotice(
        `Exported Markdown Vault (${formatBytes(res.sizeBytes)} · ${res.fileCount} files · ${res.entryCount} entries · ${res.highlightCount} highlights${mediaNote}).`
      );
    } catch (err) {
      setMarkdownNotice(
        err instanceof Error ? err.message : 'Could not export Markdown Vault.'
      );
    } finally {
      setBusy(false);
    }
  }, [includeMediaInMdVault]);

  const handleShareSingleMarkdown = useCallback(async () => {
    setBusy(true);
    setMarkdownNotice(null);
    try {
      const res = await exportCombinedMarkdownFile();
      setMarkdownNotice(
        `Prepared Markdown file (${formatBytes(res.sizeBytes)} · ${res.entryCount} entries · ${res.highlightCount} highlights).`
      );
    } catch (err) {
      setMarkdownNotice(
        err instanceof Error ? err.message : 'Could not export Markdown file.'
      );
    } finally {
      setBusy(false);
    }
  }, []);

  const handleToggleDriveMirror = useCallback(
    async (next: boolean) => {
      setBusy(true);
      setMarkdownNotice(null);
      try {
        await setDriveMirrorEnabled(next);
        setMarkdownNotice(
          next
            ? 'Auto-syncing readable Markdown files to your Google Drive (Resonance/).'
            : 'Paused Google Drive Markdown mirror. Existing files in Drive were left untouched.'
        );
      } catch (err) {
        setMarkdownNotice(
          err instanceof Error
            ? err.message
            : 'Could not enable Google Drive Markdown mirror.'
        );
      } finally {
        setBusy(false);
      }
    },
    [setDriveMirrorEnabled]
  );

  const handlePickMirrorFolder = useCallback(async () => {
    setBusy(true);
    setMarkdownNotice(null);
    try {
      const ok = await connectMirrorLocalFolder();
      if (ok) {
        const label = useMarkdownMirrorStore.getState().localFolderLabel ?? 'selected folder';
        setMarkdownNotice(
          `Auto-syncing readable Markdown files to "${label}".`
        );
      }
    } catch (err) {
      setMarkdownNotice(
        err instanceof Error ? err.message : 'Could not connect Markdown folder.'
      );
    } finally {
      setBusy(false);
    }
  }, [connectMirrorLocalFolder]);

  const handleSyncMirrorNow = useCallback(async () => {
    setBusy(true);
    setMarkdownNotice(null);
    try {
      const res = await syncMirrorNow();
      const total = res.writtenLocal + res.writtenDrive;
      setMarkdownNotice(
        total > 0
          ? `Updated ${total} Markdown file${total === 1 ? '' : 's'}.`
          : 'Markdown mirror is already up to date.'
      );
    } catch (err) {
      setMarkdownNotice(
        err instanceof Error ? err.message : 'Markdown mirror sync failed.'
      );
    } finally {
      setBusy(false);
    }
  }, [syncMirrorNow]);

  const handleOpenExportModal = useCallback(() => {
    // Q10: default to user's configured backup passphrase if set
    setExportEncrypt(hasConfiguredPassphrase);
    setExportCustomPass('');
    setExportModalOpen(true);
  }, [hasConfiguredPassphrase]);

  const handleConfirmExport = useCallback(async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await exportManualBackup({
        includePersonalFiles,
        includeDiaryMedia,
        encrypt: exportEncrypt,
        customPassphrase:
          exportEncrypt && !hasConfiguredPassphrase ? exportCustomPass : undefined,
      });
      setExportModalOpen(false);
      setNotice(
        `Exported ${formatBytes(res.sizeBytes)} backup (${res.manifest.counts.journalSegments} segments).`
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setBusy(false);
    }
  }, [
    includePersonalFiles,
    includeDiaryMedia,
    exportEncrypt,
    hasConfiguredPassphrase,
    exportCustomPass,
  ]);

  const handlePickImportFile = useCallback(async () => {
    setBusy(true);
    setNotice(null);
    setRestoreError(null);
    try {
      const picked = await pickBackupFileForPreview();
      if (!picked) return;
      // Q11: checked by default on fresh install, unchecked if device already has entries
      setRestoreApplySettings(localSegmentCount === 0);
      setRestoreSecret('');
      setRestorePreview({
        source: 'file',
        fileUri: picked.fileUri,
        manifest: picked.manifest,
      });
    } catch (err) {
      setNotice(
        err instanceof Error ? err.message : 'Could not open backup file.'
      );
    } finally {
      setBusy(false);
    }
  }, [localSegmentCount]);

  const formatRestoreNotice = useCallback((summary: RestoreSummary): string => {
    const parts = [
      `Restored ${summary.journalAdded} new and ${summary.journalUpdated} updated journal segments`,
    ];
    if (summary.journalConflictsPreserved > 0) {
      parts.push(
        `${summary.journalConflictsPreserved} conflicting edit(s) preserved alongside`
      );
    }
    if (summary.personalBooksRestoredFiles > 0) {
      parts.push(`${summary.personalBooksRestoredFiles} book(s) restored`);
    }
    if ((summary.personalBooksStubbed ?? 0) > 0) {
      parts.push(
        `${summary.personalBooksStubbed} Drive-synced book(s) ready to reconnect from your folder (all highlights & notes preserved)`
      );
    }
    return parts.join(' · ');
  }, []);

  const handleConfirmRestore = useCallback(async () => {
    if (!restorePreview) return;
    setBusy(true);
    setRestoreError(null);
    try {
      const summary =
        restorePreview.source === 'drive'
          ? await restoreFromDrive({
              secret: restoreSecret.trim() || undefined,
              applySettings: restoreApplySettings,
            })
          : await restoreFromBackupFile({
              fileUri: restorePreview.fileUri!,
              secret: restoreSecret.trim() || undefined,
              applySettings: restoreApplySettings,
            });
      setRestorePreview(null);
      setNotice(formatRestoreNotice(summary));
    } catch (err) {
      setRestoreError(
        err instanceof Error ? err.message : 'Restore failed.'
      );
    } finally {
      setBusy(false);
    }
  }, [
    restorePreview,
    restoreFromDrive,
    restoreSecret,
    restoreApplySettings,
    formatRestoreNotice,
  ]);

  const handleUndoRestore = useCallback(async () => {
    setBusy(true);
    setNotice(null);
    try {
      const ok = await undoRestore();
      setNotice(
        ok
          ? 'Reverted to your pre-restore safety snapshot.'
          : 'No pre-restore snapshot available.'
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not undo restore.');
    } finally {
      setBusy(false);
    }
  }, [undoRestore]);

  const handleSavePassphrase = useCallback(async () => {
    setEncryptError(null);
    if (passInput.trim().length < 6) {
      setEncryptError('Passphrase must be at least 6 characters.');
      return;
    }
    if (passInput.trim() !== passConfirm.trim()) {
      setEncryptError('Passphrases do not match.');
      return;
    }
    setBusy(true);
    try {
      const { recoveryKey } = await enableEncryption(passInput.trim());
      setGeneratedRecoveryKey(recoveryKey);
      setAckChecked(false);
    } catch (err) {
      setEncryptError(
        err instanceof Error ? err.message : 'Could not set up encryption.'
      );
    } finally {
      setBusy(false);
    }
  }, [passInput, passConfirm, enableEncryption]);

  const isWorking =
    busy || status === 'backing_up' || status === 'restoring' || mirrorStatus === 'syncing';
  const anyMirrorActive = Boolean(mirrorLocalUri || driveMirrorEnabled);

  const localBooksHint =
    sizes.driveSyncedBooksCount > 0
      ? `${sizes.personalFilesCount} local book(s) (${formatBytes(sizes.personalFilesBytes)}). ${sizes.driveSyncedBooksCount} Drive-synced book(s) stay in your Drive and reconnect with highlights automatically.`
      : `${sizes.personalFilesCount} local book(s) · ${formatBytes(sizes.personalFilesBytes)}. Books synced from Google Drive are never duplicated; OCR text is always preserved.`;

  return (
    <>
      {connectedEmail ? (
        <View style={styles.backupStatusPill}>
          <View style={styles.backupStatusLeft}>
            <Feather
              name={status === 'backing_up' ? 'refresh-cw' : 'check-circle'}
              size={15}
              color={colors.accent}
            />
            <Text
              style={styles.backupStatusText}
              numberOfLines={1}
              maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
            >
              {status === 'backing_up'
                ? 'Backing up…'
                : lastBackupAt
                  ? `Backed up ${formatRelativeTime(lastBackupAt)}`
                  : 'Not backed up yet'}
            </Text>
          </View>
          <Pressable
            onPress={() => {
              hapticLight();
              void handleBackupNow();
            }}
            disabled={isWorking}
            hitSlop={6}
            style={({ pressed }) => [
              styles.backupStatusBtn,
              isWorking && styles.disabledBtn,
              pressed && { opacity: 0.65 },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Backup now"
          >
            <Text
              style={styles.backupStatusBtnText}
              maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
            >
              Backup Now
            </Text>
          </Pressable>
        </View>
      ) : null}

      {/* ── 1. Automatic Cloud Backup (Google Drive) ─────────────────────── */}
      <Section
        title="Automatic Cloud Backup"
        description="Backs up your journals, highlights, notes, bookmarks, and local books directly to your own Google Drive. Resonance servers never see your data."
      >
        {connectedEmail ? (
          <>
            <InfoRow label="Google Drive" value={connectedEmail} />
            <RowDivider />
            <InfoRow
              label="Last backup"
              value={
                status === 'backing_up'
                  ? 'Backing up…'
                  : status === 'restoring'
                    ? 'Restoring…'
                    : formatRelativeTime(lastBackupAt)
              }
            />
            <RowDivider />
            <ToggleRow
              label="Automatic Drive backup"
              hint="Backs up quietly after you write, highlight, bookmark, or add media."
              value={autoBackupEnabled}
              onToggle={setAutoBackupEnabled}
            />
            <RowDivider />
            <ActionRow
              label="Back up to Google Drive now"
              onPress={() => { if (!isWorking) void handleBackupNow(); }}
            />
            <RowDivider />
            <ActionRow
              label="Restore from Google Drive"
              onPress={() => { if (!isWorking) void handleStartDriveRestore(); }}
            />
            <RowDivider />
            <ActionRow
              label="Disconnect Google Drive"
              destructive
              onPress={() => { if (!isWorking) void handleDisconnectDrive(); }}
            />
          </>
        ) : (
          <ActionRow
            label="Connect Google Drive"
            onPress={() => { if (!isWorking) void handleConnectDrive(); }}
          />
        )}

        {lastErrorMessage && (lastErrorKind === 'auth' || lastErrorKind === 'quota') ? (
          <QuietNote>{lastErrorMessage}</QuietNote>
        ) : null}
        {skippedBlobsForCellular ? (
          <QuietNote>
            Journal state backed up. Large local files are waiting for Wi-Fi.
          </QuietNote>
        ) : null}

        <RowDivider />

        <ToggleRow
          label="Back up local books"
          hint={localBooksHint}
          value={includePersonalFiles}
          onToggle={setIncludePersonalFiles}
        />
        <RowDivider />
        <ToggleRow
          label="Include voice, photo & video files"
          hint={`Optional · ${sizes.diaryMediaCount} item(s) · ${formatBytes(sizes.diaryMediaBytes)}. Transcripts & captions are always backed up.`}
          value={includeDiaryMedia}
          onToggle={setIncludeDiaryMedia}
        />
        <RowDivider />
        <ToggleRow
          label="Upload large files on Wi-Fi only"
          hint="Text, highlights, and notes still back up on any connection."
          value={wifiOnlyBlobs}
          onToggle={setWifiOnlyBlobs}
        />
        <RowDivider />

        {encryptionEnabled ? (
          <>
            <InfoRow label="Backup encryption" value="Passphrase E2EE" />
            <RowDivider />
            <ActionRow
              label="Disable passphrase encryption"
              destructive
              onPress={() => {
                if (isWorking) return;
                void disableEncryption().then(() =>
                  setNotice('Passphrase encryption disabled for future backups.')
                );
              }}
            />
          </>
        ) : (
          <ActionRow
            label="Encrypt backups with passphrase (Recommended)"
            onPress={() => {
              if (isWorking) return;
              setPassInput('');
              setPassConfirm('');
              setGeneratedRecoveryKey(null);
              setEncryptError(null);
              setEncryptModalOpen(true);
            }}
          />
        )}
      </Section>

      {/* ── 2. Everlasting Markdown (Zero Lock-In + Live Auto-Sync) ──────── */}
      <Section
        title="Everlasting Markdown"
        description="Your journals, transcripts, photo notes, highlights, margin notes, and bookmarks as plain-text Markdown files you can open anywhere forever (Obsidian, Logseq, Notion, or any text editor)."
      >
        <ActionRow
          label="Export Markdown Vault (.zip)"
          onPress={() => { if (!isWorking) void handleExportMarkdownVault(); }}
        />
        <RowDivider />
        <ToggleRow
          label="Include media in Markdown Vault"
          hint="Bundles voice recordings, photos, and videos with relative Markdown links."
          value={includeMediaInMdVault}
          onToggle={setIncludeMediaInMdVault}
        />
        <RowDivider />
        <ActionRow
          label="Share single Markdown file (.md)"
          onPress={() => { if (!isWorking) void handleShareSingleMarkdown(); }}
        />
        <RowDivider />

        {connectedEmail ? (
          <>
            <ToggleRow
              label="Auto-sync Markdown to Google Drive"
              hint="Maintains a readable Resonance/ folder in your Drive automatically (uses per-app file permission only)."
              value={driveMirrorEnabled}
              onToggle={(next) => { if (!isWorking) void handleToggleDriveMirror(next); }}
            />
            <RowDivider />
          </>
        ) : null}

        <InfoRow
          label="Auto-sync to device / Obsidian folder"
          value={
            mirrorLocalUri
              ? mirrorLocalPermLost
                ? 'Permission expired'
                : mirrorLocalLabel ?? 'Connected'
              : 'Off'
          }
        />
        <RowDivider />
        <ActionRow
          label={mirrorLocalUri ? 'Change Markdown sync folder' : 'Choose Markdown sync folder'}
          onPress={() => { if (!isWorking) void handlePickMirrorFolder(); }}
        />
        {mirrorLocalUri ? (
          <>
            <RowDivider />
            <ActionRow
              label="Stop syncing to device folder"
              destructive
              onPress={() => {
                if (isWorking) return;
                void disconnectMirrorLocalFolder().then(() =>
                  setMarkdownNotice('Stopped syncing to device folder. Your exported files remain untouched.')
                );
              }}
            />
          </>
        ) : null}

        {anyMirrorActive ? (
          <>
            <RowDivider />
            <InfoRow
              label="Last Markdown sync"
              value={
                mirrorStatus === 'syncing'
                  ? 'Syncing…'
                  : formatRelativeTime(mirrorLastSyncedAt)
              }
            />
            <RowDivider />
            <ActionRow
              label="Sync Markdown folder now"
              onPress={() => { if (!isWorking) void handleSyncMirrorNow(); }}
            />
          </>
        ) : null}

        {mirrorLastError ? <QuietNote>{mirrorLastError}</QuietNote> : null}
        {markdownNotice ? <QuietNote>{markdownNotice}</QuietNote> : null}
      </Section>

      {/* ── 3. Full Device Backup Archive (.resbackup) ───────────────────── */}
      <Section
        title="Full Backup Archive"
        description="Save or restore a complete Resonance archive (.resbackup). Unencrypted archives also include readable Markdown copies inside."
      >
        <ActionRow
          label="Export backup archive (.resbackup)"
          onPress={() => { if (!isWorking) handleOpenExportModal(); }}
        />
        <RowDivider />
        <ActionRow
          label="Restore from backup file…"
          onPress={() => { if (!isWorking) void handlePickImportFile(); }}
        />

        {snapshots.length > 0 ? (
          <>
            <RowDivider />
            <ActionRow
              label={`Undo last restore (${formatRelativeTime(snapshots[0].createdAt)})`}
              onPress={() => { if (!isWorking) void handleUndoRestore(); }}
            />
          </>
        ) : null}

        {isWorking ? (
          <View style={styles.workingRow}>
            <ActivityIndicator size="small" color={colors.accent} />
            <Text style={styles.workingText}>Working…</Text>
          </View>
        ) : null}
        {notice ? <QuietNote>{notice}</QuietNote> : null}
      </Section>

      {/* ── Passphrase & Recovery Key Modal (Q8, Q9) ── */}
      {encryptModalOpen ? (
        <Modal
          visible
          transparent
          statusBarTranslucent
          animationType={reducedMotion ? 'none' : 'fade'}
          onRequestClose={() => {
            if (!generatedRecoveryKey || ackChecked) setEncryptModalOpen(false);
          }}
        >
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            style={{ flex: 1, paddingBottom: Platform.OS === 'android' ? modalKbHeight : 0 }}
          >
            <Pressable
              style={[
                styles.backdrop,
                {
                  paddingTop: Math.max(insets.top + spacing.sm, spacing.lg),
                  paddingBottom: Math.max(insets.bottom + spacing.sm, spacing.lg),
                },
              ]}
              onPress={() => {
                if (!generatedRecoveryKey || ackChecked) setEncryptModalOpen(false);
              }}
            >
              <Pressable style={styles.card} onPress={() => {}}>
                <ScrollView
                  showsVerticalScrollIndicator={false}
                  keyboardShouldPersistTaps="handled"
                >
                  <Text style={styles.modalTitle}>
                    {generatedRecoveryKey
                      ? 'Save Your Recovery Key'
                      : 'Encrypt Backups with Passphrase'}
                  </Text>
                  {generatedRecoveryKey ? (
                    <>
                      <Text style={styles.modalBody}>
                        Resonance cannot reset your passphrase or Recovery Key. Save this
                        key somewhere safe — either your passphrase or this key can unlock
                        encrypted backups.
                      </Text>
                      <View style={styles.recoveryBox}>
                        <Text style={styles.recoveryKeyText} selectable>
                          {generatedRecoveryKey}
                        </Text>
                      </View>
                      <Pressable
                        onPress={() =>
                          void Share.share({
                            message: `Resonance Backup Recovery Key:\n${generatedRecoveryKey}`,
                          })
                        }
                        style={({ pressed }) => [styles.secondaryBtn, pressed && styles.pressed]}
                        accessibilityRole="button"
                      >
                        <Feather name="share-2" size={15} color={colors.accent} />
                        <Text style={styles.secondaryBtnText}>Share / Save Recovery Key</Text>
                      </Pressable>
                      <Pressable
                        onPress={() => setAckChecked((v) => !v)}
                        style={({ pressed }) => [styles.checkRow, pressed && styles.pressed]}
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: ackChecked }}
                      >
                        <Feather
                          name={ackChecked ? 'check-square' : 'square'}
                          size={18}
                          color={colors.accent}
                        />
                        <Text style={styles.checkLabel}>
                          I saved my Recovery Key and understand Resonance cannot reset it.
                        </Text>
                      </Pressable>
                      <Pressable
                        disabled={!ackChecked}
                        onPress={() => {
                          setEncryptModalOpen(false);
                          setGeneratedRecoveryKey(null);
                          setNotice('Passphrase encryption enabled.');
                        }}
                        style={({ pressed }) => [
                          styles.primaryBtn,
                          !ackChecked && styles.disabledBtn,
                          pressed && ackChecked && styles.pressed,
                        ]}
                        accessibilityRole="button"
                      >
                        <Text style={styles.primaryBtnText}>Done</Text>
                      </Pressable>
                    </>
                  ) : (
                    <>
                      <Text style={styles.modalBody}>
                        Your journal, highlights, and files are encrypted on-device before
                        leaving this phone. Neither Google nor Resonance can read them.
                      </Text>
                      <TextInput
                        value={passInput}
                        onChangeText={setPassInput}
                        placeholder="Enter passphrase (min 6 characters)"
                        placeholderTextColor={colors.placeholder}
                        secureTextEntry
                        returnKeyType="next"
                        submitBehavior="submit"
                        onSubmitEditing={() => passConfirmRef.current?.focus()}
                        style={styles.input}
                      />
                      <TextInput
                        ref={passConfirmRef}
                        value={passConfirm}
                        onChangeText={setPassConfirm}
                        placeholder="Confirm passphrase"
                        placeholderTextColor={colors.placeholder}
                        secureTextEntry
                        returnKeyType="done"
                        onSubmitEditing={handleSavePassphrase}
                        style={styles.input}
                      />
                      {encryptError ? (
                        <Text style={styles.errorText}>{encryptError}</Text>
                      ) : null}
                      <View style={styles.modalActions}>
                        <Pressable
                          onPress={() => setEncryptModalOpen(false)}
                          style={({ pressed }) => [styles.cancelBtn, pressed && styles.pressed]}
                          accessibilityRole="button"
                        >
                          <Text style={styles.cancelText}>Cancel</Text>
                        </Pressable>
                        <Pressable
                          onPress={handleSavePassphrase}
                          disabled={busy}
                          style={({ pressed }) => [
                            styles.primaryBtn,
                            busy && styles.disabledBtn,
                            pressed && !busy && styles.pressed,
                          ]}
                          accessibilityRole="button"
                        >
                          <Text style={styles.primaryBtnText}>Continue</Text>
                        </Pressable>
                      </View>
                    </>
                  )}
                </ScrollView>
              </Pressable>
            </Pressable>
          </KeyboardAvoidingView>
        </Modal>
      ) : null}

      {/* ── Manual Export Options Modal (Q10) ── */}
      {exportModalOpen ? (
        <Modal
          visible
          transparent
          statusBarTranslucent
          animationType={reducedMotion ? 'none' : 'fade'}
          onRequestClose={() => setExportModalOpen(false)}
        >
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            style={{ flex: 1, paddingBottom: Platform.OS === 'android' ? modalKbHeight : 0 }}
          >
            <Pressable
              style={[
                styles.backdrop,
                {
                  paddingTop: Math.max(insets.top + spacing.sm, spacing.lg),
                  paddingBottom: Math.max(insets.bottom + spacing.sm, spacing.lg),
                },
              ]}
              onPress={() => setExportModalOpen(false)}
            >
              <Pressable style={styles.card} onPress={() => {}}>
                <ScrollView
                  showsVerticalScrollIndicator={false}
                  keyboardShouldPersistTaps="handled"
                >
                  <Text style={styles.modalTitle}>Export Full Backup (.resbackup)</Text>
                  <Text style={styles.modalBody}>
                    Creates a single portable backup file you can save anywhere via the
                    share sheet.
                  </Text>
                  <Pressable
                    onPress={() => setExportEncrypt((v) => !v)}
                    style={({ pressed }) => [styles.checkRow, pressed && styles.pressed]}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: exportEncrypt }}
                  >
                    <Feather
                      name={exportEncrypt ? 'check-square' : 'square'}
                      size={18}
                      color={colors.accent}
                    />
                    <Text style={styles.checkLabel}>
                      {hasConfiguredPassphrase
                        ? 'Encrypt using my configured backup passphrase'
                        : 'Encrypt this backup file with a passphrase'}
                    </Text>
                  </Pressable>
                  {exportEncrypt && !hasConfiguredPassphrase ? (
                    <TextInput
                      value={exportCustomPass}
                      onChangeText={setExportCustomPass}
                      placeholder="Export passphrase (min 6 characters)"
                      placeholderTextColor={colors.placeholder}
                      secureTextEntry
                      style={styles.input}
                    />
                  ) : null}
                  <View style={styles.modalActions}>
                    <Pressable
                      onPress={() => setExportModalOpen(false)}
                      style={({ pressed }) => [styles.cancelBtn, pressed && styles.pressed]}
                      accessibilityRole="button"
                    >
                      <Text style={styles.cancelText}>Cancel</Text>
                    </Pressable>
                    <Pressable
                      onPress={handleConfirmExport}
                      disabled={busy}
                      style={({ pressed }) => [
                        styles.primaryBtn,
                        busy && styles.disabledBtn,
                        pressed && !busy && styles.pressed,
                      ]}
                      accessibilityRole="button"
                    >
                      <Text style={styles.primaryBtnText}>Export & Share</Text>
                    </Pressable>
                  </View>
                </ScrollView>
              </Pressable>
            </Pressable>
          </KeyboardAvoidingView>
        </Modal>
      ) : null}

      {/* ── Pre-Restore Preview Modal (Q11, Q12) ── */}
      {restorePreview !== null ? (
        <Modal
          visible
          transparent
          statusBarTranslucent
          animationType={reducedMotion ? 'none' : 'fade'}
          onRequestClose={() => setRestorePreview(null)}
        >
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            style={{ flex: 1, paddingBottom: Platform.OS === 'android' ? modalKbHeight : 0 }}
          >
            <Pressable
              style={[
                styles.backdrop,
                {
                  paddingTop: Math.max(insets.top + spacing.sm, spacing.lg),
                  paddingBottom: Math.max(insets.bottom + spacing.sm, spacing.lg),
                },
              ]}
              onPress={() => setRestorePreview(null)}
            >
              <Pressable style={styles.card} onPress={() => {}}>
                <ScrollView
                  showsVerticalScrollIndicator={false}
                  keyboardShouldPersistTaps="handled"
                >
                  <Text style={styles.modalTitle}>Restore Backup</Text>
                  <Text style={styles.modalBody}>
                    {restorePreview.manifest.counts.journalSegments} journal segments ·{' '}
                    {restorePreview.manifest.counts.highlights} highlights ·{' '}
                    {restorePreview.manifest.counts.personalBooks} personal book(s)
                    {restorePreview.manifest.counts.blobs > 0
                      ? ` · ${formatBytes(restorePreview.manifest.counts.totalBlobBytes)} files`
                      : ''}
                  </Text>
                  <Text style={styles.modalSubNote}>
                    Your current device state will be snapshotted first. Entries merge
                    by ID without overwriting existing writing.
                  </Text>
                  {restorePreview.manifest.encryption === 'passphrase-v1' ? (
                    <TextInput
                      value={restoreSecret}
                      onChangeText={setRestoreSecret}
                      placeholder="Passphrase or Recovery Key (RESB-…)"
                      placeholderTextColor={colors.placeholder}
                      secureTextEntry
                      style={styles.input}
                    />
                  ) : null}
                  <Pressable
                    onPress={() => setRestoreApplySettings((v) => !v)}
                    style={({ pressed }) => [styles.checkRow, pressed && styles.pressed]}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: restoreApplySettings }}
                  >
                    <Feather
                      name={restoreApplySettings ? 'check-square' : 'square'}
                      size={18}
                      color={colors.accent}
                    />
                    <Text style={styles.checkLabel}>
                      Also restore app preferences (font size, translation, theme)
                    </Text>
                  </Pressable>
                  {restoreError ? (
                    <Text style={styles.errorText}>{restoreError}</Text>
                  ) : null}
                  <View style={styles.modalActions}>
                    <Pressable
                      onPress={() => setRestorePreview(null)}
                      style={({ pressed }) => [styles.cancelBtn, pressed && styles.pressed]}
                      accessibilityRole="button"
                    >
                      <Text style={styles.cancelText}>Cancel</Text>
                    </Pressable>
                    <Pressable
                      onPress={handleConfirmRestore}
                      disabled={busy}
                      style={({ pressed }) => [
                        styles.primaryBtn,
                        busy && styles.disabledBtn,
                        pressed && !busy && styles.pressed,
                      ]}
                      accessibilityRole="button"
                    >
                      <Text style={styles.primaryBtnText}>Restore & Merge</Text>
                    </Pressable>
                  </View>
                </ScrollView>
              </Pressable>
            </Pressable>
          </KeyboardAvoidingView>
        </Modal>
      ) : null}
    </>
  );
}

const stylesCache = new WeakMap<ThemeColors, ReturnType<typeof createStyles>>();
function getStyles(colors: ThemeColors) {
  let cached = stylesCache.get(colors);
  if (!cached) {
    cached = createStyles(colors);
    stylesCache.set(colors, cached);
  }
  return cached;
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    pressed: {
      opacity: 0.65,
    },
    workingRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
    },
    workingText: {
      fontFamily: fontFamilies.sans,
      fontSize: 13,
      color: colors.textSecondary,
    },
    backdrop: {
      flex: 1,
      backgroundColor: colors.overlayBackdrop,
      justifyContent: 'center',
      padding: spacing.lg,
    },
    card: {
      backgroundColor: colors.background,
      borderRadius: radii.md,
      padding: spacing.lg,
      borderWidth: 1,
      borderColor: colors.border,
      maxHeight: '85%',
      overflow: 'hidden',
    },
    modalTitle: {
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 20,
      color: colors.textPrimary,
      marginBottom: spacing.xs,
    },
    modalBody: {
      fontFamily: fontFamilies.sans,
      fontSize: 14,
      lineHeight: 20,
      color: colors.textSecondary,
      marginBottom: spacing.md,
    },
    modalSubNote: {
      fontFamily: fontFamilies.sans,
      fontSize: 13,
      lineHeight: 18,
      color: colors.textTertiary,
      marginBottom: spacing.md,
    },
    input: {
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radii.sm,
      paddingHorizontal: spacing.sm,
      paddingVertical: 10,
      fontFamily: fontFamilies.sans,
      fontSize: 14,
      color: colors.textPrimary,
      marginBottom: spacing.sm,
      backgroundColor: colors.surface,
    },
    recoveryBox: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radii.sm,
      padding: spacing.md,
      marginBottom: spacing.sm,
    },
    recoveryKeyText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 14,
      letterSpacing: 1,
      color: colors.textPrimary,
      textAlign: 'center',
    },
    secondaryBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.xs,
      minHeight: 42,
      paddingVertical: spacing.sm,
      paddingHorizontal: spacing.md,
      borderRadius: radii.sm,
      borderWidth: 1,
      borderColor: colors.accent,
      marginBottom: spacing.md,
    },
    secondaryBtnText: {
      flexShrink: 1,
      textAlign: 'center',
      fontFamily: fontFamilies.sansMedium,
      fontSize: 14,
      color: colors.accent,
    },
    checkRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: spacing.sm,
      minHeight: 36,
      paddingVertical: 4,
      marginBottom: spacing.md,
    },
    checkLabel: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sans,
      fontSize: 13,
      lineHeight: 19,
      color: colors.textPrimary,
    },
    errorText: {
      fontFamily: fontFamilies.sans,
      fontSize: 13,
      color: colors.danger,
      marginBottom: spacing.sm,
    },
    modalActions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'flex-end',
      gap: spacing.sm,
      marginTop: spacing.xs,
    },
    cancelBtn: {
      minHeight: 40,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      justifyContent: 'center',
    },
    cancelText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 14,
      color: colors.textSecondary,
    },
    primaryBtn: {
      minHeight: 40,
      backgroundColor: colors.accent,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderRadius: radii.sm,
      alignItems: 'center',
      justifyContent: 'center',
    },
    disabledBtn: {
      opacity: 0.45,
    },
    primaryBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 14,
      color: colors.surface,
    },
    backupStatusPill: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingHorizontal: spacing.md,
      paddingVertical: 10,
      marginBottom: spacing.md,
      borderRadius: radii.md,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    backupStatusLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      flex: 1,
      minWidth: 0,
    },
    backupStatusText: {
      flexShrink: 1,
      fontFamily: fontFamilies.sans,
      fontSize: 13,
      color: colors.textSecondary,
    },
    backupStatusBtn: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 999,
      backgroundColor: colors.accentSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      flexShrink: 0,
    },
    backupStatusBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12.5,
      color: colors.accent,
    },
  });
}
