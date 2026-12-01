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

# First launch opens an "Offline Resonance Engine" sheet over the
# Journal. Wait for it, dismiss it via "Not now", and only then start
# capturing — the sheet's own text mentions the tabs, so tab text alone
# is not a readiness signal.
for i in $(seq 1 20); do
  UI=$(dump_ui)
  if echo "$UI" | grep -q 'Download the offline engine once'; then
    echo "engine sheet present after ~$((i * 10))s"; break
  fi
  sleep 10
done

tap_text "Not now — keep reading & writing"
sleep 3
READY=0
for i in $(seq 1 20); do
  UI=$(dump_ui)
  if ! echo "$UI" | grep -q 'Download the offline engine once'; then
    echo "sheet dismissed"; READY=1; break
  fi
  sleep 5
done
[ "$READY" = "1" ] || echo "WARNING: engine sheet still up; captures will show it"
sleep 3

shot() {
  adb shell screencap -p /sdcard/shot.png
  adb pull /sdcard/shot.png "$OUT/$1" >/dev/null 2>&1
  echo "captured $1"
}

shot 01-journal.png
tap_text "Word";     sleep 4; shot 02-word.png
tap_text "Patterns"; sleep 4; shot 03-patterns.png
ls -la "$OUT"
