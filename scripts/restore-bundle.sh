#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
: "${BACKUP_BUNDLE_DIR:?Set BACKUP_BUNDLE_DIR to a coordinated backup bundle directory}"
: "${AGE_IDENTITY_FILE:?Set AGE_IDENTITY_FILE to the age private identity file}"
: "${RESTORE_DATABASE_URL:?Set RESTORE_DATABASE_URL to a dedicated isolated staging database}"
: "${RESTORE_CONFIRM_STAGING:?Explicit staging restore confirmation is required}"
: "${RESTORE_OWNER_ROLE:?Set RESTORE_OWNER_ROLE to the dedicated NOLOGIN owner role}"
: "${RESTORE_DESTINATION:?Set RESTORE_DESTINATION to a new isolated media directory}"
command -v sha256sum >/dev/null 2>&1 || { echo "sha256sum is required" >&2; exit 1; }
if [[ ! -d "$BACKUP_BUNDLE_DIR" || -L "$BACKUP_BUNDLE_DIR" ]]; then
  echo "backup bundle must be a real directory, not a symlink" >&2
  exit 1
fi
BUNDLE_DIR="$(cd -- "$BACKUP_BUNDLE_DIR" && pwd -P)"
for file in "$BUNDLE_DIR/manifest.txt" "$BUNDLE_DIR/manifest.sha256" "$AGE_IDENTITY_FILE"; do
  if [[ ! -f "$file" || -L "$file" ]]; then
    echo "bundle manifest and age identity must be regular non-symlink files" >&2
    exit 1
  fi
done
(cd -- "$BUNDLE_DIR" && sha256sum --check --status manifest.sha256) || {
  echo "backup bundle manifest checksum verification failed" >&2
  exit 1
}
mapfile -t manifest_lines < "$BUNDLE_DIR/manifest.txt"
LEDGER_ARCHIVE=""
LEDGER_SHA256=""
LEDGER_WATERMARK=""
LEDGER_EVENT_COUNT=""
if [[ "${#manifest_lines[@]}" -eq 11 && "${manifest_lines[0]}" == "format=vow-backup-bundle-v3" ]]; then
  SNAPSHOT_ID="${manifest_lines[1]#snapshot_id=}"
  SNAPSHOT_CONSISTENCY="${manifest_lines[2]#snapshot_consistency=}"
  POSTGRES_ARCHIVE="${manifest_lines[3]#postgres_archive=}"
  POSTGRES_SHA256="${manifest_lines[4]#postgres_sha256=}"
  MEDIA_ARCHIVE="${manifest_lines[5]#private_media_archive=}"
  MEDIA_SHA256="${manifest_lines[6]#private_media_sha256=}"
  LEDGER_ARCHIVE="${manifest_lines[7]#privacy_ledger_archive=}"
  LEDGER_SHA256="${manifest_lines[8]#privacy_ledger_sha256=}"
  LEDGER_WATERMARK="${manifest_lines[9]#privacy_ledger_watermark=}"
  LEDGER_EVENT_COUNT="${manifest_lines[10]#privacy_ledger_event_count=}"
  if [[ "${manifest_lines[2]}" != "snapshot_consistency=writer_quiesced" ||
        "${manifest_lines[7]}" != "privacy_ledger_archive=$LEDGER_ARCHIVE" ||
        ! "$LEDGER_ARCHIVE" =~ ^privacy-ledger/vow-privacy-ledger-[0-9TZ]+-seq-(0|[1-9][0-9]*)-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}\.ndjson\.age$ ||
        ! "$LEDGER_SHA256" =~ ^[[:xdigit:]]{64}$ ||
        ! "$LEDGER_WATERMARK" =~ ^(0|[1-9][0-9]*)$ ||
        ! "$LEDGER_EVENT_COUNT" =~ ^(0|[1-9][0-9]*)$ ||
        "$LEDGER_EVENT_COUNT" != "$LEDGER_WATERMARK" ]]; then
    echo "backup bundle consistency or Ledger export declaration is invalid" >&2
    exit 1
  fi
