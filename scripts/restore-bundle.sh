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
command -v flock >/dev/null 2>&1 || { echo "flock is required to coordinate backup restore and retention" >&2; exit 1; }
if [[ ! -d "$BACKUP_BUNDLE_DIR" || -L "$BACKUP_BUNDLE_DIR" ]]; then
  echo "backup bundle must be a real directory, not a symlink" >&2
  exit 1
fi
BUNDLE_DIR="$(cd -- "$BACKUP_BUNDLE_DIR" && pwd -P)"
# Hold a shared lease from before manifest validation until all restore inputs
# have been copied into private staging. Retention takes the same lock exclusively.
RETENTION_LOCK="$(dirname -- "$BUNDLE_DIR")/.bundle-retention.lock"
if [[ ! -f "$RETENTION_LOCK" || -L "$RETENTION_LOCK" || "$(stat -c '%h' -- "$RETENTION_LOCK")" != "1" ]]; then
  echo "backup bundle retention lock is missing or unsafe; refusing concurrent restore/retention" >&2
  exit 1
fi
exec 8<> "$RETENTION_LOCK"
flock -s 8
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
parsed_manifest_sha256="$(printf '%s\n' "${manifest_lines[@]}" | sha256sum | awk '{ print $1 }')"
file_manifest_sha256="$(sha256sum "$BUNDLE_DIR/manifest.txt" | awk '{ print $1 }')"
if [[ "$parsed_manifest_sha256" != "$file_manifest_sha256" ]]; then
  echo "backup bundle manifest changed while being parsed" >&2
  exit 1
