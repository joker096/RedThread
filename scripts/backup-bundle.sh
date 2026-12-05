#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

# A bundle is captured only under the exclusive snapshot admission lock. The
# helper creates a sticky marker, drains cooperative writers, and removes the
# marker only after this complete DB+media capture succeeds.
: "${PRIVACY_RECOVERY_WRITER_LOCK_FILE:?Run through privacy-recovery-admission.sh snapshot}"
if [[ ! -e /proc/self/fd/9 || ! -r /proc/self/fdinfo/9 ]]; then
  echo "backup bundle requires the inherited admission lock on FD 9" >&2
  exit 1
fi
lock_real="$(realpath -e -- "$PRIVACY_RECOVERY_WRITER_LOCK_FILE")"
fd_real="$(readlink -f -- /proc/self/fd/9)"
if [[ "$fd_real" != "$lock_real" ]] ||
   ! grep -Eq '^lock:[[:space:]]*[0-9]+:[[:space:]]+FLOCK[[:space:]]+ADVISORY[[:space:]]+WRITE[[:space:]]' /proc/self/fdinfo/9 ||
   [[ "${PRIVACY_RECOVERY_ADMISSION_MODE:-}" != "snapshot" ]]; then
  echo "backup bundle requires the configured exclusive snapshot admission lock on FD 9" >&2
  exit 1
fi
if [[ ! -d "$PRIVACY_RECOVERY_WRITER_LOCK_FILE.maintenance" ||
      -L "$PRIVACY_RECOVERY_WRITER_LOCK_FILE.maintenance" ]]; then
  echo "backup bundle requires the active snapshot admission marker" >&2
  exit 75
fi
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
command -v flock >/dev/null 2>&1 || { echo "flock is required for safe backup retention" >&2; exit 1; }
: "${DATABASE_URL:?Set DATABASE_URL through your deployment secret manager}"
: "${PHOTO_STORAGE_DIR:?Set PHOTO_STORAGE_DIR to the mounted private photo volume}"
: "${VOICE_INTRO_STORAGE_DIR:?Set VOICE_INTRO_STORAGE_DIR to the mounted private voice volume}"
: "${IDENTITY_L3_STORAGE_DIR:?Set IDENTITY_L3_STORAGE_DIR to the mounted encrypted L3 volume}"
command -v mountpoint >/dev/null 2>&1 || { echo "mountpoint is required to verify private-media volumes" >&2; exit 1; }
for root in "$PHOTO_STORAGE_DIR" "$VOICE_INTRO_STORAGE_DIR" "$IDENTITY_L3_STORAGE_DIR"; do
  if [[ ! -d "$root" || -L "$root" ]] || ! mountpoint -q -- "$root"; then
    echo "all three private-media roots must be real mounted directories" >&2
    exit 1
  fi
done
PHOTO_ROOT="$(cd -- "$PHOTO_STORAGE_DIR" && pwd -P)"
VOICE_ROOT="$(cd -- "$VOICE_INTRO_STORAGE_DIR" && pwd -P)"
L3_ROOT="$(cd -- "$IDENTITY_L3_STORAGE_DIR" && pwd -P)"
for pair in "$PHOTO_ROOT:$VOICE_ROOT" "$PHOTO_ROOT:$L3_ROOT" "$VOICE_ROOT:$L3_ROOT"; do
  left="${pair%%:*}"
  right="${pair#*:}"
  case "$left/" in "$right/"*) echo "private-media roots must not overlap" >&2; exit 1 ;; esac
  case "$right/" in "$left/"*) echo "private-media roots must not overlap" >&2; exit 1 ;; esac
done
: "${BACKUP_AGE_RECIPIENT:?Set BACKUP_AGE_RECIPIENT to an age public recipient}"
: "${PRIVACY_RECOVERY_LEDGER_URL:?Set PRIVACY_RECOVERY_LEDGER_URL to the HTTPS off-host Ledger origin}"
: "${PRIVACY_RECOVERY_LEDGER_HMAC_SECRET:?Set PRIVACY_RECOVERY_LEDGER_HMAC_SECRET in the trusted backup runner}"
: "${PRIVACY_LEDGER_AGE_RECIPIENT:?Set PRIVACY_LEDGER_AGE_RECIPIENT to an age recipient for the Ledger export}"
: "${BACKUP_MANIFEST_HMAC_SECRET:?Set BACKUP_MANIFEST_HMAC_SECRET in the trusted backup runner}"
if [[ "${#BACKUP_MANIFEST_HMAC_SECRET}" -lt 32 ]]; then
  echo "backup manifest HMAC secret must contain at least 32 characters" >&2
  exit 1
