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

if [ -f "${OUT_DIR}/maestro-report.xml" ]; then
  echo "[qc] Maestro JUnit summary:"
  cat "${OUT_DIR}/maestro-report.xml"
  python3 - "${OUT_DIR}/maestro-report.xml" "${OUT_DIR}/maestro-debug" "$ACTIVE_IME" "$IMES" <<'PY' || true
import glob, json, os, sys, xml.etree.ElementTree as ET

report_path, debug_dir, active_ime, imes = sys.argv[1:5]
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

if failed_any:
    ime_list = " ".join(imes.split())
    print(f"::notice::Emulator IME diagnostics: active={active_ime} available=[{ime_list}]")
    # Surface visible text/accessibility labels from the newest Maestro debug JSON if available
    cmd_files = sorted(glob.glob(os.path.join(debug_dir, "**", "commands-*.json"), recursive=True))
    if cmd_files:
        try:
            with open(cmd_files[-1], "r", encoding="utf-8") as fh:
                cmds = json.load(fh)
            tail = []
            for entry in cmds[-6:]:
                cmd = entry.get("command") or {}
                meta = entry.get("metadata") or {}
                tail.append(f"{list(cmd.keys())}:{meta.get('status')}")
            print(f"::notice::Last Maestro commands ({os.path.basename(cmd_files[-1])}): {' -> '.join(tail)}")
        except Exception as exc:
            print(f"::notice::Could not parse Maestro debug commands: {exc}")
PY
fi

exit "$MAESTRO_STATUS"