fi
FORMAT="${manifest_lines[0]:-}"
LEDGER_ARCHIVE=""
LEDGER_SHA256=""
LEDGER_WATERMARK=""
LEDGER_EVENT_COUNT=""
LEDGER_SNAPSHOT_SEQUENCE=""
MEDIA_ARCHIVE=""
MEDIA_SHA256=""
PHOTO_ARCHIVE=""
PHOTO_SHA256=""
VOICE_ARCHIVE=""
VOICE_SHA256=""
L3_ARCHIVE=""
L3_SHA256=""
case "$FORMAT" in
  format=vow-backup-bundle-v5|format=vow-backup-bundle-v4)
    expected_lines=15
    if [[ "$FORMAT" == "format=vow-backup-bundle-v5" ]]; then expected_lines=16; fi
    if [[ "${#manifest_lines[@]}" -ne "$expected_lines" ]]; then
      echo "backup bundle manifest line count is invalid" >&2
      exit 1
    fi
    SNAPSHOT_ID="${manifest_lines[1]#snapshot_id=}"
    SNAPSHOT_CONSISTENCY="${manifest_lines[2]#snapshot_consistency=}"
    POSTGRES_ARCHIVE="${manifest_lines[3]#postgres_archive=}"
    POSTGRES_SHA256="${manifest_lines[4]#postgres_sha256=}"
    PHOTO_ARCHIVE="${manifest_lines[5]#private_photo_archive=}"
    PHOTO_SHA256="${manifest_lines[6]#private_photo_sha256=}"
    VOICE_ARCHIVE="${manifest_lines[7]#private_voice_intro_archive=}"
    VOICE_SHA256="${manifest_lines[8]#private_voice_intro_sha256=}"
    L3_ARCHIVE="${manifest_lines[9]#identity_l3_archive=}"
    L3_SHA256="${manifest_lines[10]#identity_l3_sha256=}"
    LEDGER_ARCHIVE="${manifest_lines[11]#privacy_ledger_archive=}"
    LEDGER_SHA256="${manifest_lines[12]#privacy_ledger_sha256=}"
    LEDGER_WATERMARK="${manifest_lines[13]#privacy_ledger_watermark=}"
    LEDGER_EVENT_COUNT="${manifest_lines[14]#privacy_ledger_event_count=}"
    if [[ "$FORMAT" == "format=vow-backup-bundle-v5" ]]; then
      LEDGER_SNAPSHOT_SEQUENCE="${manifest_lines[15]#privacy_ledger_snapshot_sequence=}"
    fi
    if [[ "${manifest_lines[2]}" != "snapshot_consistency=writer_quiesced" ||
          "${manifest_lines[5]}" != "private_photo_archive=$PHOTO_ARCHIVE" ||
          "${manifest_lines[7]}" != "private_voice_intro_archive=$VOICE_ARCHIVE" ||
          "${manifest_lines[9]}" != "identity_l3_archive=$L3_ARCHIVE" ||
          "${manifest_lines[11]}" != "privacy_ledger_archive=$LEDGER_ARCHIVE" ||
          "$PHOTO_ARCHIVE" != "private-photo/vow-private-media-$SNAPSHOT_ID.tar.age" ||
          "$VOICE_ARCHIVE" != "private-voice-intro/vow-private-media-$SNAPSHOT_ID.tar.age" ||
          "$L3_ARCHIVE" != "identity-l3/vow-private-media-$SNAPSHOT_ID.tar.age" ||
          ! "$PHOTO_SHA256" =~ ^[[:xdigit:]]{64}$ ||
          ! "$VOICE_SHA256" =~ ^[[:xdigit:]]{64}$ ||
          ! "$L3_SHA256" =~ ^[[:xdigit:]]{64}$ ||
          ! "$LEDGER_ARCHIVE" =~ ^privacy-ledger/vow-privacy-ledger-[0-9TZ]+-seq-(0|[1-9][0-9]*)-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}\.ndjson\.age$ ||
          ! "$LEDGER_SHA256" =~ ^[[:xdigit:]]{64}$ ||
          ! "$LEDGER_WATERMARK" =~ ^(0|[1-9][0-9]*)$ ||
          ! "$LEDGER_EVENT_COUNT" =~ ^(0|[1-9][0-9]*)$ ||
          "$LEDGER_EVENT_COUNT" != "$LEDGER_WATERMARK" ||
          ( "$FORMAT" == "format=vow-backup-bundle-v5" &&
            ( ! "$LEDGER_SNAPSHOT_SEQUENCE" =~ ^(0|[1-9][0-9]*)$ ||
              "$LEDGER_SNAPSHOT_SEQUENCE" -gt "$LEDGER_WATERMARK" ) ) ]]; then
      echo "backup bundle multi-volume manifest declaration is invalid" >&2
      exit 1
    fi
    ;;
  format=vow-backup-bundle-v3)
    if [[ "${#manifest_lines[@]}" -ne 11 ]]; then
      echo "backup bundle v3 manifest line count is invalid" >&2
      exit 1
    fi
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
    ;;
  format=vow-backup-bundle-v2)
    if [[ "${#manifest_lines[@]}" -ne 7 ]]; then
      echo "backup bundle v2 manifest line count is invalid" >&2
      exit 1
    fi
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
    ;;
  format=vow-backup-bundle-v1)
    if [[ "${#manifest_lines[@]}" -ne 6 ]]; then
      echo "backup bundle v1 manifest line count is invalid" >&2
      exit 1
    fi
    SNAPSHOT_ID="${manifest_lines[1]#snapshot_id=}"
    SNAPSHOT_CONSISTENCY="legacy_unverified"
    POSTGRES_ARCHIVE="${manifest_lines[2]#postgres_archive=}"
    POSTGRES_SHA256="${manifest_lines[3]#postgres_sha256=}"
    MEDIA_ARCHIVE="${manifest_lines[4]#private_media_archive=}"
    MEDIA_SHA256="${manifest_lines[5]#private_media_sha256=}"
    ;;
  *)
    echo "backup bundle manifest format is invalid" >&2
    exit 1
    ;;
esac

