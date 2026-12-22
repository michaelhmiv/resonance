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

# Ensure an on-screen Android soft keyboard IME is enabled and shown on focus
# even though headless AVDs attach a virtual hardware keyboard by default.
adb shell settings put secure show_ime_with_hard_keyboard 1 || true
IMES="$(adb shell ime list -a -s 2>/dev/null | tr -d '\r' || true)"
DEFAULT_IME="$(adb shell settings get secure default_input_method 2>/dev/null | tr -d '\r' || true)"
FIRST_IME="$(printf '%s\n' "$IMES" | grep -E 'LatinIME|Gboard|latin|ime' | head -1 || true)"
if [ -n "$FIRST_IME" ]; then
  adb shell ime enable "$FIRST_IME" || true
  adb shell ime set "$FIRST_IME" || true
fi
ACTIVE_IME="$(adb shell settings get secure default_input_method 2>/dev/null | tr -d '\r' || true)"
echo "[qc] IMEs available: $(printf '%s' "$IMES" | tr '\n' ' ') | before=${DEFAULT_IME} | active=${ACTIVE_IME}"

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

if [ "$MAESTRO_STATUS" -ne 0 ]; then
  IME_STATE="$(adb shell dumpsys input_method 2>/dev/null | grep -E 'mInputShown|mShowRequested|mCurId|mHaveConnection' | tr '\n' ' ' | tr -d '\r' || true)"
  echo "::notice::IME dumpsys: ${IME_STATE:0:400}"
  adb shell uiautomator dump /sdcard/qc-ui.xml >/dev/null 2>&1 || true
  adb pull /sdcard/qc-ui.xml "${OUT_DIR}/qc-ui.xml" >/dev/null 2>&1 || true
fi

if [ -f "${OUT_DIR}/maestro-report.xml" ]; then
  echo "[qc] Maestro JUnit summary:"
  cat "${OUT_DIR}/maestro-report.xml"
  python3 - "${OUT_DIR}/maestro-report.xml" "${OUT_DIR}/qc-ui.xml" "$ACTIVE_IME" "$IMES" <<'PY' || true
import os, sys, xml.etree.ElementTree as ET

report_path, ui_xml_path, active_ime, imes = sys.argv[1:5]
tree = ET.parse(report_path)
failed_any = False
for tc in tree.findall(".//testcase"):
    name = tc.attrib.get("name", "unknown")
    failure = tc.find("failure")
    if failure is not None:
        failed_any = True
        msg = (failure.attrib.get("message") or failure.text or "failed").strip().replace("\n", " | ")
        print(f"::error::Maestro flow FAILED [{name}]: {msg[:500]}")
    else:
        print(f"::notice::Maestro flow PASSED [{name}]")

if failed_any and os.path.exists(ui_xml_path):
    try:
        ui = ET.parse(ui_xml_path)
        labels = []
        for node in ui.findall(".//node"):
            txt = (node.attrib.get("text") or "").strip()
            desc = (node.attrib.get("content-desc") or "").strip()
            cls = (node.attrib.get("class") or "").split(".")[-1]
            if txt or desc:
                labels.append(f"{cls}[{txt or desc}]")
        print(f"::notice::UI hierarchy labels: {' | '.join(labels[:40])[:500]}")
    except Exception as exc:
        print(f"::notice::UI XML parse error: {exc}")
PY
fi

exit "$MAESTRO_STATUS"
