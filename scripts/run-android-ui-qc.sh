#!/usr/bin/env bash
# Runs inside reactivecircus/android-emulator-runner@v2 on the booted AOSP x86_64
# emulator: installs the release APK, seeds a 12-day multi-day SQLite journal,
# executes all Maestro E2E flows under .maestro/, and always captures adb logcat
# before the emulator shuts down.
set -euo pipefail

OUT_DIR="${1:-qc-artifacts}"
export PATH="$HOME/.maestro/bin:$PATH"
export MAESTRO_CLI_NO_ANALYTICS=1

mkdir -p "$OUT_DIR"

capture_logs() {
  echo "[qc] Capturing adb logcat into ${OUT_DIR}/logcat.txt..."
  adb logcat -d > "${OUT_DIR}/logcat.txt" 2>/dev/null || true
}
trap capture_logs EXIT

adb wait-for-device

# Ensure the Android soft keyboard appears on TextInput focus even though
# headless AVDs attach a virtual hardware keyboard by default.
adb shell settings put secure show_ime_with_hard_keyboard 1 || true

APK="$(ls apps/mobile/android/app/build/outputs/apk/release/*.apk | head -1)"
if [ -z "$APK" ] || [ ! -f "$APK" ]; then
  echo "::error::No release APK found under apps/mobile/android/app/build/outputs/apk/release/" >&2
  exit 1
fi
echo "[qc] Installing APK: ${APK}"
adb install -r "$APK"

# Seed multi-day SQLite fixture so scroll/caret tests run on a populated stream
bash scripts/seed-emulator-journal.sh

echo "[qc] Maestro version: $(maestro --version)"
set +e
maestro test .maestro/ \
  --format junit \
  --output "${OUT_DIR}/maestro-report.xml" \
  --debug-output "${OUT_DIR}/maestro-debug"
MAESTRO_STATUS=$?
set -e

if [ -f "${OUT_DIR}/maestro-report.xml" ]; then
  echo "[qc] Maestro JUnit summary:"
  cat "${OUT_DIR}/maestro-report.xml"
  python3 - "${OUT_DIR}/maestro-report.xml" <<'PY' || true
import sys, xml.etree.ElementTree as ET
tree = ET.parse(sys.argv[1])
for tc in tree.findall(".//testcase"):
    name = tc.attrib.get("name", "unknown")
    failure = tc.find("failure")
    if failure is not None:
        msg = (failure.attrib.get("message") or failure.text or "failed").strip().replace("\n", " | ")
        print(f"::error::Maestro flow FAILED [{name}]: {msg[:500]}")
    else:
        print(f"::notice::Maestro flow PASSED [{name}]")
PY
fi

exit "$MAESTRO_STATUS"
