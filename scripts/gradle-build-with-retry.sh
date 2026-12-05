#!/usr/bin/env bash
set -Eeuo pipefail

if [[ "$#" -ne 1 || ! "$1" =~ ^[A-Za-z][A-Za-z0-9:._-]{0,63}$ ]]; then
  echo "Usage: gradle-build-with-retry.sh <Gradle task>" >&2
  exit 64
fi

task="$1"
retry_base="${VOW_GRADLE_RETRY_DELAY_SECONDS:-20}"
if [[ ! "$retry_base" =~ ^[0-9]+$ ]] || (( retry_base > 120 )); then
  echo "VOW_GRADLE_RETRY_DELAY_SECONDS must be an integer from 0 to 120" >&2
  exit 64
fi

log_root="${RUNNER_TEMP:-${TMPDIR:-/tmp}}"
log_file="$log_root/vow-gradle-${BASHPID}.log"
trap 'rm -f "$log_file"' EXIT

for attempt in 1 2 3; do
  : > "$log_file"
  if ./gradlew --init-script ../scripts/vow-gradle-maven-mirror.init.gradle "$task" --no-daemon 2>&1 | tee "$log_file"; then
    exit 0
  else
    status=$?
  fi

  # Retry only transient repository throttling/outages. Compilation, test,
  # configuration and other deterministic failures are returned immediately.
  if ! grep -Eiq 'Received status code (429|5[0-9]{2})|HTTP (429|5[0-9]{2})|Too Many Requests|Service Unavailable|Bad Gateway|Gateway Timeout' "$log_file"; then
    exit "$status"
  fi
  if (( attempt == 3 )); then
    exit "$status"
  fi
  sleep $(( retry_base * attempt ))
done

exit 1
