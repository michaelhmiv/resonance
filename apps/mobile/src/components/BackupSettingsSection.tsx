/**
 * Backup & Sync Settings Section (Q1–Q19).
 *
 * Quiet, reverent controls for:
 *  - Opt-in Google Drive `appDataFolder` automatic backup & restore
 *  - Optional end-to-end passphrase encryption + printable Recovery Key (Q8, Q9)
 *  - Manual single-file `.resbackup` export/import via OS share sheet (Q10, Q11)
 *  - Pre-restore safety snapshot rollback ("Undo last restore", Q12)
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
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
import {
  fontFamilies,
  radii,
  spacing,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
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
import { googleDriveProvider } from '../backup/providers/googleDriveProvider';
import { useJournalStore } from '../journal/journalStore';
import { useOpenRouterStore } from '../openrouter/openrouterStore';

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
  const styles = useMemo(() => createStyles(colors), [colors]);

  const {
    loaded,
    status,
    connectedEmail,
    autoBackupEnabled,
    includePersonalFiles,
    includeDiaryMedia,
    wifiOnlyBlobs,
    encryptionEnabled,
    hasConfiguredPassphrase,
    lastBackupAt,
    lastErrorKind,
    lastErrorMessage,
    skippedBlobsForCellular,
    snapshots,
    load,
    connectGoogleDrive,
    disconnectGoogleDrive,
    setAutoBackupEnabled,
    setIncludePersonalFiles,
    setIncludeDiaryMedia,
    setWifiOnlyBlobs,
    enableEncryption,
    disableEncryption,
    backupNow,
    restoreFromDrive,
    undoRestore,
  } = useBackupStore();

  const localSegmentCount = useJournalStore((s) => s.segments.length);
  const cloudEmbedActive = useOpenRouterStore(
    (s) => s.fundingSource !== 'none' && s.hasKey && s.features.embeddings
  );

  const [sizes, setSizes] = useState({
    personalFilesBytes: 0,
    personalFilesCount: 0,
    diaryMediaBytes: 0,
    diaryMediaCount: 0,
  });
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Passphrase setup modal state (Q8, Q9)
  const [encryptModalOpen, setEncryptModalOpen] = useState(false);
  const [passInput, setPassInput] = useState('');
  const [passConfirm, setPassConfirm] = useState('');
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
  const [restoreSecret, setRestoreSecret] = useState('');
  const [restoreApplySettings, setRestoreApplySettings] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  useEffect(() => {
    if (!loaded) void load();
    void estimateBackupAttachmentBytes().then(setSizes);
  }, [loaded, load]);

  const handleConnectDrive = useCallback(async () => {
    setBusy(true);
    setNotice(null);
    try {
      const email = await connectGoogleDrive();
      setNotice(
        `Connected ${email ?? 'Google Drive'}. Backups go directly to your own Drive app folder.`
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
      await disconnectGoogleDrive();
      setNotice('Disconnected Google Drive. Local data is untouched.');
    } finally {
      setBusy(false);
    }
  }, [disconnectGoogleDrive]);

  const handleBackupNow = useCallback(async () => {
    setBusy(true);
    setNotice(null);
    try {
      const manifest = await backupNow();
      if (manifest) {
        setNotice(
          `Backed up ${manifest.counts.journalSegments} segments, ${manifest.counts.highlights} highlights, and ${manifest.counts.personalBooks} personal book(s).`
        );
      } else {
        setNotice('Offline — your backup is queued and will run when connected.');
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Backup failed.');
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

  const formatRestoreNotice = useCallback(
    (summary: RestoreSummary): string => {
      const parts = [
        `Restored ${summary.journalAdded} new and ${summary.journalUpdated} updated journal segments`,
      ];
      if (summary.journalConflictsPreserved > 0) {
        parts.push(
          `${summary.journalConflictsPreserved} conflicting edit(s) preserved alongside`
        );
      }
      if (summary.personalBooksAdded > 0) {
        parts.push(`${summary.personalBooksAdded} personal book(s)`);
      }
      if (cloudEmbedActive) {
        parts.push(
          'Cloud re-embedding was not started automatically (open Resonance Cloud to estimate cost first).'
        );
      }
      return parts.join(' · ');
    },
    [cloudEmbedActive]
  );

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

  const isWorking = busy || status === 'backing_up' || status === 'restoring';

  return (
    <Section
      title="Backup & Sync"
      description="Back up directly to your own Google Drive or a local file. Resonance servers never see your writing."
    >
      {/* ── Google Drive (Opt-in) ── */}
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
            hint="Backs up quietly after journal edits settle."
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

      {/* Quiet inline notice for persistent auth/quota errors (Q18, Q19) */}
      {lastErrorMessage && (lastErrorKind === 'auth' || lastErrorKind === 'quota') ? (
        <QuietNote>{lastErrorMessage}</QuietNote>
      ) : null}
      {skippedBlobsForCellular ? (
        <QuietNote>
          Journal state backed up. Large library/media files are waiting for Wi-Fi.
        </QuietNote>
      ) : null}

      <RowDivider />

      {/* ── Backup Scope & Data Policy (Q2, Q3, Q17) ── */}
      <ToggleRow
        label="Include personal library files"
        hint={`${sizes.personalFilesCount} book(s) · ${formatBytes(sizes.personalFilesBytes)}. OCR text is preserved automatically.`}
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
        hint="Small journal updates still back up on cellular."
        value={wifiOnlyBlobs}
        onToggle={setWifiOnlyBlobs}
      />

      <RowDivider />

      {/* ── End-to-End Encryption (Q8, Q9) ── */}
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

      <RowDivider />

      {/* ── Manual Export / Import Floor (Q10, Q11, Q12) ── */}
      <ActionRow
        label="Export full backup (.resbackup)"
        onPress={() => { if (!isWorking) handleOpenExportModal(); }}
      />
      <RowDivider />
      <ActionRow
        label="Import backup file…"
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

      {/* ── Passphrase & Recovery Key Modal (Q8, Q9) ── */}
      <Modal
        visible={encryptModalOpen}
        transparent
        statusBarTranslucent
        animationType="fade"
        onRequestClose={() => {
          if (!generatedRecoveryKey || ackChecked) setEncryptModalOpen(false);
        }}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={{ flex: 1 }}
        >
          <Pressable
            style={styles.backdrop}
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
                      style={styles.input}
                    />
                    <TextInput
                      value={passConfirm}
                      onChangeText={setPassConfirm}
                      placeholder="Confirm passphrase"
                      placeholderTextColor={colors.placeholder}
                      secureTextEntry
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

      {/* ── Manual Export Options Modal (Q10) ── */}
      <Modal
        visible={exportModalOpen}
        transparent
        statusBarTranslucent
        animationType="fade"
        onRequestClose={() => setExportModalOpen(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={{ flex: 1 }}
        >
          <Pressable
            style={styles.backdrop}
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

      {/* ── Pre-Restore Preview Modal (Q11, Q12) ── */}
      <Modal
        visible={restorePreview !== null}
        transparent
        statusBarTranslucent
        animationType="fade"
        onRequestClose={() => setRestorePreview(null)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={{ flex: 1 }}
        >
          <Pressable
            style={styles.backdrop}
            onPress={() => setRestorePreview(null)}
          >
            <Pressable style={styles.card} onPress={() => {}}>
              <ScrollView
                showsVerticalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
              >
                <Text style={styles.modalTitle}>Restore Backup</Text>
                {restorePreview ? (
                  <>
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
                  </>
                ) : null}
              </ScrollView>
            </Pressable>
          </Pressable>
        </KeyboardAvoidingView>
      </Modal>
    </Section>
  );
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
      borderRadius: radii.sm,
      borderWidth: 1,
      borderColor: colors.accent,
      marginBottom: spacing.md,
    },
    secondaryBtnText: {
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
  });
}
