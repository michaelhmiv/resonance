/**
 * Backup & Sync Settings Section (Q1–Q19).
 *
 * Quiet, reverent controls for:
 *  - Opt-in Google Drive `appDataFolder` automatic backup & restore
 *  - Optional end-to-end passphrase encryption + printable Recovery Key (Q8, Q9)
 *  - Manual single-file `.resbackup` export/import via OS share sheet (Q10, Q11)
 *  - Pre-restore safety snapshot rollback ("Undo last restore", Q12)
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { colors, fontFamilies, radii, spacing } from '@resonance/theme';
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
            onPress={handleBackupNow}
            disabled={isWorking}
          />
          <RowDivider />
          <ActionRow
            label="Restore from Google Drive"
            onPress={handleStartDriveRestore}
            disabled={isWorking}
          />
          <RowDivider />
          <ActionRow
            label="Disconnect Google Drive"
            destructive
            onPress={handleDisconnectDrive}
            disabled={isWorking}
          />
        </>
      ) : (
        <ActionRow
          label="Connect Google Drive"
          onPress={handleConnectDrive}
          disabled={isWorking}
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
              void disableEncryption().then(() =>
                setNotice('Passphrase encryption disabled for future backups.')
              );
            }}
            disabled={isWorking}
          />
        </>
      ) : (
        <ActionRow
          label="Encrypt backups with passphrase (Recommended)"
          onPress={() => {
            setPassInput('');
            setPassConfirm('');
            setGeneratedRecoveryKey(null);
            setEncryptError(null);
            setEncryptModalOpen(true);
          }}
          disabled={isWorking}
        />
      )}

      <RowDivider />

      {/* ── Manual Export / Import Floor (Q10, Q11, Q12) ── */}
      <ActionRow
        label="Export full backup (.resbackup)"
        onPress={handleOpenExportModal}
        disabled={isWorking}
      />
      <RowDivider />
      <ActionRow
        label="Import backup file…"
        onPress={handlePickImportFile}
        disabled={isWorking}
      />

      {snapshots.length > 0 ? (
        <>
          <RowDivider />
          <ActionRow
            label={`Undo last restore (${formatRelativeTime(snapshots[0].createdAt)})`}
            onPress={handleUndoRestore}
            disabled={isWorking}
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
        animationType="fade"
        onRequestClose={() => {
          if (!generatedRecoveryKey || ackChecked) setEncryptModalOpen(false);
        }}
      >
        <View style={styles.backdrop}>
          <View style={styles.card}>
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
                  style={styles.secondaryBtn}
                >
                  <Feather name="share-2" size={15} color={colors.accent} />
                  <Text style={styles.secondaryBtnText}>Share / Save Recovery Key</Text>
                </Pressable>
                <Pressable
                  onPress={() => setAckChecked((v) => !v)}
                  style={styles.checkRow}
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
                  style={[styles.primaryBtn, !ackChecked && styles.disabledBtn]}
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
                  placeholderTextColor={colors.textTertiary}
                  secureTextEntry
                  style={styles.input}
                />
                <TextInput
                  value={passConfirm}
                  onChangeText={setPassConfirm}
                  placeholder="Confirm passphrase"
                  placeholderTextColor={colors.textTertiary}
                  secureTextEntry
                  style={styles.input}
                />
                {encryptError ? (
                  <Text style={styles.errorText}>{encryptError}</Text>
                ) : null}
                <View style={styles.modalActions}>
                  <Pressable
                    onPress={() => setEncryptModalOpen(false)}
                    style={styles.cancelBtn}
                  >
                    <Text style={styles.cancelText}>Cancel</Text>
                  </Pressable>
                  <Pressable
                    onPress={handleSavePassphrase}
                    disabled={busy}
                    style={styles.primaryBtn}
                  >
                    <Text style={styles.primaryBtnText}>Continue</Text>
                  </Pressable>
                </View>
              </>
            )}
          </View>
        </View>
      </Modal>

      {/* ── Manual Export Options Modal (Q10) ── */}
      <Modal
        visible={exportModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setExportModalOpen(false)}
      >
        <View style={styles.backdrop}>
          <View style={styles.card}>
            <Text style={styles.modalTitle}>Export Full Backup (.resbackup)</Text>
            <Text style={styles.modalBody}>
              Creates a single portable backup file you can save anywhere via the
              share sheet.
            </Text>
            <Pressable
              onPress={() => setExportEncrypt((v) => !v)}
              style={styles.checkRow}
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
                placeholderTextColor={colors.textTertiary}
                secureTextEntry
                style={styles.input}
              />
            ) : null}
            <View style={styles.modalActions}>
              <Pressable
                onPress={() => setExportModalOpen(false)}
                style={styles.cancelBtn}
              >
                <Text style={styles.cancelText}>Cancel</Text>
              </Pressable>
              <Pressable
                onPress={handleConfirmExport}
                disabled={busy}
                style={styles.primaryBtn}
              >
                <Text style={styles.primaryBtnText}>Export & Share</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* ── Pre-Restore Preview Modal (Q11, Q12) ── */}
      <Modal
        visible={restorePreview !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setRestorePreview(null)}
      >
        <View style={styles.backdrop}>
          <View style={styles.card}>
            <ScrollView>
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
                      placeholderTextColor={colors.textTertiary}
                      secureTextEntry
                      style={styles.input}
                    />
                  ) : null}
                  <Pressable
                    onPress={() => setRestoreApplySettings((v) => !v)}
                    style={styles.checkRow}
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
                      style={styles.cancelBtn}
                    >
                      <Text style={styles.cancelText}>Cancel</Text>
                    </Pressable>
                    <Pressable
                      onPress={handleConfirmRestore}
                      disabled={busy}
                      style={styles.primaryBtn}
                    >
                      <Text style={styles.primaryBtnText}>Restore & Merge</Text>
                    </Pressable>
                  </View>
                </>
              ) : null}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </Section>
  );
}

const styles = StyleSheet.create({
  workingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  workingText: {
    fontFamily: fontFamilies.sansRegular,
    fontSize: 13,
    color: colors.textSecondary,
  },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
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
    fontFamily: fontFamilies.sansRegular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.textSecondary,
    marginBottom: spacing.md,
  },
  modalSubNote: {
    fontFamily: fontFamilies.sansRegular,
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
    paddingVertical: spacing.sm,
    fontFamily: fontFamilies.sansRegular,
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
    marginBottom: spacing.md,
  },
  checkLabel: {
    flex: 1,
    fontFamily: fontFamilies.sansRegular,
    fontSize: 13,
    lineHeight: 19,
    color: colors.textPrimary,
  },
  errorText: {
    fontFamily: fontFamilies.sansRegular,
    fontSize: 13,
    color: '#a85c5c',
    marginBottom: spacing.sm,
  },
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  cancelBtn: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  cancelText: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 14,
    color: colors.textSecondary,
  },
  primaryBtn: {
    backgroundColor: colors.accent,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.sm,
    alignItems: 'center',
  },
  disabledBtn: {
    opacity: 0.45,
  },
  primaryBtnText: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 14,
    color: '#ffffff',
  },
});
