#!/usr/bin/env bash
# Foreground Service declaration demo videos, recorded from the real app
# in an emulator (see .github/workflows/fgs-videos.yml):
#   A) dataSync      — start the Offline Engine download, leave the app,
#                      show its foreground-service notification running.
#   B) mediaPlayback — record a voice diary note (dummy local BYOK key
#                      unlocks the capture bar), play it, leave the app,
#                      show playback continuing from shade + lock screen.
# Every step verifies against dumpsys / UI dumps and fails loudly with
# screenshots rather than producing a plausible-looking fake.
set -uo pipefail
PKG=app.resonance.journal
OUT="${1:-fgs-videos}"
mkdir -p "$OUT"

adb wait-for-device
adb install -r apps/mobile/android/resonance-preview.apk
# Pre-grant so no system permission dialogs interrupt the takes.
adb shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS 2>/dev/null || true
adb shell pm grant "$PKG" android.permission.RECORD_AUDIO 2>/dev/null || true
adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 || true

pip install --quiet pillow 2>/dev/null || pip3 install --quiet pillow || true

probe() {
  adb shell screencap -p /sdcard/probe.png
  adb pull /sdcard/probe.png /tmp/probe.png >/dev/null 2>&1
}
shot() {
  adb shell screencap -p /sdcard/shot.png
  adb pull /sdcard/shot.png "$OUT/$1" >/dev/null 2>&1
  echo "captured $1"
}
tap_xy() { adb shell input tap "$1" "$2"; echo "tapped $1,$2"; }

# AOSP-image launcher ANR dialog = pure-white slab across screen center
# (poisoned every dump-based check on the google_apis image in the
# store-captures runs). Image-based detection, same as the listing rig.
anr_up() {
  probe
  python3 - <<'PY'
from PIL import Image
im = Image.open('/tmp/probe.png').convert('L')
zone = im.crop((140, 1030, 940, 1430))
px = list(zone.getdata())
mean = sum(px) / len(px)
raise SystemExit(0 if mean > 250 else 1)
PY
}
anr_clear() {
  # Only the LAUNCHER's ANR dialog may be tapped away. Inside our own
  # app a white modal is the app's own dialog (run 1: ANR taps landed
  # on a Settings row and opened a 'Clear vectors' confirmation).
  local focus
  focus=$(adb shell dumpsys window 2>/dev/null | grep -m1 'mCurrentFocus' || true)
  case "$focus" in
    *"$PKG"*) echo "anr_clear skipped: our app is in focus"; return 0 ;;
  esac
  for i in $(seq 1 8); do
    if anr_up; then
      if [ "$i" -le 3 ]; then tap_xy 400 1362; else tap_xy 400 1235; fi
      sleep 4
    else
      return 0
    fi
  done
  echo "WARNING: ANR dialog may still be up"
}

# Engine sheet detection: the modal dims the app header band to mid gray.
sheet_up_img() {
  probe
  python3 - <<'PY'
from PIL import Image
im = Image.open('/tmp/probe.png').convert('L')
band = im.crop((0, 180, 1080, 260))
px = list(band.getdata())
mean = sum(px) / len(px)
raise SystemExit(0 if mean < 190 else 1)
PY
}

# Recorder-strip detection, image-based: the recording pill is
# icon-only (red dot + timer + trash + check) and its Save control
# never surfaced in the uiautomator dump (run 8: dump said no strip
# while the failure screenshot showed it at 0:15). Calibrated on that
# screenshot: the red dot is 424 pixels at (662-685, 2034-2056) with
# sample RGB (184,74,57), and zero matching pixels elsewhere on the
# Journal screen — threshold 50 is far from both ends.
recorder_up_img() {
  probe
  python3 - <<'PY'
from PIL import Image
im = Image.open('/tmp/probe.png').convert('RGB')
zone = im.crop((600, 1950, 1080, 2150))
n = 0
for r, g, b in zone.getdata():
    if r > 150 and g < 110 and b < 110 and r - g > 60:
        n += 1
raise SystemExit(0 if n >= 50 else 1)
PY
}

