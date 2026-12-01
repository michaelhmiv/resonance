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
# taps proved unreliable against this app's modal sheet, and Android
# BACK exits the app instead of dismissing the sheet.
tap_xy() { adb shell input tap "$1" "$2"; echo "tapped $1,$2"; }

pip install --quiet pillow 2>/dev/null || pip3 install --quiet pillow || true

# The emulator's launcher throws an "isn't responding" dialog under
# load; while it is focused, every uiautomator/dumpsys check reads the
# dialog instead of the app and lies (runs 3 and 5). Clear it before
# trusting any state check.
anr_clear() {
  for i in $(seq 1 6); do
    if dump_ui | grep -q "isn't responding"; then
      echo "ANR dialog up; tapping Wait"
      tap_xy 400 1362
      sleep 3
    else
      return 0
    fi
  done
}

probe() {
  adb shell screencap -p /sdcard/probe.png
  adb pull /sdcard/probe.png /tmp/probe.png >/dev/null 2>&1
}

# Sheet detection by image: the modal dims the app header band
# (y 180-260) to mid gray; undimmed it is bright cream. Dump-based
# absence checks proved unreliable, pixel brightness did not.
sheet_up_img() {
  probe
  python3 - <<'PY'
from PIL import Image
im = Image.open('/tmp/probe.png').convert('L')
band = im.crop((0, 180, 1080, 260))
px = list(band.getdata())
mean = sum(px) / len(px)
print(f"header band mean brightness {mean:.0f}")
raise SystemExit(0 if mean < 190 else 1)
PY
}

sheet_up_dump() { dump_ui | grep -q 'Download the offline engine once'; }

# First launch opens an "Offline Resonance Engine" sheet over the
# Journal. Wait for it, then dismiss it with a coordinate tap on
# "Not now — keep reading & writing" (fallback: the sheet's X).
for i in $(seq 1 20); do
  anr_clear
  if sheet_up_dump; then echo "engine sheet present after ~$((i * 10))s"; break; fi
  sleep 10
done

tap_xy 540 1872
sleep 3
anr_clear
if sheet_up_img; then
  echo "Not now tap missed; trying the sheet X"
  tap_xy 965 400
  sleep 3
  anr_clear
fi
if sheet_up_img; then
  echo "ERROR: engine sheet still up after both dismiss taps" >&2
  exit 1
fi
echo "sheet dismissed"
sleep 3

# The Journal opens with its editor focused and the keyboard up, which
# covers the tab bar — the run-4 "tab" taps landed on Gboard. Hide the
# keyboard with its own chevron (bottom-left), falling back to BACK,
# and verify via input_method state.
keyboard_shown() {
  adb shell dumpsys input_method 2>/dev/null | grep -q 'mInputShown=true'
}
anr_clear
if keyboard_shown; then
  tap_xy 113 2338
  sleep 2
  anr_clear
fi
if keyboard_shown; then
  echo "chevron missed; trying BACK"
  adb shell input keyevent 4
  sleep 2
  anr_clear
fi
if keyboard_shown; then
  echo "ERROR: keyboard still up; tab bar unreachable" >&2
  exit 1
fi
echo "keyboard hidden"
sleep 2

shot() {
  adb shell screencap -p /sdcard/shot.png
  adb pull /sdcard/shot.png "$OUT/$1" >/dev/null 2>&1
  echo "captured $1"
}

# Bottom tab bar on this profile sits at y~2300; tabs are thirds.
anr_clear; shot 01-journal.png
tap_xy 540 2300; sleep 4; anr_clear; shot 02-word.png
tap_xy 900 2300; sleep 4; anr_clear; shot 03-patterns.png
ls -la "$OUT"

# Fail loudly rather than upload lookalike frames again: compare the
# TOP halves (run 4's frames differed only by cursor blink down in the
# editor, which fooled a whole-frame hash check).
pip install --quiet pillow 2>/dev/null || pip3 install --quiet pillow
python3 - "$OUT" <<'PY'
import sys
from PIL import Image
import hashlib, itertools, os
out = sys.argv[1]
hashes = {}
for name in ("01-journal.png", "02-word.png", "03-patterns.png"):
    im = Image.open(os.path.join(out, name))
    top = im.crop((0, 0, im.width, int(im.height * 0.55)))
    hashes[name] = hashlib.md5(top.tobytes()).hexdigest()
for a, b in itertools.combinations(hashes, 2):
    if hashes[a] == hashes[b]:
        print(f"ERROR: {a} and {b} have identical top halves")
        sys.exit(1)
print("captures verified: three distinct screens")
PY
