#!/usr/bin/env bash
# Store-listing screenshots from the real app, driven over adb inside
# the android-emulator-runner step of store-captures.yml.
# Captures the three tabs (Journal, Word, Patterns) at device resolution.
set -uo pipefail
PKG=app.resonance.journal
OUT="${1:-captures}"
mkdir -p "$OUT"

adb wait-for-device
adb install -r apps/mobile/android/resonance-preview.apk
adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 || true

dump_ui() {
  adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1
  adb pull /sdcard/ui.xml /tmp/ui.xml >/dev/null 2>&1
  cat /tmp/ui.xml 2>/dev/null || true
}

# Coordinate taps on the fixed pixel_6 profile (1080x2400). Text-based
# taps proved unreliable against this app's modal sheet (three failed
# runs), and Android BACK exits the app instead of dismissing the
# sheet — so drive the known geometry and verify by dump + hashes.
tap_xy() { adb shell input tap "$1" "$2"; echo "tapped $1,$2"; }

sheet_up() { dump_ui | grep -q 'Download the offline engine once'; }

# First launch opens an "Offline Resonance Engine" sheet over the
# Journal. Wait for it, then dismiss it with a coordinate tap on
# "Not now — keep reading & writing" (fallback: the sheet's X).
for i in $(seq 1 20); do
  if sheet_up; then echo "engine sheet present after ~$((i * 10))s"; break; fi
  sleep 10
done

tap_xy 540 1872
sleep 3
if sheet_up; then
  echo "Not now tap missed; trying the sheet X"
  tap_xy 965 400
  sleep 3
fi
if sheet_up; then
  echo "ERROR: engine sheet still up after both dismiss taps" >&2
  exit 1
fi
echo "sheet dismissed"
sleep 3

shot() {
  adb shell screencap -p /sdcard/shot.png
  adb pull /sdcard/shot.png "$OUT/$1" >/dev/null 2>&1
  echo "captured $1"
}

# Bottom tab bar on this profile sits at y~2300; tabs are thirds.
shot 01-journal.png
tap_xy 540 2300; sleep 4; shot 02-word.png
tap_xy 900 2300; sleep 4; shot 03-patterns.png
ls -la "$OUT"

# Fail loudly rather than upload three identical frames again.
H=$(md5sum "$OUT"/*.png | awk '{print $1}' | sort -u | wc -l)
echo "distinct captures: $H of 3"
[ "$H" = "3" ] || { echo "ERROR: captures are not all distinct" >&2; exit 1; }