# Find a UI element by visible text or content-desc substring; prints
# "x y" center of its bounds, or nothing. RN pressables expose their
# accessibilityLabel as content-desc in uiautomator dumps.
dump_ui() {
  # Delete the remote file first: a failed dump must not let a later
  # find read a STALE hierarchy from an earlier screen (run 3 hunted
  # Settings nodes while sitting on the launcher).
  adb shell rm -f /sdcard/ui.xml >/dev/null 2>&1
  adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1
  adb pull /sdcard/ui.xml /tmp/ui.xml >/dev/null 2>&1
}
find_xy() {
  dump_ui
  python3 - "$1" <<'PY'
import html, re, sys
pat = sys.argv[1].lower()
try:
    xml = open('/tmp/ui.xml', encoding='utf-8').read()
except Exception:
    sys.exit(0)
for m in re.finditer(r'<node[^>]*>', xml):
    node = m.group(0)
    text = re.search(r'text="([^"]*)"', node)
    desc = re.search(r'content-desc="([^"]*)"', node)
    # uiautomator dumps are XML: '&' in a label is encoded as '&amp;'
    # (run 6: 'Save & Verify Key' was on screen and filled, yet the raw
    # substring search could never match 'save &amp; verify key').
    hay = html.unescape((text.group(1) if text else '') + '|' + (desc.group(1) if desc else '')).lower()
    if pat in hay:
        b = re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', node)
        if b:
            x = (int(b.group(1)) + int(b.group(3))) // 2
            y = (int(b.group(2)) + int(b.group(4))) // 2
            print(f"{x} {y}")
            sys.exit(0)
PY
}
tap_found() { # tap_found <pattern> -> 0 if tapped
  local xy
  xy=$(find_xy "$1")
  if [ -n "$xy" ]; then tap_xy $xy; return 0; fi
  echo "not found in UI dump: $1"
  return 1
}

# First EditText (text input) on screen -> "x y". RN TextInputs map to
# android.widget.EditText; their placeholder text does NOT reliably
# appear in uiautomator dumps (run 1 hunted the placeholder 6 times).
find_edittext() {
  dump_ui
  python3 - <<'PY'
import re
try:
    xml = open('/tmp/ui.xml', encoding='utf-8').read()
except Exception:
    raise SystemExit(0)
for m in re.finditer(r'<node[^>]*>', xml):
    node = m.group(0)
    if 'android.widget.EditText' in node:
        b = re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', node)
        if b:
            print(f"{(int(b.group(1))+int(b.group(3)))//2} {(int(b.group(2))+int(b.group(4)))//2}")
            raise SystemExit(0)
PY
}

# Notification shade via the statusbar service — an edge swipe from
# y=0 never grabbed the shade on the AOSP launcher (run 1, frame 25).
shade_open() { adb shell cmd statusbar expand-notifications; sleep 2; }
shade_close() { adb shell cmd statusbar collapse; sleep 2; }
# Full quick-settings panel: session-based media controls (expo-audio
# posts no MediaStyle notification — run 6's notification dump held
# zero Resonance records while its media session was PLAYING) are
# rendered by SystemUI in the QS panel, NOT in the notifications-only
# shade run 6 captured, which showed only Android System alerts.
qs_open() { adb shell cmd statusbar expand-settings; sleep 2; }

