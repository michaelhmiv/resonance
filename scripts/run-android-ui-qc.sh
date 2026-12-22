#!/usr/bin/env bash
# Runs inside reactivecircus/android-emulator-runner@v2 on the booted AOSP x86_64
# emulator: installs the release APK, seeds a 12-day multi-day SQLite journal,
# executes all Maestro E2E flows under .maestro/, and always captures adb logcat
# before the emulator shuts down.
set -euo pipefail

OUT_DIR="${1:-qc-artifacts}"
export PATH="$HOME/.maestro/bin:$PATH"

mkdir -p "$OUT_DIR"

capture_logs() {
  echo "[qc] Capturing adb logcat into ${OUT_DIR}/logcat.txt..."
  adb logcat -d > "${OUT_DIR}/logcat.txt" 2>/dev/null || true
}
trap capture_logs EXIT

adb wait-for-device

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
maestro test .maestro/ \
  --format junit \
  --output "${OUT_DIR}/maestro-report.xml" \
  --debug-output "${OUT_DIR}/maestro-debug"
