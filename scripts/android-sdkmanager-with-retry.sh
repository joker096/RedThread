#!/usr/bin/env bash
set -Eeuo pipefail

if [[ "$#" -lt 1 ]]; then
  echo "Usage: android-sdkmanager-with-retry.sh <sdkmanager arguments...>" >&2
  exit 64
fi

retry_base="${VOW_ANDROID_SDK_RETRY_DELAY_SECONDS:-20}"
if [[ ! "$retry_base" =~ ^[0-9]+$ ]] || (( retry_base > 120 )); then
  echo "VOW_ANDROID_SDK_RETRY_DELAY_SECONDS must be an integer from 0 to 120" >&2
  exit 64
fi

sdkmanager_bin="${ANDROID_SDKMANAGER_BIN:-sdkmanager}"
if ! command -v "$sdkmanager_bin" >/dev/null 2>&1; then
  echo "Android sdkmanager executable not found: $sdkmanager_bin" >&2
  exit 127
fi

log_root="${RUNNER_TEMP:-${TMPDIR:-/tmp}}"
log_file="$log_root/vow-android-sdkmanager-${BASHPID}.log"
trap 'rm -f "$log_file"' EXIT

for attempt in 1 2 3; do
  : > "$log_file"
  if "$sdkmanager_bin" "$@" 2>&1 | tee "$log_file"; then
    exit 0
  else
    status=$?
  fi

  # Retry only recognizable transient repository/network failures. Invalid
  # packages, license errors and other deterministic failures stop immediately.
  if ! grep -Eiq 'HTTP (429|5[0-9]{2})|status code (429|5[0-9]{2})|Too Many Requests|Service Unavailable|Bad Gateway|Gateway Timeout|Connection reset|Connection timed out|Read timed out|Temporary failure in name resolution|UnknownHostException' "$log_file"; then
    exit "$status"
  fi
  if (( attempt == 3 )); then
    exit "$status"
  fi
  sleep $(( retry_base * attempt ))
done

exit 1