# Media gate: our session exists AND is actively playing. Used to
# prove playback is live before any shade/lock screenshot is taken,
# instead of trusting that the Play tap landed.
media_playing() {
  # Window must reach the session's state= line: in run 47167113165's
  # dumpsys it sits 7 lines below package= (launchIntent,
  # mediaButtonReceiver, active, flags, rating, controllers, state),
  # so -A6 stopped one line short at controllers and reported
  # "never PLAYING" while the same run's full dump showed
  # PLAYING(3) at position 17954 and its fail screenshot showed the
  # note at 0:18/0:52 with a pause icon. -A12 covers the state line
  # with margin and still ends before the next session's state line.
  adb shell dumpsys media_session 2>/dev/null | grep -A12 "package=$PKG" | grep -q "state=PlaybackState {state=PLAYING"
}
# Keyguard gate: a real lock screen is on display (run 6's "lock
# screen" was the home launcher — this AVD has no lock set by
# default, so the power toggle woke straight past the keyguard).
keyguard_showing() {
  adb shell dumpsys window 2>/dev/null | grep -qiE "isKeyguardShowing=true|mDreamingLockscreen=true|KeyguardController.*mKeyguardShowing=true"
}

start_rec() { # start_rec <name>
  adb shell "screenrecord --size 1080x2400 --bit-rate 8000000 /sdcard/$1.mp4" >/dev/null 2>&1 &
  sleep 2
  echo "recording $1"
}
stop_rec() { # stop_rec <name>
  adb shell pkill -2 screenrecord || true
  sleep 3
  adb pull "/sdcard/$1.mp4" "$OUT/$1.mp4" >/dev/null 2>&1
  ls -la "$OUT/$1.mp4" || echo "ERROR: $1.mp4 missing"
}

fgs_download_active() {
  adb shell dumpsys notification --noredact 2>/dev/null | grep -q "Downloading Offline Engine"
}

# ── Settle + engine sheet ─────────────────────────────────────────────
sleep 60
for i in $(seq 1 20); do
  anr_clear
  if sheet_up_img; then echo "engine sheet present"; break; fi
  sleep 10
done
if ! sheet_up_img; then echo "ERROR: engine sheet never appeared" >&2; shot fail-no-sheet.png; exit 1; fi

# ══ VIDEO A — dataSync: engine download keeps running in background ══
start_rec video-a-datasync
if ! tap_found "Download core engine"; then
  echo "dump tap missed; trying measured primary-button position"
  tap_xy 540 1755
fi
sleep 10
if ! fgs_download_active; then
  echo "FGS notification not seen yet; one more tap attempt + wait"
  tap_xy 540 1700 || true
  sleep 15
fi
if fgs_download_active; then
  echo "VERIFIED: 'Downloading Offline Engine' FGS notification is posted"
else
  echo "ERROR: engine download FGS notification never appeared" >&2
  shot fail-a-no-fgs.png
  stop_rec video-a-datasync
  exit 1
fi
adb shell dumpsys notification --noredact > "$OUT/dumpsys-notification-a.txt" 2>/dev/null || true
# Leave the app, open the shade: the download must still be running.
adb shell input keyevent 3
sleep 3
shade_open
shot a-shade.png
sleep 10
shade_close
# Reopen the app: in-app progress has advanced too.
adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 || true
sleep 6
shot a-back-in-app.png
stop_rec video-a-datasync

# Close the sheet via its own downloading-state action ("Journal while
# downloading" hides the sheet; the FGS keeps the download running).
# The modal's nodes intermittently vanish from single dumps (run 3
# missed twice, then tapped blind) — retry the whole dismissal, and
# verify against the sheet image check, before touching Settings.
ensure_journal() {
  for round in 1 2 3 4 5 6; do
    if ! sheet_up_img; then echo "sheet closed (round $round)"; return 0; fi
    tap_found "Journal while downloading" || tap_found "Return to Journal" || tap_found "Not now" || tap_xy 965 400
    sleep 4
  done
  echo "ERROR: engine sheet would not close" >&2
  shot fail-sheet-stuck.png
  return 1
}
ensure_journal
# Foreground guard: the Settings gear tap is meaningless unless our
# app holds focus (run 3's hunt ran on the launcher).
focus=$(adb shell dumpsys window 2>/dev/null | grep -m1 'mCurrentFocus' || true)
case "$focus" in
  *"$PKG"*) echo "foreground OK: $focus" ;;
  *)
    echo "app not in focus ($focus); relaunching"
    adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 || true
    sleep 8
    ensure_journal
    ;;
