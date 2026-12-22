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
LOG_FILE="${OUT_DIR}/qc-run.log"
: > "$LOG_FILE"

capture_logs() {
  local rc=$?
  echo "[qc] Capturing adb logcat into ${OUT_DIR}/logcat.txt..."
  adb logcat -d > "${OUT_DIR}/logcat.txt" 2>/dev/null || true
  if [ "$rc" -ne 0 ]; then
    if [ -f "${OUT_DIR}/maestro-report.xml" ]; then
      python3 - "${OUT_DIR}/maestro-report.xml" <<'PY' || true
import sys, xml.etree.ElementTree as ET
tree = ET.parse(sys.argv[1])
root = tree.getroot()
for tc in root.iter("testcase"):
    fail = tc.find("failure")
    if fail is not None:
        msg = ((fail.attrib.get("message") or "") + " " + (fail.text or "")).replace("\n", " ").strip()[:500]
        print(f"::error::Maestro flow FAILED [{tc.attrib.get('name')}]: {msg}")
    else:
        print(f"::notice::Maestro flow PASSED [{tc.attrib.get('name')}]")
PY
    else
      local summary
      summary="$(tail -n 20 "$LOG_FILE" | tr '\r\n' ' ' | sed 's/  */ /g' | cut -c1-900)"
      echo "::error::Android UI QC failed before JUnit report (exit ${rc}): ${summary}"
    fi
  fi
}
trap capture_logs EXIT

adb wait-for-device

APK="$(ls apps/mobile/android/app/build/outputs/apk/release/*.apk | head -1)"
if [ -z "$APK" ] || [ ! -f "$APK" ]; then
  echo "::error::No release APK found under apps/mobile/android/app/build/outputs/apk/release/" >&2
  exit 1
fi
echo "[qc] Installing APK: ${APK}" | tee -a "$LOG_FILE"
adb install -r "$APK" 2>&1 | tee -a "$LOG_FILE"

# Seed multi-day SQLite fixture so scroll/caret tests run on a populated stream
bash scripts/seed-emulator-journal.sh 2>&1 | tee -a "$LOG_FILE"

echo "[qc] Maestro version: $(maestro --version)" | tee -a "$LOG_FILE"
maestro test .maestro/ \
  --format junit \
  --output "${OUT_DIR}/maestro-report.xml" \
  --debug-output "${OUT_DIR}/maestro-debug" 2>&1 | tee -a "$LOG_FILE"
