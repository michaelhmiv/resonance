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
FIRST_IME="$(printf '%s\n' "$IMES" | grep -E 'LatinIME|Gboard|latin|ime' | head -1 || true)"
if [ -n "$FIRST_IME" ]; then
  adb shell ime enable "$FIRST_IME" || true
  adb shell ime set "$FIRST_IME" || true
fi
echo "[qc] Active IME: $(adb shell settings get secure default_input_method 2>/dev/null | tr -d '\r' || true)"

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

OVERALL_STATUS=0
for flow in .maestro/*.yaml; do
  name="$(basename "$flow" .yaml)"
  echo "[qc] Running flow: ${name}"
  set +e
  maestro test "$flow" \
    --format junit \
    --output "${OUT_DIR}/maestro-${name}.xml" \
    --debug-output "${OUT_DIR}/maestro-debug-${name}"
  FLOW_STATUS=$?
  set -e

  if [ "$FLOW_STATUS" -eq 0 ]; then
    echo "::notice::Maestro flow PASSED [${name}]"
  else
    OVERALL_STATUS=1
    adb shell uiautomator dump /sdcard/qc-ui.xml >/dev/null 2>&1 || true
    adb pull /sdcard/qc-ui.xml "${OUT_DIR}/ui-${name}.xml" >/dev/null 2>&1 || true
    python3 - "${OUT_DIR}/maestro-${name}.xml" "${OUT_DIR}/ui-${name}.xml" "$name" <<'PY' || true
import os, sys, xml.etree.ElementTree as ET

report_path, ui_xml_path, name = sys.argv[1:4]
msg = "failed"
if os.path.exists(report_path):
    tree = ET.parse(report_path)
    f = tree.find(".//failure")
    if f is not None:
        msg = (f.attrib.get("message") or f.text or "failed").strip().replace("\n", " | ")
print(f"::error::Maestro flow FAILED [{name}]: {msg[:400]}")

if os.path.exists(ui_xml_path):
    try:
        ui = ET.parse(ui_xml_path)
        labels = []
        done_hits = []
        for node in ui.findall(".//node"):
            txt = (node.attrib.get("text") or "").strip()
            desc = (node.attrib.get("content-desc") or "").strip()
            cls = (node.attrib.get("class") or "").split(".")[-1]
            bounds = node.attrib.get("bounds") or ""
            vis = node.attrib.get("visible-to-user") or ""
            if txt or desc:
                val = (txt or desc).replace("\n", "\\n")[:30]
                entry = f"{cls}[{val}]{bounds}"
                labels.append(entry)
                if "done" in txt.lower() or "done" in desc.lower():
                    done_hits.append(f"{cls}[t={txt}|d={desc}|v={vis}]{bounds}")
        tail = " | ".join(labels[-8:])
        print(f"::notice::[{name}] TAIL-8: {tail[:450]} || DONE-HITS: {' ; '.join(done_hits)[:250]}")
    except Exception as exc:
        print(f"::notice::[{name}] UI parse error: {exc}")
PY
  fi
done

exit "$OVERALL_STATUS"