if [[ "$FORMAT" == "format=vow-backup-bundle-v3" || "$FORMAT" == "format=vow-backup-bundle-v4" || "$FORMAT" == "format=vow-backup-bundle-v5" ]]; then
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
  MANIFEST_SHA256="$(sha256sum "$BUNDLE_DIR/manifest.txt" | awk '{ print $1 }')"
fi

if [[ "${manifest_lines[1]}" != "snapshot_id=$SNAPSHOT_ID" ||
      ! "$SNAPSHOT_ID" =~ ^[A-Za-z0-9_-]{1,64}$ ||
      "$POSTGRES_ARCHIVE" != "postgres/vow-postgres-$SNAPSHOT_ID.dump.age" ||
      ! "$POSTGRES_SHA256" =~ ^[[:xdigit:]]{64}$ ]]; then
  echo "backup bundle manifest identity or PostgreSQL mapping is invalid" >&2
  exit 1
fi
if [[ "$FORMAT" == "format=vow-backup-bundle-v4" || "$FORMAT" == "format=vow-backup-bundle-v5" ]]; then
  for directory in postgres private-photo private-voice-intro identity-l3 privacy-ledger; do
    if [[ ! -d "$BUNDLE_DIR/$directory" || -L "$BUNDLE_DIR/$directory" ]]; then
      echo "backup bundle artifact directory is missing or is not a real directory: $directory" >&2
      exit 1
    fi
  done
else
  for directory in postgres private-media; do
    if [[ ! -d "$BUNDLE_DIR/$directory" || -L "$BUNDLE_DIR/$directory" ]]; then
      echo "backup bundle artifact directory is missing or is not a real directory: $directory" >&2
      exit 1
    fi
  done
  if [[ -n "$LEDGER_ARCHIVE" && ( ! -d "$BUNDLE_DIR/privacy-ledger" || -L "$BUNDLE_DIR/privacy-ledger" ) ]]; then
    echo "privacy Ledger artifact directory is missing or is not a real directory" >&2
    exit 1
  fi
fi
POSTGRES_FILE="$BUNDLE_DIR/$POSTGRES_ARCHIVE"
if [[ ! -f "$POSTGRES_FILE" || -L "$POSTGRES_FILE" ||
      ! -f "$POSTGRES_FILE.sha256" || -L "$POSTGRES_FILE.sha256" ]]; then
  echo "backup bundle PostgreSQL artifact is missing or is not a regular file" >&2
  exit 1
fi
actual_postgres_sha256="$(sha256sum "$POSTGRES_FILE" | awk '{ print $1 }')"
if [[ "$actual_postgres_sha256" != "$POSTGRES_SHA256" ]]; then
  echo "backup bundle PostgreSQL checksum does not match its manifest" >&2
  exit 1
fi

if [[ "$FORMAT" == "format=vow-backup-bundle-v4" || "$FORMAT" == "format=vow-backup-bundle-v5" ]]; then
  declare -a media_archives=("$PHOTO_ARCHIVE" "$VOICE_ARCHIVE" "$L3_ARCHIVE")
  declare -a media_checksums=("$PHOTO_SHA256" "$VOICE_SHA256" "$L3_SHA256")
  for index in "${!media_archives[@]}"; do
    archive="${media_archives[$index]}"
    expected="${media_checksums[$index]}"
    file="$BUNDLE_DIR/$archive"
    if [[ ! -f "$file" || -L "$file" || ! -f "$file.sha256" || -L "$file.sha256" ]]; then
      echo "private-media bundle artifact is missing or is not a regular file" >&2
      exit 1
    fi
    actual="$(sha256sum "$file" | awk '{ print $1 }')"
    if [[ "$actual" != "$expected" ]]; then
      echo "private-media bundle artifact checksum does not match its manifest" >&2
      exit 1
    fi
  done