esac
anr_clear

# ══ Unlock the diary capture bar (local gate: any saved BYOK key) ═════
# Save & Verify saves the key first, then verifies — an invalid key
# still flips hasKey + cloud_with_fallback routing locally, which is
# all the capture bar checks. The demo key below is a dummy string,
# never used for an actual API call in these takes.
tap_xy 1017 205   # Settings gear (measured from verified captures)
sleep 5
shot b-settings.png
# If a stray confirmation dialog is up, cancel it before hunting.
if [ -n "$(find_xy 'Clear resonance vectors')" ]; then
  echo "stray dialog up; tapping Cancel"
  tap_found "Cancel" || true
  sleep 2
fi
# The Resonance Cloud section starts COLLAPSED: expand the row, pick
# the "Bring Your Own Key" tab, only then do the key field + Save
# button exist (run 2 scrolled the whole list hunting a button that
# was never rendered).
CLOUD_OPEN=0
for try in 1 2 3 4 5 6 7 8 9 10; do
  # Run 6: the row CAN be "found" while sitting at the very bottom of
  # the screen — b-settings.png showed it half-hidden behind the nav
  # bar, its dump center was 540,2338, and tapping that center hit the
  # system HOME button (focus went to QuickstepLauncher; the BYOK hunt
  # then ran on the launcher/app drawer). Never tap a row whose center
  # is in the nav-bar danger zone: scroll it up into the safe area
  # first, and only tap when its center is at y <= 2050.
  CLOUD_XY=$(find_xy "Resonance Cloud (optional)")
  if [ -n "$CLOUD_XY" ]; then
    set -- $CLOUD_XY
    if [ "$2" -le 2050 ]; then tap_xy "$1" "$2"; CLOUD_OPEN=1; break; fi
    echo "cloud row found at $CLOUD_XY but too low (nav-bar zone); scrolling up instead of tapping (try $try)"
  else
    echo "cloud section not visible yet; scrolling settings (try $try)"
  fi
  adb shell input swipe 540 1800 540 700 400
  sleep 3
done
if [ "$CLOUD_OPEN" != "1" ]; then
  echo "ERROR: Resonance Cloud row never found in Settings" >&2
  shot fail-b-no-cloud-row.png
  adb logcat -d -t 300 > fgs-videos/logcat-b-fail.txt 2>/dev/null || true
  exit 1
fi
sleep 3
shot b-cloud-expanded.png
echo "focus after row tap: $(adb shell dumpsys window 2>/dev/null | grep -m1 'mCurrentFocus')"
# Foreground gate: if the row tap still left our app (any stray system
# button / launcher), fail HERE with evidence instead of hunting for
# the BYOK pill on the launcher for five more tries (run 6).
focus=$(adb shell dumpsys window 2>/dev/null | grep -m1 'mCurrentFocus' || true)
case "$focus" in
  *"$PKG"*) echo "foreground OK after cloud row tap" ;;
  *)
    echo "ERROR: app lost foreground after cloud row tap ($focus)" >&2
    shot fail-b-lost-foreground.png
    adb logcat -d -t 300 > fgs-videos/logcat-b-fail.txt 2>/dev/null || true
    exit 1
    ;;
esac
# The BYOK pill can sit below the fold once the card expands — hunt
# with small scrolls instead of failing on a single dump (run 4).
BYOK_DONE=0
for try in 1 2 3 4 5; do
  # Same nav-bar guard as the cloud row (run 6): a pill found with its
  # center in the nav-bar zone gets scrolled up, never tapped there.
  BYOK_XY=$(find_xy "Bring Your Own Key")
  if [ -n "$BYOK_XY" ]; then
    set -- $BYOK_XY
    if [ "$2" -le 2050 ]; then tap_xy "$1" "$2"; BYOK_DONE=1; break; fi
    echo "BYOK pill found at $BYOK_XY but too low (nav-bar zone); scrolling up instead of tapping (try $try)"
  else
    echo "BYOK pill not in dump; small scroll (try $try)"
  fi
  adb shell input swipe 540 1700 540 1200 350
  sleep 2