elif [[ "${#manifest_lines[@]}" -eq 7 && "${manifest_lines[0]}" == "format=vow-backup-bundle-v2" ]]; then
  SNAPSHOT_ID="${manifest_lines[1]#snapshot_id=}"
  SNAPSHOT_CONSISTENCY="${manifest_lines[2]#snapshot_consistency=}"
  POSTGRES_ARCHIVE="${manifest_lines[3]#postgres_archive=}"
  POSTGRES_SHA256="${manifest_lines[4]#postgres_sha256=}"
  MEDIA_ARCHIVE="${manifest_lines[5]#private_media_archive=}"
  MEDIA_SHA256="${manifest_lines[6]#private_media_sha256=}"
  if [[ "${manifest_lines[2]}" != "snapshot_consistency=best_effort_non_atomic" ]]; then
    echo "backup bundle consistency declaration is invalid" >&2
    exit 1
  fi
elif [[ "${#manifest_lines[@]}" -eq 6 && "${manifest_lines[0]}" == "format=vow-backup-bundle-v1" ]]; then
  # Legacy v1 bundles predate an explicit consistency declaration. Treat them
  # as unverified pairs and keep the restore target isolated.
  SNAPSHOT_ID="${manifest_lines[1]#snapshot_id=}"
  SNAPSHOT_CONSISTENCY="legacy_unverified"
  POSTGRES_ARCHIVE="${manifest_lines[2]#postgres_archive=}"
  POSTGRES_SHA256="${manifest_lines[3]#postgres_sha256=}"
  MEDIA_ARCHIVE="${manifest_lines[4]#private_media_archive=}"
  MEDIA_SHA256="${manifest_lines[5]#private_media_sha256=}"
else
  echo "backup bundle manifest format is invalid" >&2
  exit 1
fi
if [[ "${manifest_lines[0]}" == "format=vow-backup-bundle-v3" ]]; then
  : "${BACKUP_MANIFEST_HMAC_SECRET:?Set BACKUP_MANIFEST_HMAC_SECRET from the trusted restore secret store}"
  if [[ "${#BACKUP_MANIFEST_HMAC_SECRET}" -lt 32 ||
        ! -f "$BUNDLE_DIR/manifest.hmac" || -L "$BUNDLE_DIR/manifest.hmac" ]]; then
    echo "backup bundle manifest authentication material is missing or invalid" >&2
    exit 1
  fi
  if ! node -e '
    const { createHmac, timingSafeEqual } = require("node:crypto");
    const { readFileSync } = require("node:fs");
    const expected = createHmac("sha256", process.env.BACKUP_MANIFEST_HMAC_SECRET)
      .update(readFileSync(process.argv[1])).digest();
    const actualText = readFileSync(process.argv[2], "utf8").trim();
    if (!/^[a-f0-9]{64}$/i.test(actualText)) process.exit(1);
    const actual = Buffer.from(actualText, "hex");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) process.exit(1);
  ' "$BUNDLE_DIR/manifest.txt" "$BUNDLE_DIR/manifest.hmac"; then
    echo "backup bundle manifest authentication failed" >&2
    exit 1
  fi
fi
if [[ "${manifest_lines[1]}" != "snapshot_id=$SNAPSHOT_ID" ||
      ! "$SNAPSHOT_ID" =~ ^[A-Za-z0-9_-]{1,64}$ ||
      "$POSTGRES_ARCHIVE" != "postgres/vow-postgres-$SNAPSHOT_ID.dump.age" ||
      "$MEDIA_ARCHIVE" != "private-media/vow-private-media-$SNAPSHOT_ID.tar.age" ||
      ! "$POSTGRES_SHA256" =~ ^[[:xdigit:]]{64}$ ||
      ! "$MEDIA_SHA256" =~ ^[[:xdigit:]]{64}$ ]]; then
  echo "backup bundle manifest identity or artifact mapping is invalid" >&2
  exit 1