fi

# A snapshot must not contain a domain mutation whose Ledger event is still
# only in the local intent/outbox. Drain all ACK-gated work before acquiring
# the immutable external Ledger watermark.
BACKUP_BOUNDARY_RESULT="$(node "$SCRIPT_DIR/assert-privacy-ledger-backup-ready.mjs")" || exit $?
MAX_ACKNOWLEDGED_SEQUENCE="$(node -e '
  const result = JSON.parse(process.argv[1]);
  const sequence = result.maxAcknowledgedSequence;
  if (!Number.isSafeInteger(sequence) || sequence < 0) process.exit(78);
  process.stdout.write(String(sequence));
' "$BACKUP_BOUNDARY_RESULT")" || {
  echo "Privacy Ledger backup preflight did not return a valid acknowledged watermark" >&2
  exit 78
}

BACKUP_ROOT="${BACKUP_DIR:-./backups/bundles}"
SNAPSHOT_ID="${BACKUP_SNAPSHOT_ID:-$(date -u +%Y%m%dT%H%M%SZ)_$$}"
if ! [[ "$SNAPSHOT_ID" =~ ^[A-Za-z0-9_-]{1,64}$ ]]; then
  echo "BACKUP_SNAPSHOT_ID must contain 1-64 ASCII letters, digits, underscores or hyphens" >&2
  exit 1
fi
mkdir -p -- "$BACKUP_ROOT"
chmod 700 -- "$BACKUP_ROOT"
BACKUP_ROOT="$(cd -- "$BACKUP_ROOT" && pwd -P)"
# Retention and restore share this lock: a bundle cannot be removed while a
# restore is validating or snapshotting any of its artifacts.
RETENTION_LOCK="$BACKUP_ROOT/.bundle-retention.lock"
if [[ -L "$RETENTION_LOCK" || ( -e "$RETENTION_LOCK" && ! -f "$RETENTION_LOCK" ) ]]; then
  echo "backup bundle retention lock must be a regular non-symlink file" >&2
  exit 1
fi
if [[ ! -e "$RETENTION_LOCK" ]]; then
  ( set -o noclobber; : > "$RETENTION_LOCK" ) 2>/dev/null || true
fi
if [[ -L "$RETENTION_LOCK" || ! -f "$RETENTION_LOCK" || "$(stat -c '%h' -- "$RETENTION_LOCK")" != "1" ]]; then
  echo "backup bundle retention lock is unsafe" >&2
  exit 1
fi
chmod 600 -- "$RETENTION_LOCK"
BUNDLE_DIR="$BACKUP_ROOT/$SNAPSHOT_ID"
if [[ -e "$BUNDLE_DIR" || -L "$BUNDLE_DIR" ]]; then
  echo "backup bundle snapshot already exists; refusing to overwrite it" >&2
  exit 1
fi
mkdir -m 700 -- "$BUNDLE_DIR"
complete=0
cleanup() {
  status=$?
  if [[ "$complete" -ne 1 ]]; then rm -rf -- "$BUNDLE_DIR"; fi
  exit "$status"
}
trap cleanup EXIT
BACKUP_DIR="$BUNDLE_DIR/postgres" BACKUP_SNAPSHOT_ID="$SNAPSHOT_ID" bash "$SCRIPT_DIR/backup-postgres.sh"
BACKUP_DIR="$BUNDLE_DIR/private-photo" PRIVATE_MEDIA_DIR="$PHOTO_ROOT" \
  BACKUP_SNAPSHOT_ID="$SNAPSHOT_ID" bash "$SCRIPT_DIR/backup-private-media.sh"
BACKUP_DIR="$BUNDLE_DIR/private-voice-intro" PRIVATE_MEDIA_DIR="$VOICE_ROOT" \
  BACKUP_SNAPSHOT_ID="$SNAPSHOT_ID" bash "$SCRIPT_DIR/backup-private-media.sh"
BACKUP_DIR="$BUNDLE_DIR/identity-l3" PRIVATE_MEDIA_DIR="$L3_ROOT" \
  BACKUP_SNAPSHOT_ID="$SNAPSHOT_ID" bash "$SCRIPT_DIR/backup-private-media.sh"

