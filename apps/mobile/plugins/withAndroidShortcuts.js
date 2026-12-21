/**
 * Expo config plugin: Android home screen app shortcuts (long-press app icon).
 *
 * Zero external npm dependencies — adds localized string resources, writes
 * `res/xml/shortcuts.xml` for Write Today, Record Voice Note, Search Journal,
 * and Continue Reading, and links `@xml/shortcuts` from `.MainActivity`.
 */

const fs = require('fs');
const path = require('path');
const {
  withAndroidManifest,
  withDangerousMod,
  withStringsXml,
} = require('@expo/config-plugins');

const SHORTCUTS = [
  {
    id: 'write_today',
    shortLabelName: 'shortcut_write_today_short',
    shortLabel: 'Write Today',
    longLabelName: 'shortcut_write_today_long',
    longLabel: 'Write in Today',
    uri: 'resonance://today',
  },
  {
    id: 'record_voice',
    shortLabelName: 'shortcut_record_voice_short',
    shortLabel: 'Voice Note',
    longLabelName: 'shortcut_record_voice_long',
    longLabel: 'Record Voice Note',
    uri: 'resonance://record',
  },
  {
    id: 'search_journal',
    shortLabelName: 'shortcut_search_short',
    shortLabel: 'Search',
    longLabelName: 'shortcut_search_long',
    longLabel: 'Search Journal',
    uri: 'resonance://search',
  },
  {
    id: 'continue_reading',
    shortLabelName: 'shortcut_continue_short',
    shortLabel: 'Continue Reading',
    longLabelName: 'shortcut_continue_long',
    longLabel: 'Continue Reading',
    uri: 'resonance://continue-reading',
  },
];

function buildShortcutsXml(packageName) {
  const entries = SHORTCUTS.map(
    (s) => `  <shortcut
    android:shortcutId="${s.id}"
    android:enabled="true"
    android:icon="@mipmap/ic_launcher"
    android:shortcutShortLabel="@string/${s.shortLabelName}"
    android:shortcutLongLabel="@string/${s.longLabelName}">
    <intent
      android:action="android.intent.action.VIEW"
      android:data="${s.uri}"
      android:targetPackage="${packageName}"
      android:targetClass="${packageName}.MainActivity" />
  </shortcut>`
  ).join('\n');

  return `<?xml version="1.0" encoding="utf-8"?>
<shortcuts xmlns:android="http://schemas.android.com/apk/res/android">
${entries}
</shortcuts>
`;
}

module.exports = function withAndroidShortcuts(config) {
  // 1. Add shortcut label strings to res/values/strings.xml
  config = withStringsXml(config, (modConfig) => {
    const resources = modConfig.modResults.resources || {};
    const existing = Array.isArray(resources.string) ? resources.string : [];
    const byName = new Map(existing.map((item) => [item?.$?.name, item]));
    for (const s of SHORTCUTS) {
      byName.set(s.shortLabelName, {
        $: { name: s.shortLabelName },
        _: s.shortLabel,
      });
      byName.set(s.longLabelName, {
        $: { name: s.longLabelName },
        _: s.longLabel,
      });
    }
    resources.string = Array.from(byName.values());
    modConfig.modResults.resources = resources;
    return modConfig;
  });

  // 2. Link res/xml/shortcuts.xml from MainActivity
  config = withAndroidManifest(config, (modConfig) => {
    const app = modConfig.modResults.manifest.application?.[0];
    const activities = Array.isArray(app?.activity) ? app.activity : [];
    const mainActivity =
      activities.find((a) => a?.$?.['android:name'] === '.MainActivity') ||
      activities[0];
    if (mainActivity) {
      const metaList = Array.isArray(mainActivity['meta-data'])
        ? mainActivity['meta-data']
        : [];
      const hasMeta = metaList.some(
        (m) => m?.$?.['android:name'] === 'android.app.shortcuts'
      );
      if (!hasMeta) {
        metaList.push({
          $: {
            'android:name': 'android.app.shortcuts',
            'android:resource': '@xml/shortcuts',
          },
        });
      }
      mainActivity['meta-data'] = metaList;
    }
    return modConfig;
  });

  // 3. Write res/xml/shortcuts.xml
  config = withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const packageName =
        modConfig.android?.package || 'app.resonance.journal';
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
        path.join(xmlDir, 'shortcuts.xml'),
        buildShortcutsXml(packageName),
        'utf8'
      );
      return modConfig;
    },
  ]);

  return config;
};

module.exports._internals = {
  SHORTCUTS,
  buildShortcutsXml,
};
