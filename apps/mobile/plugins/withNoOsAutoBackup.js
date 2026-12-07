/**
 * Expo config plugin: Disable Android implicit OS Auto Backup (Q20) and emit
 * explicit `data_extraction_rules.xml` + `backup_rules.xml` excluding SQLite,
 * personal library files, diary media, and local backup snapshots.
 */

const fs = require('fs');
const path = require('path');
const { withAndroidManifest, withDangerousMod } = require('@expo/config-plugins');

const DATA_EXTRACTION_RULES_XML = `<?xml version="1.0" encoding="utf-8"?>
<!--
  Resonance disables Android OS Auto Backup so user writing never leaves the
  device implicitly. Cloud backup is strictly opt-in via Resonance Backup & Sync.
-->
<data-extraction-rules>
  <cloud-backup>
    <exclude domain="database" path="resonance.db" />
    <exclude domain="database" path="resonance.db-wal" />
    <exclude domain="database" path="resonance.db-shm" />
    <exclude domain="file" path="SQLite/resonance.db" />
    <exclude domain="file" path="SQLite/resonance.db-wal" />
    <exclude domain="file" path="SQLite/resonance.db-shm" />
    <exclude domain="file" path="personal_library/" />
    <exclude domain="file" path="diary_media/" />
    <exclude domain="file" path="backups/" />
  </cloud-backup>
  <device-transfer>
    <exclude domain="database" path="resonance.db" />
    <exclude domain="database" path="resonance.db-wal" />
    <exclude domain="database" path="resonance.db-shm" />
    <exclude domain="file" path="SQLite/resonance.db" />
    <exclude domain="file" path="SQLite/resonance.db-wal" />
    <exclude domain="file" path="SQLite/resonance.db-shm" />
    <exclude domain="file" path="personal_library/" />
    <exclude domain="file" path="diary_media/" />
    <exclude domain="file" path="backups/" />
  </device-transfer>
</data-extraction-rules>
`;

const BACKUP_RULES_XML = `<?xml version="1.0" encoding="utf-8"?>
<!-- Legacy Android <= 11 Auto Backup exclusions (paired with allowBackup="false"). -->
<full-backup-content>
  <exclude domain="database" path="resonance.db" />
  <exclude domain="database" path="resonance.db-wal" />
  <exclude domain="database" path="resonance.db-shm" />
  <exclude domain="file" path="SQLite/resonance.db" />
  <exclude domain="file" path="SQLite/resonance.db-wal" />
  <exclude domain="file" path="SQLite/resonance.db-shm" />
  <exclude domain="file" path="personal_library/" />
  <exclude domain="file" path="diary_media/" />
  <exclude domain="file" path="backups/" />
</full-backup-content>
`;

module.exports = function withNoOsAutoBackup(config) {
  config = withAndroidManifest(config, (modConfig) => {
    const app = modConfig.modResults.manifest.application?.[0];
    if (app && app.$) {
      app.$['android:allowBackup'] = 'false';
      app.$['android:dataExtractionRules'] = '@xml/data_extraction_rules';
      app.$['android:fullBackupContent'] = '@xml/backup_rules';
    }
    return modConfig;
  });

  config = withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const xmlDir = path.join(
        modConfig.modRequest.platformProjectRoot,
        'app',
        'src',
        'main',
        'res',
        'xml'
      );
      fs.mkdirSync(xmlDir, { recursive: true });
      fs.writeFileSync(
        path.join(xmlDir, 'data_extraction_rules.xml'),
        DATA_EXTRACTION_RULES_XML,
        'utf8'
      );
      fs.writeFileSync(
        path.join(xmlDir, 'backup_rules.xml'),
        BACKUP_RULES_XML,
        'utf8'
      );
      return modConfig;
    },
  ]);

  return config;
};