done
if [ "$BYOK_DONE" != "1" ]; then
  echo "ERROR: BYOK tab not found after expanding" >&2
  shot fail-b-no-byok.png
  adb logcat -d -t 300 > fgs-videos/logcat-b-fail.txt 2>/dev/null || true
  exit 1
fi
sleep 3
KEY_DONE=0
FIELD_XY=$(find_edittext)
if [ -n "$FIELD_XY" ]; then
  tap_xy $FIELD_XY
  sleep 2
  adb shell input text 'sk-or-v1-fgsdemo0000000000000000000000000000'
  sleep 1
  # Hide the keyboard (Gboard chevron) so the Save button is tappable.
  if adb shell dumpsys input_method 2>/dev/null | grep -q 'mInputShown=true'; then
    tap_xy 113 2338
    sleep 2
  fi
  # Single dumps intermittently miss visible nodes (run 3) — retry the
  # Save hunt, re-hiding the keyboard if it resurfaced, before failing.
  for try in 1 2 3 4 5; do
    if tap_found "Save & Verify Key"; then KEY_DONE=1; break; fi
    echo "Save button not in dump; retrying (try $try)"
    if adb shell dumpsys input_method 2>/dev/null | grep -q 'mInputShown=true'; then
      tap_xy 113 2338
    fi
    sleep 3
  done
fi
sleep 8   # verification round-trip fails fast on the dummy key; save stands
shot b-after-key-save.png
if [ "$KEY_DONE" != "1" ]; then
  echo "ERROR: could not reach the OpenRouter key field" >&2
  dump_ui; cp /tmp/ui.xml "$OUT/b-ui-dump-fail.xml" 2>/dev/null || true
  adb logcat -d -t 300 > fgs-videos/logcat-b-fail.txt 2>/dev/null || true
  exit 1
fi
adb shell input keyevent 4   # back to Journal
sleep 4
anr_clear
# The Journal editor auto-focuses with the keyboard up, covering the
# floating capsule — hide it via the Gboard chevron like the listing rig.
if adb shell dumpsys input_method 2>/dev/null | grep -q 'mInputShown=true'; then
  tap_xy 113 2338
  sleep 2
fi
REC_XY=$(find_xy "Record voice diary note")
if [ -z "$REC_XY" ]; then
  echo "ERROR: capture bar did not unlock (no Record button in dump)" >&2
  shot fail-b-no-capture-bar.png
  exit 1
fi
echo "capture bar unlocked; Record button at $REC_XY"

# ══ Record a ~25s voice note ══════════════════════════════════════════
tap_xy $REC_XY
sleep 4
# Gate on the image check, retrying the dump alongside it: a single
# dump missed the strip entirely in run 8 while recording was live.
SAVE_XY=""
for try in 1 2 3 4 5 6; do
  SAVE_XY=$(find_xy "Save voice note")
  if [ -n "$SAVE_XY" ]; then echo "recorder strip in dump (try $try)"; break; fi
  if recorder_up_img; then echo "recorder strip confirmed by image (try $try)"; break; fi
  echo "recorder strip not confirmed yet (try $try)"
  sleep 3
done
if [ -z "$SAVE_XY" ] && ! recorder_up_img; then
  echo "ERROR: recorder strip never appeared (mic/emulator audio?)" >&2
  shot fail-b-no-recorder.png
  adb logcat -d -t 300 > "$OUT/logcat-b-fail.txt" 2>/dev/null || true
  exit 1
fi
echo "recording…"
sleep 25
# Save via the dump when it has the control; otherwise the check
# button's measured position (975,2045 — center of the brown circle
# in run 8's screenshot), gated by the image check still showing the
# strip. The Play-button check below verifies the save either way.
if ! tap_found "Save voice note"; then
  if recorder_up_img; then
    echo "Save not in dump; tapping measured check position"
    tap_xy 975 2045
  else
    echo "ERROR: recorder strip gone before save tap" >&2
    shot fail-b-strip-vanished.png
    exit 1
  fi