else
  if [[ "$MEDIA_ARCHIVE" != "private-media/vow-private-media-$SNAPSHOT_ID.tar.age" ||
        ! "$MEDIA_SHA256" =~ ^[[:xdigit:]]{64}$ ]]; then
    echo "backup bundle media artifact mapping is invalid" >&2
    exit 1
  fi
  MEDIA_FILE="$BUNDLE_DIR/$MEDIA_ARCHIVE"
  if [[ ! -f "$MEDIA_FILE" || -L "$MEDIA_FILE" ||
        ! -f "$MEDIA_FILE.sha256" || -L "$MEDIA_FILE.sha256" ]]; then
    echo "backup bundle media artifact is missing or is not a regular file" >&2
    exit 1
  fi
  actual_media_sha256="$(sha256sum "$MEDIA_FILE" | awk '{ print $1 }')"
  if [[ "$actual_media_sha256" != "$MEDIA_SHA256" ]]; then
    echo "backup bundle artifact checksum does not match its manifest" >&2
    exit 1
  fi
fi

if [[ -n "$LEDGER_ARCHIVE" ]]; then
  if [[ "$FORMAT" == "format=vow-backup-bundle-v4" || "$FORMAT" == "format=vow-backup-bundle-v5" ]]; then
    if [[ "$LEDGER_ARCHIVE" != "privacy-ledger/vow-privacy-ledger-"*".ndjson.age" ]]; then
      echo "privacy Ledger archive mapping is invalid" >&2
      exit 1
    fi
  fi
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

# Validate the restore destination before any database mutation. The v4 root
# contains three independently restored volume directories and one global gate.
destination_parent="$(dirname -- "$RESTORE_DESTINATION")"
destination_name="$(basename -- "$RESTORE_DESTINATION")"
if [[ "$destination_name" == "." || "$destination_name" == "/" || -z "$destination_name" ||
      ! -d "$destination_parent" || -L "$destination_parent" ]]; then
  echo "restore destination parent must be an existing real directory" >&2
  exit 1
fi
destination_parent="$(cd -- "$destination_parent" && pwd -P)"
RESTORE_DESTINATION="$destination_parent/$destination_name"
if [[ -e "$RESTORE_DESTINATION" || -L "$RESTORE_DESTINATION" ]]; then
  echo "restore destination must not already exist" >&2
  exit 1
fi

ARCHIVE_FILE="$POSTGRES_FILE" AGE_IDENTITY_FILE="$AGE_IDENTITY_FILE" \
  RESTORE_EXPECTED_ARCHIVE_SHA256="$POSTGRES_SHA256" \
  RESTORE_DATABASE_URL="$RESTORE_DATABASE_URL" \
  RESTORE_CONFIRM_STAGING="$RESTORE_CONFIRM_STAGING" \
  RESTORE_OWNER_ROLE="$RESTORE_OWNER_ROLE" \
  bash "$SCRIPT_DIR/restore-postgres.sh"