# Pin the external Ledger export while all cooperative Vow writers and the
# outbox delivery worker remain stopped under the exclusive snapshot barrier.
LEDGER_EXPORT_RESULT="$(
  PRIVACY_LEDGER_BACKUP_DIR="$BUNDLE_DIR/privacy-ledger" \
  PRIVACY_LEDGER_AGE_RECIPIENT="$PRIVACY_LEDGER_AGE_RECIPIENT" \
  node "$SCRIPT_DIR/export-privacy-ledger.mjs"
)"
mapfile -t ledger_metadata < <(node -e '
  const result = JSON.parse(process.argv[1]);
  process.stdout.write([
    result.archive,
    result.sha256,
    String(result.watermark),
    String(result.eventCount)
  ].join("\n"));
' "$LEDGER_EXPORT_RESULT")
if [[ "${#ledger_metadata[@]}" -ne 4 ]]; then
  echo "privacy Ledger export metadata is incomplete" >&2
  exit 78
fi
LEDGER_EXPORT_PATH="${ledger_metadata[0]}"
LEDGER_SHA256="${ledger_metadata[1]}"
LEDGER_WATERMARK="${ledger_metadata[2]}"
LEDGER_EVENT_COUNT="${ledger_metadata[3]}"
LEDGER_SNAPSHOT_SEQUENCE="$MAX_ACKNOWLEDGED_SEQUENCE"
case "$LEDGER_EXPORT_PATH" in
  "$BUNDLE_DIR/privacy-ledger/"*) ;;
  *) echo "privacy Ledger export escaped the bundle directory" >&2; exit 1 ;;
esac
LEDGER_ARCHIVE="privacy-ledger/$(basename -- "$LEDGER_EXPORT_PATH")"
LEDGER_FILE="$BUNDLE_DIR/$LEDGER_ARCHIVE"
LEDGER_CHECKSUM_FILE="$LEDGER_FILE.sha256"
if [[ ! -f "$LEDGER_FILE" || -L "$LEDGER_FILE" ||
      ! -f "$LEDGER_CHECKSUM_FILE" || -L "$LEDGER_CHECKSUM_FILE" ||
      ! "$LEDGER_SHA256" =~ ^[[:xdigit:]]{64}$ ||
      ! "$LEDGER_WATERMARK" =~ ^(0|[1-9][0-9]*)$ ||
      ! "$LEDGER_EVENT_COUNT" =~ ^(0|[1-9][0-9]*)$ ||
      "$LEDGER_EVENT_COUNT" != "$LEDGER_WATERMARK" ||
      ! "$LEDGER_SNAPSHOT_SEQUENCE" =~ ^(0|[1-9][0-9]*)$ ||
      "$LEDGER_SNAPSHOT_SEQUENCE" -gt "$LEDGER_WATERMARK" ]]; then
  echo "privacy Ledger export artifact or watermark metadata is invalid" >&2
  exit 78
fi
node "$SCRIPT_DIR/assert-privacy-ledger-watermark.mjs" \
  "$LEDGER_WATERMARK" "$MAX_ACKNOWLEDGED_SEQUENCE" || exit 78
ACTUAL_LEDGER_SHA256="$(sha256sum "$LEDGER_FILE" | awk '{ print $1 }')"
if [[ "$ACTUAL_LEDGER_SHA256" != "$LEDGER_SHA256" ]]; then
  echo "privacy Ledger export checksum changed after creation" >&2
  exit 1
fi


POSTGRES_NAME="vow-postgres-$SNAPSHOT_ID.dump.age"
MEDIA_NAME="vow-private-media-$SNAPSHOT_ID.tar.age"
POSTGRES_FILE="$BUNDLE_DIR/postgres/$POSTGRES_NAME"
PHOTO_FILE="$BUNDLE_DIR/private-photo/$MEDIA_NAME"
VOICE_FILE="$BUNDLE_DIR/private-voice-intro/$MEDIA_NAME"
L3_FILE="$BUNDLE_DIR/identity-l3/$MEDIA_NAME"
for file in "$POSTGRES_FILE" "$POSTGRES_FILE.sha256" \
            "$PHOTO_FILE" "$PHOTO_FILE.sha256" \
            "$VOICE_FILE" "$VOICE_FILE.sha256" \
            "$L3_FILE" "$L3_FILE.sha256" "$LEDGER_FILE" "$LEDGER_CHECKSUM_FILE"; do
  if [[ ! -f "$file" || -L "$file" ]]; then
    echo "backup bundle is incomplete or contains a non-regular artifact" >&2
    exit 1
  fi