fi
sleep 6
anr_clear
PLAY_XY=$(find_xy "Play voice note")
if [ -z "$PLAY_XY" ]; then
  echo "ERROR: saved voice note card (Play button) never appeared" >&2
  shot fail-b-no-note-card.png
  exit 1
fi
echo "voice note saved; Play button at $PLAY_XY"
shot b-note-card.png

# ══ VIDEO B — mediaPlayback: playback continues in background ═════════
start_rec video-b-mediaplayback
tap_xy $PLAY_XY
sleep 4
# Gate on the media session actually PLAYING before leaving the app;
# a still screenshot of a paused note would fake the whole take.
PLAYING=0
for try in 1 2 3 4 5; do
  if media_playing; then PLAYING=1; echo "media session PLAYING (try $try)"; break; fi
  echo "media session not PLAYING yet (try $try)"
  sleep 3
done
adb shell dumpsys media_session > "$OUT/dumpsys-media-session.txt" 2>/dev/null || true
if [ "$PLAYING" != "1" ]; then
  echo "ERROR: playback never entered PLAYING state" >&2
  shot fail-b-not-playing.png
  stop_rec video-b-mediaplayback
  exit 1
fi
# Give the keyguard something to engage BEFORE recording the lock
# segment: this AVD ships with no lock, so run 6's power toggle woke
# straight to the launcher and b-lockscreen.png was the home screen.
adb shell locksettings set-pin 1234 >/dev/null 2>&1 || true
# Leave the app mid-playback; open the FULL quick-settings panel:
# that is where SystemUI renders the media controls for a session
# (the notifications shade in run 6 held no Resonance card at all).
adb shell input keyevent 3
sleep 3
qs_open
# Evidence for the shade shot: the session's metadata at this exact
# moment. Run 47170695105's b-shade/b-lockscreen showed no media
# controls anywhere and its earlier dump carried
# "metadata: size=2, description=null" — the player had never been
# made active for the lock screen (see DiaryMediaCard).
adb shell dumpsys media_session > "$OUT/dumpsys-media-session-shade.txt" 2>/dev/null || true
grep -m1 -A1 "metadata:" "$OUT/dumpsys-media-session-shade.txt" || true
shot b-shade.png
sleep 8
shade_close
# Lock the phone, wake to the lock screen: playback still going.
# Wake with KEYCODE_WAKEUP (224), not a second power toggle, and
# gate the screenshot on the keyguard actually showing.
adb shell input keyevent 26
sleep 3
adb shell input keyevent 224
sleep 2
LOCKED=0
for try in 1 2 3 4 5; do
  if keyguard_showing; then LOCKED=1; echo "keyguard showing (try $try)"; break; fi
  echo "keyguard not showing yet (try $try)"
  sleep 2
done
if [ "$LOCKED" != "1" ]; then
  echo "ERROR: lock screen never engaged (no keyguard after wake)" >&2
  shot fail-b-no-keyguard.png
  stop_rec video-b-mediaplayback
  exit 1
fi
shot b-lockscreen.png
sleep 5
# Dismiss the lock screen with the PIN set above, then clear it.
adb shell input text 1234
sleep 1
adb shell input keyevent 66
sleep 3
adb shell locksettings clear --old 1234 >/dev/null 2>&1 || true
adb shell dumpsys notification --noredact > "$OUT/dumpsys-notification-b.txt" 2>/dev/null || true
stop_rec video-b-mediaplayback

ls -la "$OUT"
for v in video-a-datasync video-b-mediaplayback; do
  sz=$(stat -c%s "$OUT/$v.mp4" 2>/dev/null || echo 0)
  if [ "$sz" -lt 200000 ]; then echo "ERROR: $v.mp4 suspiciously small ($sz bytes)" >&2; exit 1; fi
done
echo "both videos recorded"