fi
POSTGRES_FILE="$BUNDLE_DIR/$POSTGRES_ARCHIVE"
MEDIA_FILE="$BUNDLE_DIR/$MEDIA_ARCHIVE"
for file in "$POSTGRES_FILE" "$POSTGRES_FILE.sha256" "$MEDIA_FILE" "$MEDIA_FILE.sha256"; do
  if [[ ! -f "$file" || -L "$file" ]]; then
    echo "backup bundle artifact is missing or is not a regular file" >&2
    exit 1
  fi
done
actual_postgres_sha256="$(sha256sum "$POSTGRES_FILE" | awk '{ print $1 }')"
actual_media_sha256="$(sha256sum "$MEDIA_FILE" | awk '{ print $1 }')"
if [[ "$actual_postgres_sha256" != "$POSTGRES_SHA256" || "$actual_media_sha256" != "$MEDIA_SHA256" ]]; then
  echo "backup bundle artifact checksum does not match its manifest" >&2
  exit 1
fi
if [[ -n "$LEDGER_ARCHIVE" ]]; then
  LEDGER_FILE="$BUNDLE_DIR/$LEDGER_ARCHIVE"
  LEDGER_CHECKSUM_FILE="$LEDGER_FILE.sha256"
  if [[ ! -f "$LEDGER_FILE" || -L "$LEDGER_FILE" ||
        ! -f "$LEDGER_CHECKSUM_FILE" || -L "$LEDGER_CHECKSUM_FILE" ]]; then
    echo "privacy Ledger archive or checksum is missing or not a regular file" >&2
    exit 1
  fi
  actual_ledger_sha256="$(sha256sum "$LEDGER_FILE" | awk '{ print $1 }')"
  if [[ "$actual_ledger_sha256" != "$LEDGER_SHA256" ]]; then
    echo "privacy Ledger archive checksum does not match its bundle manifest" >&2
    exit 1
  fi
  ledger_verification="$(
    PRIVACY_LEDGER_AGE_IDENTITY_FILE="$AGE_IDENTITY_FILE" \
      node "$SCRIPT_DIR/verify-privacy-ledger-export.mjs" "$LEDGER_FILE"
  )"
  mapfile -t verified_ledger_metadata < <(node -e '
    const result = JSON.parse(process.argv[1]);
    process.stdout.write([String(result.lastSequence), String(result.eventCount)].join("\n"));
  ' "$ledger_verification")
  if [[ "${#verified_ledger_metadata[@]}" -ne 2 ||
        "${verified_ledger_metadata[0]}" != "$LEDGER_WATERMARK" ||
        "${verified_ledger_metadata[1]}" != "$LEDGER_EVENT_COUNT" ]]; then
    echo "privacy Ledger export contents do not match the bundle watermark" >&2
    exit 1
  fi
fi
ARCHIVE_FILE="$POSTGRES_FILE" AGE_IDENTITY_FILE="$AGE_IDENTITY_FILE" \
  RESTORE_DATABASE_URL="$RESTORE_DATABASE_URL" \
  RESTORE_CONFIRM_STAGING="$RESTORE_CONFIRM_STAGING" \
  RESTORE_OWNER_ROLE="$RESTORE_OWNER_ROLE" \
  bash "$SCRIPT_DIR/restore-postgres.sh"
ARCHIVE_FILE="$MEDIA_FILE" AGE_IDENTITY_FILE="$AGE_IDENTITY_FILE" \
  RESTORE_DESTINATION="$RESTORE_DESTINATION" \
  bash "$SCRIPT_DIR/restore-private-media.sh"
printf 'Restored backup artifact pair %s (consistency: %s) into isolated staging targets.\n' "$SNAPSHOT_ID" "$SNAPSHOT_CONSISTENCY"
printf 'Host-level writers that bypass admission remain outside this guarantee. Keep both targets isolated until Ledger replay and media verification are complete.\n'
if [[ -n "$LEDGER_ARCHIVE" ]]; then
  printf 'Verified encrypted Privacy Ledger export: %s (watermark: %s, events: %s)\n' "$LEDGER_ARCHIVE" "$LEDGER_WATERMARK" "$LEDGER_EVENT_COUNT"
else
  printf 'Privacy Ledger export: missing from legacy bundle; obtain and verify a separate export before recovery.\n'
fi
