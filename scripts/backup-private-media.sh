#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

# Backup is a private-media reader and must hold the same admission lock
# for the entire archive operation. Direct/manual invocation without the helper
# is rejected; FD 9 must still refer to the configured lock inode and carry a
# shared or exclusive Linux flock. The helper checks the sticky marker while holding this lock.
: "${PRIVACY_RECOVERY_WRITER_LOCK_FILE:?Run through privacy-recovery-admission.sh writer}"
if [[ ! -e /proc/self/fd/9 || ! -r /proc/self/fdinfo/9 ]]; then
  echo "private-media backup requires the inherited admission lock on FD 9" >&2
  exit 1
fi
lock_real="$(realpath -e -- "$PRIVACY_RECOVERY_WRITER_LOCK_FILE")"
fd_real="$(readlink -f -- /proc/self/fd/9)"
if [[ "$fd_real" != "$lock_real" ]]; then
  echo "private-media backup admission descriptor does not match the configured lock inode" >&2
  exit 1
fi
if ! grep -Eq '^lock:[[:space:]]*[0-9]+:[[:space:]]+FLOCK[[:space:]]+ADVISORY[[:space:]]+(READ|WRITE)[[:space:]]' /proc/self/fdinfo/9; then
  echo "private-media backup requires a live shared or exclusive flock on FD 9" >&2
  exit 1
fi
if [[ -e "$PRIVACY_RECOVERY_WRITER_LOCK_FILE.maintenance" || -L "$PRIVACY_RECOVERY_WRITER_LOCK_FILE.maintenance" ]]; then
  if [[ "${PRIVACY_RECOVERY_ADMISSION_MODE:-}" != "snapshot" ]] ||
     ! grep -Eq '^lock:[[:space:]]*[0-9]+:[[:space:]]+FLOCK[[:space:]]+ADVISORY[[:space:]]+WRITE[[:space:]]' /proc/self/fdinfo/9; then
    echo "private-media backup admission is closed for privacy-recovery maintenance" >&2
    exit 75
  fi
fi
if [[ "${PRIVACY_RECOVERY_ADMISSION_MODE:-}" == "snapshot" ]] &&
   [[ ! -d "$PRIVACY_RECOVERY_WRITER_LOCK_FILE.maintenance" || -L "$PRIVACY_RECOVERY_WRITER_LOCK_FILE.maintenance" ]]; then
  echo "private-media backup requires the active exclusive snapshot marker" >&2
  exit 75
fi

: "${PRIVATE_MEDIA_DIR:?Set PRIVATE_MEDIA_DIR to the mounted private media directory}"
: "${BACKUP_AGE_RECIPIENT:?Set BACKUP_AGE_RECIPIENT to an age public recipient; plaintext backups are disabled}"
command -v tar >/dev/null 2>&1 || { echo "tar is required" >&2; exit 1; }
command -v age >/dev/null 2>&1 || { echo "age is required" >&2; exit 1; }
command -v mountpoint >/dev/null 2>&1 || { echo "mountpoint is required to verify private media storage" >&2; exit 1; }

if [[ ! -d "$PRIVATE_MEDIA_DIR" || -L "$PRIVATE_MEDIA_DIR" ]]; then
  echo "private media root must be a real directory, not a symlink" >&2
  exit 1
fi
MEDIA_ROOT="$(cd -- "$PRIVATE_MEDIA_DIR" && pwd -P)"
if ! mountpoint -q -- "$MEDIA_ROOT"; then
  echo "private media root must be an actual mounted volume" >&2
  exit 1
fi
if find "$MEDIA_ROOT" -type l -print -quit | grep -q .; then
  echo "private media contains symlinks; refusing an ambiguous backup" >&2
  exit 1
fi

if find "$MEDIA_ROOT" ! -type d ! -type f -print -quit | grep -q .; then
  echo "private media contains special filesystem entries; refusing an unsafe backup" >&2
  exit 1
fi

if find "$MEDIA_ROOT" -type f -links +1 -print -quit | grep -q .; then
  echo "private media contains hardlinked files; refusing an ambiguous backup" >&2
  exit 1
fi

BACKUP_DIR="${BACKUP_DIR:-./backups/private-media}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"
if ! [[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]]; then
  echo "BACKUP_RETENTION_DAYS must be a non-negative integer" >&2
  exit 1
fi
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
BACKUP_ROOT="$(cd -- "$BACKUP_DIR" && pwd -P)"
case "$BACKUP_ROOT/" in
  "$MEDIA_ROOT/"*) echo "backup directory must not be inside the private media root" >&2; exit 1 ;;
esac
case "$MEDIA_ROOT/" in
  "$BACKUP_ROOT/"*) echo "private media root must not be inside the backup directory" >&2; exit 1 ;;
esac

timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
snapshot_id="${BACKUP_SNAPSHOT_ID:-$timestamp}"
if ! [[ "$snapshot_id" =~ ^[A-Za-z0-9_-]{1,64}$ ]]; then
  echo "BACKUP_SNAPSHOT_ID must contain 1-64 ASCII letters, digits, underscores or hyphens" >&2
  exit 1
fi
backup_file="$BACKUP_ROOT/vow-private-media-$snapshot_id.tar.age"
temporary_file="$backup_file.tmp"
if [[ -e "$backup_file" || -L "$backup_file" || -e "$backup_file.sha256" || -L "$backup_file.sha256" ]]; then
  echo "refusing to overwrite an existing private-media backup snapshot" >&2
  exit 1
fi
trap 'rm -f -- "$temporary_file"' EXIT

# Stream archive bytes directly into age. No plaintext archive is written to disk.
tar --create --file=- --directory="$MEDIA_ROOT" --one-file-system --numeric-owner --xattrs --acls . \
  | age --encrypt --recipient "$BACKUP_AGE_RECIPIENT" --output "$temporary_file"
chmod 600 "$temporary_file"
mv -- "$temporary_file" "$backup_file"
(cd -- "$BACKUP_DIR" && sha256sum "$(basename "$backup_file")" > "$(basename "$backup_file").sha256")
chmod 600 "$backup_file.sha256"
sync -f "$backup_file"
sync -f "$backup_file.sha256"
sync -f "$BACKUP_ROOT"
mapfile -d '' expired_artifacts < <(
  find "$BACKUP_ROOT" -maxdepth 1 -type f -name 'vow-private-media-*.tar.age*' -mtime "+$RETENTION_DAYS" -print0
)
# Validate the entire expiry set before unlinking anything. Removing one name
# from a hardlinked archive would leave private backup bytes reachable elsewhere.
for artifact in "${expired_artifacts[@]}"; do
  if [[ ! -f "$artifact" || -L "$artifact" ]] || [[ "$(stat -c '%h' -- "$artifact")" != "1" ]]; then
    echo "refusing to expire a non-regular or hardlinked backup artifact" >&2
    exit 1
  fi
done
if (("${#expired_artifacts[@]}" > 0)); then
  for artifact in "${expired_artifacts[@]}"; do rm -f -- "$artifact"; done
  sync -f "$BACKUP_ROOT"
fi

printf 'Created encrypted private-media backup: %s\n' "$backup_file"
printf 'Verify its checksum and perform a restore drill before relying on it.\n'
