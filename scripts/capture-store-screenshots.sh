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

# Wait until the tab bar is up and the one-time engine download pill is
# gone (first launch downloads the on-device text model).
READY=0
for i in $(seq 1 40); do
  UI=$(dump_ui)
  if echo "$UI" | grep -q 'text="Word"' && ! echo "$UI" | grep -qi 'Downloading'; then
    echo "UI ready after ~$((i * 15))s"; READY=1; break
  fi
  sleep 15
done
[ "$READY" = "1" ] || echo "WARNING: UI never reported ready; capturing whatever is on screen"
sleep 5

tap_text() {
  dump_ui >/dev/null
  python3 - "$1" <<'PY' || echo "tap failed for $1"
import re, sys, subprocess
target = sys.argv[1]
xml = open('/tmp/ui.xml').read()
for m in re.finditer(r'text="([^"]*)"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', xml):
    if m.group(1) == target:
        x = (int(m.group(2)) + int(m.group(4))) // 2
        y = (int(m.group(3)) + int(m.group(5))) // 2
        subprocess.run(['adb', 'shell', 'input', 'tap', str(x), str(y)], check=True)
        print(f"tapped {target} at {x},{y}")
        break
else:
    sys.exit(1)
PY
}

shot() {
  adb shell screencap -p /sdcard/shot.png
  adb pull /sdcard/shot.png "$OUT/$1" >/dev/null 2>&1
  echo "captured $1"
}

shot 01-journal.png
tap_text "Word";     sleep 4; shot 02-word.png
tap_text "Patterns"; sleep 4; shot 03-patterns.png
ls -la "$OUT"