if [[ "$FORMAT" == "format=vow-backup-bundle-v4" || "$FORMAT" == "format=vow-backup-bundle-v5" ]]; then
  media_staging_temp=""
  media_root_created=0
  media_restore_complete=0
  cleanup_media_root() {
    status=$?
    if [[ -n "$media_staging_temp" && -d "$media_staging_temp" ]]; then
      rm -rf -- "$media_staging_temp"
    fi
    if [[ "$media_restore_complete" -ne 1 && "$media_root_created" -eq 1 ]]; then
      rm -rf -- "$RESTORE_DESTINATION"
    fi
    return "$status"
  }
  trap cleanup_media_root EXIT
  media_staging_temp="$(mktemp -d "$destination_parent/.$destination_name.restore.XXXXXX")"
  chmod 700 -- "$media_staging_temp"
  : > "$media_staging_temp/.vow-restore-pending"
  chmod 600 -- "$media_staging_temp/.vow-restore-pending"
  mv -T -- "$media_staging_temp" "$RESTORE_DESTINATION"
  media_staging_temp=""
  media_root_created=1
  restore_volume() {
    local archive_file="$1"
    local expected_digest="$2"
    local destination="$3"
    ARCHIVE_FILE="$archive_file" AGE_IDENTITY_FILE="$AGE_IDENTITY_FILE" \
      RESTORE_EXPECTED_ARCHIVE_SHA256="$expected_digest" \
      RESTORE_DESTINATION="$destination" bash "$SCRIPT_DIR/restore-private-media.sh"
    # The bundle root owns the single activation marker. Per-volume markers
    # are only for standalone restores and would be misclassified as orphan
    # objects by the physical inventory once the three volumes are assembled.
    if [[ ! -f "$destination/.vow-restore-pending" || -L "$destination/.vow-restore-pending" ]]; then
      echo "restored media volume is missing its pending marker" >&2
      return 1
    fi
    rm -- "$destination/.vow-restore-pending"
    sync -f "$destination"
  }
  restore_volume "$BUNDLE_DIR/$PHOTO_ARCHIVE" "$PHOTO_SHA256" "$RESTORE_DESTINATION/private-photo"
  restore_volume "$BUNDLE_DIR/$VOICE_ARCHIVE" "$VOICE_SHA256" "$RESTORE_DESTINATION/private-voice-intro"
  restore_volume "$BUNDLE_DIR/$L3_ARCHIVE" "$L3_SHA256" "$RESTORE_DESTINATION/identity-l3"
  media_restore_complete=1
  trap - EXIT
else
  ARCHIVE_FILE="$MEDIA_FILE" AGE_IDENTITY_FILE="$AGE_IDENTITY_FILE" \
    RESTORE_EXPECTED_ARCHIVE_SHA256="$MEDIA_SHA256" \
    RESTORE_DESTINATION="$RESTORE_DESTINATION" \
    bash "$SCRIPT_DIR/restore-private-media.sh"
fi


if [[ "$FORMAT" == "format=vow-backup-bundle-v5" ]]; then
  current_manifest_sha256="$(sha256sum "$BUNDLE_DIR/manifest.txt" | awk '{ print $1 }')"
  if [[ "$current_manifest_sha256" != "$MANIFEST_SHA256" ]]; then
    echo "backup bundle manifest changed during restore" >&2
    exit 1
  fi
  psql --dbname="$RESTORE_DATABASE_URL" -X -v ON_ERROR_STOP=1 \
    -v owner_role="$RESTORE_OWNER_ROLE" \
    -v snapshot_id="$SNAPSHOT_ID" \
    -v manifest_sha256="$MANIFEST_SHA256" \
    -v ledger_archive_sha256="$LEDGER_SHA256" \
    -v snapshot_sequence="$LEDGER_SNAPSHOT_SEQUENCE" \
    -v through_sequence="$LEDGER_WATERMARK" \
    -v event_count="$LEDGER_EVENT_COUNT" \
    -f "$SCRIPT_DIR/record-privacy-recovery-restore-bundle.sql"
fi

if [[ "$FORMAT" == "format=vow-backup-bundle-v4" || "$FORMAT" == "format=vow-backup-bundle-v5" ]]; then
  printf 'Restored PostgreSQL plus photo, voice and L3 media volumes for bundle %s (consistency: %s) into isolated staging targets.\n' "$SNAPSHOT_ID" "$SNAPSHOT_CONSISTENCY"
else
  printf 'Restored backup artifact pair %s (consistency: %s) into isolated staging targets.\n' "$SNAPSHOT_ID" "$SNAPSHOT_CONSISTENCY"
fi
printf 'Host-level writers that bypass admission remain outside this guarantee. Keep all targets isolated until Ledger replay and media verification are complete.\n'
if [[ -n "$LEDGER_ARCHIVE" ]]; then
  printf 'Verified encrypted Privacy Ledger export: %s (watermark: %s, events: %s)\n' "$LEDGER_ARCHIVE" "$LEDGER_WATERMARK" "$LEDGER_EVENT_COUNT"
else
  printf 'Privacy Ledger export: missing from legacy bundle; obtain and verify a separate export before recovery.\n'
fi
