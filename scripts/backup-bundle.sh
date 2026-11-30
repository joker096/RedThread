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
: "${DATABASE_URL:?Set DATABASE_URL through your deployment secret manager}"
: "${PRIVATE_MEDIA_DIR:?Set PRIVATE_MEDIA_DIR to the mounted private media directory}"
: "${BACKUP_AGE_RECIPIENT:?Set BACKUP_AGE_RECIPIENT to an age public recipient}"
: "${PRIVACY_RECOVERY_LEDGER_URL:?Set PRIVACY_RECOVERY_LEDGER_URL to the HTTPS off-host Ledger origin}"
: "${PRIVACY_RECOVERY_LEDGER_HMAC_SECRET:?Set PRIVACY_RECOVERY_LEDGER_HMAC_SECRET in the trusted backup runner}"
: "${PRIVACY_LEDGER_AGE_RECIPIENT:?Set PRIVACY_LEDGER_AGE_RECIPIENT to an age recipient for the Ledger export}"
: "${BACKUP_MANIFEST_HMAC_SECRET:?Set BACKUP_MANIFEST_HMAC_SECRET in the trusted backup runner}"
if [[ "${#BACKUP_MANIFEST_HMAC_SECRET}" -lt 32 ]]; then
  echo "backup manifest HMAC secret must contain at least 32 characters" >&2
  exit 1
fi
BACKUP_ROOT="${BACKUP_DIR:-./backups/bundles}"
SNAPSHOT_ID="${BACKUP_SNAPSHOT_ID:-$(date -u +%Y%m%dT%H%M%SZ)_$$}"
if ! [[ "$SNAPSHOT_ID" =~ ^[A-Za-z0-9_-]{1,64}$ ]]; then
  echo "BACKUP_SNAPSHOT_ID must contain 1-64 ASCII letters, digits, underscores or hyphens" >&2
  exit 1
fi
mkdir -p -- "$BACKUP_ROOT"
chmod 700 -- "$BACKUP_ROOT"
BACKUP_ROOT="$(cd -- "$BACKUP_ROOT" && pwd -P)"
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
BACKUP_DIR="$BUNDLE_DIR/private-media" BACKUP_SNAPSHOT_ID="$SNAPSHOT_ID" bash "$SCRIPT_DIR/backup-private-media.sh"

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
  exit 1
fi
LEDGER_EXPORT_PATH="${ledger_metadata[0]}"
LEDGER_SHA256="${ledger_metadata[1]}"
LEDGER_WATERMARK="${ledger_metadata[2]}"
LEDGER_EVENT_COUNT="${ledger_metadata[3]}"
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
      "$LEDGER_EVENT_COUNT" != "$LEDGER_WATERMARK" ]]; then
  echo "privacy Ledger export artifact or watermark metadata is invalid" >&2
  exit 1
fi
ACTUAL_LEDGER_SHA256="$(sha256sum "$LEDGER_FILE" | awk '{ print $1 }')"
if [[ "$ACTUAL_LEDGER_SHA256" != "$LEDGER_SHA256" ]]; then
  echo "privacy Ledger export checksum changed after creation" >&2
  exit 1
fi

POSTGRES_NAME="vow-postgres-$SNAPSHOT_ID.dump.age"
MEDIA_NAME="vow-private-media-$SNAPSHOT_ID.tar.age"
POSTGRES_FILE="$BUNDLE_DIR/postgres/$POSTGRES_NAME"
MEDIA_FILE="$BUNDLE_DIR/private-media/$MEDIA_NAME"
for file in "$POSTGRES_FILE" "$POSTGRES_FILE.sha256" "$MEDIA_FILE" "$MEDIA_FILE.sha256" "$LEDGER_FILE" "$LEDGER_CHECKSUM_FILE"; do
  if [[ ! -f "$file" || -L "$file" ]]; then
    echo "backup bundle is incomplete or contains a non-regular artifact" >&2
    exit 1
  fi
done
POSTGRES_SHA256="$(sha256sum "$POSTGRES_FILE" | awk '{ print $1 }')"
MEDIA_SHA256="$(sha256sum "$MEDIA_FILE" | awk '{ print $1 }')"
cat > "$BUNDLE_DIR/manifest.txt" <<MANIFEST
format=vow-backup-bundle-v3
snapshot_id=$SNAPSHOT_ID
snapshot_consistency=writer_quiesced
postgres_archive=postgres/$POSTGRES_NAME
postgres_sha256=$POSTGRES_SHA256
private_media_archive=private-media/$MEDIA_NAME
private_media_sha256=$MEDIA_SHA256
privacy_ledger_archive=$LEDGER_ARCHIVE
privacy_ledger_sha256=$LEDGER_SHA256
privacy_ledger_watermark=$LEDGER_WATERMARK
privacy_ledger_event_count=$LEDGER_EVENT_COUNT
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
printf '%s\\n' "$MANIFEST_HMAC" > "$BUNDLE_DIR/manifest.hmac"
chmod 600 "$BUNDLE_DIR/manifest.hmac"
(cd -- "$BUNDLE_DIR" && sha256sum manifest.txt manifest.hmac > manifest.sha256)
chmod 600 "$BUNDLE_DIR/manifest.sha256"
complete=1
trap - EXIT
printf 'Created encrypted Vow backup bundle under exclusive writer quiescence: %s\n' "$BUNDLE_DIR"
printf 'Snapshot ID: %s\n' "$SNAPSHOT_ID"
printf 'Privacy Ledger watermark: %s (events: %s)\n' "$LEDGER_WATERMARK" "$LEDGER_EVENT_COUNT"
printf 'All cooperative writers were drained and blocked for both captures; host-level writers that bypass admission remain outside this guarantee. Restore only into isolated staging and reconcile the privacy Ledger before any release.\n'