done
POSTGRES_SHA256="$(sha256sum "$POSTGRES_FILE" | awk '{ print $1 }')"
PHOTO_SHA256="$(sha256sum "$PHOTO_FILE" | awk '{ print $1 }')"
VOICE_SHA256="$(sha256sum "$VOICE_FILE" | awk '{ print $1 }')"
L3_SHA256="$(sha256sum "$L3_FILE" | awk '{ print $1 }')"
cat > "$BUNDLE_DIR/manifest.txt" <<MANIFEST
format=vow-backup-bundle-v5
snapshot_id=$SNAPSHOT_ID
snapshot_consistency=writer_quiesced
postgres_archive=postgres/$POSTGRES_NAME
postgres_sha256=$POSTGRES_SHA256
private_photo_archive=private-photo/$MEDIA_NAME
private_photo_sha256=$PHOTO_SHA256
private_voice_intro_archive=private-voice-intro/$MEDIA_NAME
private_voice_intro_sha256=$VOICE_SHA256
identity_l3_archive=identity-l3/$MEDIA_NAME
identity_l3_sha256=$L3_SHA256
privacy_ledger_archive=$LEDGER_ARCHIVE
privacy_ledger_sha256=$LEDGER_SHA256
privacy_ledger_watermark=$LEDGER_WATERMARK
privacy_ledger_event_count=$LEDGER_EVENT_COUNT
privacy_ledger_snapshot_sequence=$LEDGER_SNAPSHOT_SEQUENCE
MANIFEST
chmod 600 "$BUNDLE_DIR/manifest.txt"
MANIFEST_HMAC="$(node -e '
  const { createHmac } = require("node:crypto");
  const { readFileSync } = require("node:fs");
  process.stdout.write(createHmac("sha256", process.env.BACKUP_MANIFEST_HMAC_SECRET)
    .update(readFileSync(process.argv[1])).digest("hex"));
' "$BUNDLE_DIR/manifest.txt")"
if [[ ! "$MANIFEST_HMAC" =~ ^[[:xdigit:]]{64}$ ]]; then
  echo "backup manifest authentication could not be generated" >&2
  exit 1
fi
printf '%s\n' "$MANIFEST_HMAC" > "$BUNDLE_DIR/manifest.hmac"
chmod 600 "$BUNDLE_DIR/manifest.hmac"
(cd -- "$BUNDLE_DIR" && sha256sum manifest.txt manifest.hmac > manifest.sha256)
chmod 600 "$BUNDLE_DIR/manifest.sha256"
# Do not report a successful backup until encrypted artifacts, manifests and
# the new bundle directory entry have been flushed to the backing filesystem.
sync -f "$BUNDLE_DIR"
sync -f "$BACKUP_ROOT"
complete=1
trap - EXIT
printf 'Created encrypted Vow backup bundle under exclusive writer quiescence: %s\n' "$BUNDLE_DIR"
printf 'Snapshot ID: %s\n' "$SNAPSHOT_ID"
printf 'Privacy Ledger watermark: %s (events: %s)\n' "$LEDGER_WATERMARK" "$LEDGER_EVENT_COUNT"
printf 'All cooperative writers were drained and blocked while PostgreSQL, photo, voice, L3 and Ledger artifacts were captured; host-level writers that bypass admission remain outside this guarantee. Restore only into isolated staging and reconcile the privacy Ledger before any release.\n'

# Expire only old complete bundles with authenticated manifests and verified artifacts.
exec 8<> "$RETENTION_LOCK"
flock -x "$RETENTION_LOCK" env \
  BACKUP_BUNDLE_RETENTION_DAYS="${BACKUP_BUNDLE_RETENTION_DAYS:-30}" \
  BACKUP_MANIFEST_HMAC_SECRET="$BACKUP_MANIFEST_HMAC_SECRET" \
  node "$SCRIPT_DIR/expire-backup-bundles.mjs" "$BACKUP_ROOT" "$SNAPSHOT_ID"
