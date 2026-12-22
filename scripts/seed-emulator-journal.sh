#!/usr/bin/env bash
# Seed a realistic 12-day journal into the emulator's SQLite database so
# Maestro scroll/caret QC flows always test a populated, scrollable multi-day
# stream instead of an empty single-day fresh install.
set -euo pipefail

PKG="app.resonance.journal"
WORK_DIR="/tmp/resonance-seed"

rm -rf "$WORK_DIR"
mkdir -p "$WORK_DIR"

echo "[seed] Enabling adb root on AOSP emulator..."
adb root >/dev/null 2>&1 || true
adb wait-for-device

echo "[seed] Launching ${PKG} once so expo-sqlite creates and migrates resonance.db..."
adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 || true

# Poll up to 120s for resonance.db to appear and complete schema migrations
READY=0
DB_REMOTE=""
for i in $(seq 1 40); do
  FOUND="$(adb shell "find /data/data/${PKG} -name 'resonance.db' 2>/dev/null | head -n 1" | tr -d '\r\n')"
  if [ -n "$FOUND" ]; then
    DB_REMOTE="$FOUND"
    adb pull "$DB_REMOTE" "${WORK_DIR}/probe.db" >/dev/null 2>&1 || true
    adb pull "${DB_REMOTE}-wal" "${WORK_DIR}/probe.db-wal" >/dev/null 2>&1 || true
    adb pull "${DB_REMOTE}-shm" "${WORK_DIR}/probe.db-shm" >/dev/null 2>&1 || true
    if python3 - "${WORK_DIR}/probe.db" <<'PY'
import sqlite3, sys
try:
    conn = sqlite3.connect(sys.argv[1])
    cur = conn.cursor()
    cur.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='journal_segments'")
    has_seg = cur.fetchone() is not None
    cur.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='journals'")
    has_j = cur.fetchone() is not None
    cols = {r[1] for r in cur.execute("PRAGMA table_info(journal_segments)").fetchall()} if has_seg else set()
    conn.close()
    sys.exit(0 if (has_seg and has_j and 'deleted_at' in cols and 'journal_id' in cols) else 1)
except Exception:
    sys.exit(1)
PY
    then
      READY=1
      echo "[seed] Database ready at ${DB_REMOTE} after $((i * 3))s."
      break
    fi
  fi
  sleep 3
done

if [ "$READY" -ne 1 ] || [ -z "$DB_REMOTE" ]; then
  echo "::error::Timed out waiting for resonance.db under /data/data/${PKG} to initialize schema v11." >&2
  exit 1
fi

DB_DIR="$(dirname "$DB_REMOTE")"
echo "[seed] Force-stopping ${PKG} before modifying SQLite..."
adb shell am force-stop "$PKG"
sleep 1

rm -f "${WORK_DIR}/resonance.db" "${WORK_DIR}/resonance.db-wal" "${WORK_DIR}/resonance.db-shm"
adb pull "$DB_REMOTE" "${WORK_DIR}/resonance.db" >/dev/null
adb pull "${DB_REMOTE}-wal" "${WORK_DIR}/resonance.db-wal" >/dev/null 2>&1 || true
adb pull "${DB_REMOTE}-shm" "${WORK_DIR}/resonance.db-shm" >/dev/null 2>&1 || true

python3 - "${WORK_DIR}/resonance.db" <<'PY'
import datetime
import sqlite3
import sys

db_path = sys.argv[1]
conn = sqlite3.connect(db_path)
cur = conn.cursor()

# Pre-dismiss the first-launch Offline Resonance Engine prompt so Maestro flows test the Journal directly
cur.execute(
    """
    INSERT OR REPLACE INTO app_settings (key, value)
    VALUES ('offline_engine_prompt_dismissed', 'true')
    """
)

# Ensure Main Journal exists
cur.execute(
    """
    INSERT OR IGNORE INTO journals
      (id, name, is_main, layout_mode, archived_at, sort_order, accent_color, icon, created_at, updated_at)
    VALUES
      ('main', 'Main Journal', 1, 'stream', NULL, 0, NULL, NULL, 0, 0)
    """
)

# Idempotent cleanup of prior QC seed rows
cur.execute("DELETE FROM journal_segments WHERE id LIKE 'seed_qc_%'")

today = datetime.date.today()
now_ms = int(datetime.datetime.now(datetime.timezone.utc).timestamp() * 1000)

entries = [
    (
        11,
        "SEED_OLDEST_DAY_ANCHOR — Morning stillness before sunrise. Sat with Psalm 42 and wrote through the quiet weight of the week.\n\n"
        "Noticed how much lighter the afternoon felt once I stopped trying to solve next month today. Gratitude for steady breath and a warm cup of coffee.",
    ),
    (
        10,
        "Long walk after rain. The creek was high and clear. Thought about patience and how slow growth still counts as real growth.",
    ),
    (
        9,
        "Busy morning of meetings and errands. Paused at noon to read two chapters of James slowly without checking my phone.",
    ),
    (
        8,
        "Evening prayer on the porch. Remembered a conversation from last autumn and felt thankful for old friends who still check in.",
    ),
    (
        7,
        "Sabbath rest. Cooked a simple dinner, read aloud, and let the to-do list wait until Monday morning.",
    ),
    (
        6,
        "Monday started fast. Caught myself rushing through breakfast and slowed down to write three honest lines before opening the laptop.",
    ),
    (
        5,
        "Midweek check-in: energy is steadier when I sleep on time. Marked a passage in Isaiah 30 about quietness and trust.",
    ),
    (
        4,
        "Rainy afternoon drive. Listened to silence instead of podcasts and noticed three things I had been putting off.",
    ),
    (
        3,
        "Good conversation over lunch. Grateful for clear counsel and the reminder to stay humble when plans shift.",
    ),
    (
        2,
        "Quiet Friday evening. Reviewed the week's notes and cleared out small loose ends before the weekend.",
    ),
    (
        1,
        "Yesterday's reflection: slow morning, bright sky, and a peaceful walk around the neighborhood before dusk.",
    ),
    (
        0,
        "SEED_TODAY_ANCHOR",
    ),
]

for idx, (days_ago, text) in enumerate(entries):
    entry_date = (today - datetime.timedelta(days=days_ago)).isoformat()
    ts_ms = now_ms - days_ago * 86_400_000
    seg_id = f"seed_qc_day_{11 - days_ago:02d}"
    cur.execute(
        """
        INSERT INTO journal_segments
          (id, journal_id, page_id, created_at, updated_at, segment_type, text, position_index, parent_date, starred, deleted_at)
        VALUES
          (?, 'main', NULL, ?, ?, 'text', ?, ?, ?, 0, NULL)
        """,
        (seg_id, ts_ms, ts_ms, text, idx, entry_date),
    )

conn.commit()
cur.execute("PRAGMA wal_checkpoint(TRUNCATE)")
conn.close()
print(f"[seed] Seeded {len(entries)} multi-day entries into {db_path}")
PY

APP_UID="$(adb shell stat -c '%u:%g' "$DB_DIR" | tr -d '\r\n')"
echo "[seed] Pushing seeded DB back to ${DB_REMOTE} (owner ${APP_UID})..."
adb shell "rm -f '${DB_REMOTE}-wal' '${DB_REMOTE}-shm'"
adb push "${WORK_DIR}/resonance.db" "$DB_REMOTE" >/dev/null
adb shell "chown ${APP_UID} '${DB_REMOTE}' && chmod 660 '${DB_REMOTE}'"

echo "[seed] Done seeding multi-day emulator journal."
