#!/usr/bin/env bash
set -Eeuo pipefail

LOG_FILE="android-emulator-logcat.txt"
capture_logcat() {
  adb logcat -d -t 5000 > "$LOG_FILE" 2>/dev/null || true
  # Keep a visual artifact alongside logcat so a foreground Activity with a
  # blank WebView cannot be mistaken for a successfully rendered application.
  adb exec-out screencap -p > android-emulator-screen.png 2>/dev/null || true
}
finish() {
  local status=$?
  trap - EXIT
  capture_logcat
  if [[ "$status" -ne 0 ]]; then
    echo "Android smoke test failed (exit $status); collecting device diagnostics." >&2
    adb devices -l >&2 || true
    adb shell getprop sys.boot_completed >&2 || true
    adb shell service check package >&2 || true
    adb shell service check activity >&2 || true
    tail -n 180 "$LOG_FILE" >&2 || true
  fi
  exit "$status"
}
trap finish EXIT

adb wait-for-device

# Retry transient ADB transport failures. Real command failures still fail after
# bounded retries and are reported with the command and its output.
adb_call() {
  local attempt output status
  for attempt in 1 2 3; do
    if output="$(adb "$@" 2>&1)"; then
      [[ -z "$output" ]] || printf '%s\n' "$output"
      return 0
    else
      status=$?
      printf 'ADB attempt %s/3 failed: adb %s (exit %s): %s\n' "$attempt" "$*" "$status" "$output" >&2
      adb reconnect offline >/dev/null 2>&1 || true
      sleep 3
      adb wait-for-device || true
    fi
  done
  return "$status"
}

# Android can report sys.boot_completed before PackageManager is available.
package_ready=0
for attempt in $(seq 1 120); do
  package_service="$(adb shell service check package 2>&1 || true)"
  activity_service="$(adb shell service check activity 2>&1 || true)"
  package_list="$(adb shell cmd package list packages 2>&1 || true)"
  if grep -q "Service package: found" <<< "$package_service" \
    && grep -q "Service activity: found" <<< "$activity_service" \
    && grep -q "^package:" <<< "$package_list"; then
    package_ready=1
    break
  fi
  sleep 5
done

if [[ "$package_ready" -ne 1 ]]; then
  echo "Android system services did not become ready after emulator boot" >&2
  exit 1
fi

APK="android/app/build/outputs/apk/debug/app-debug.apk"
test -s "$APK"
echo "Installing Vow APK"
adb_call install -r "$APK"

# Installing the package can briefly overload PackageManager on cold AVD boots.
app_package_ready=0
for attempt in $(seq 1 30); do
  package_path="$(adb shell cmd package path com.vow.app 2>&1 || true)"
  if grep -q "^package:" <<< "$package_path"; then
    app_package_ready=1
    break
  fi
  sleep 2
done
if [[ "$app_package_ready" -ne 1 ]]; then
  echo "PackageManager did not return the installed Vow package path" >&2
  exit 1
fi

echo "Granting and verifying microphone permission"
adb_call shell pm grant com.vow.app android.permission.RECORD_AUDIO
# Android 15's package shell does not expose the old check-permission subcommand.
# Verify the runtime grant from PackageManager's package dump instead.
package_dump="$(adb_call shell dumpsys package com.vow.app)"
if ! grep -Fq 'android.permission.RECORD_AUDIO: granted=true' <<< "$package_dump"; then
  echo "RECORD_AUDIO runtime permission was not granted" >&2
  grep -F 'android.permission.RECORD_AUDIO' <<< "$package_dump" >&2 || true
  exit 1
fi
echo "RECORD_AUDIO permission: granted"
appops_state="$(adb_call shell appops get com.vow.app RECORD_AUDIO)"
printf '%s\n' "$appops_state"
# Android may report "foreground" rather than "allow" for a granted runtime
# microphone permission. Foreground is the expected privacy-preserving mode.
if ! grep -Eq 'RECORD_AUDIO: (allow|foreground)([[:space:];]|$)' <<< "$appops_state"; then
  echo "RECORD_AUDIO app-op is neither allow nor foreground" >&2
  exit 1
fi

# Resolve and launch the app directly; monkey unnecessarily stresses low-resource CI emulators.
launcher_activity="$(adb_call shell cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER com.vow.app | tr -d '\r' | tail -n 1)"
if [[ "$launcher_activity" != *"/"* ]]; then
  echo "Unable to resolve Vow launcher activity: $launcher_activity" >&2
  exit 1
fi
echo "Launching Vow activity: $launcher_activity"
# Do not use am start -W here: on resource-constrained API 35 emulators its
# fixed wait can expire while system_server is still scheduling the launch.
# Start asynchronously, then verify the actual foreground activity with a
# bounded poll. This avoids treating a slow launch as an app failure.
launch_result="$(adb_call shell am start -n "$launcher_activity")"
printf '%s\n' "$launch_result"
grep -q "Starting:" <<< "$launch_result"

activity_ready=0
for attempt in $(seq 1 45); do
  activity_state="$(adb shell dumpsys activity activities 2>&1 || true)"
  if grep -E 'ResumedActivity|topResumedActivity|mResumedActivity' <<< "$activity_state" | grep -Fq com.vow.app; then
    grep -E 'ResumedActivity|topResumedActivity|mResumedActivity' <<< "$activity_state" | grep -F com.vow.app
    activity_ready=1
    break
  fi
  sleep 2
done
if [[ "$activity_ready" -ne 1 ]]; then
  echo "Vow did not reach the resumed foreground state within 90 seconds" >&2
  adb shell dumpsys activity activities >&2 || true
  exit 1
fi

# Foreground Activity alone only proves that Android launched the native shell.
# Capacitor's splash screen can still cover a WebView that has not rendered yet.
# Allow the native splash auto-hide and the bundled React app to finish startup,
# then verify the process and foreground Activity again before collecting evidence.
echo "Waiting for Capacitor splash dismissal and WebView first render"
sleep 15
app_pid="$(adb shell pidof com.vow.app | tr -d '\r')"
if [[ -z "$app_pid" ]]; then
  echo "Vow process exited before the WebView startup check" >&2
  adb shell dumpsys activity activities >&2 || true
  exit 1
fi
activity_state="$(adb shell dumpsys activity activities 2>&1 || true)"
if ! grep -E 'ResumedActivity|topResumedActivity|mResumedActivity' <<< "$activity_state" | grep -Fq com.vow.app; then
  echo "Vow left the foreground before the WebView startup check" >&2
  printf '%s\n' "$activity_state" >&2
  exit 1
fi

# Verify that the WebView has exposed rendered application controls to Android
# accessibility, not merely that a native Activity/WebView container exists.
# A splash-only or blank WebView has no populated app accessibility subtree.
ui_ready=0
for attempt in $(seq 1 30); do
  if adb shell uiautomator dump /sdcard/vow-window.xml >/dev/null 2>&1; then
    adb shell cat /sdcard/vow-window.xml | tr -d '\r' > android-emulator-ui.xml
    if python3 - <<'PY'
import xml.etree.ElementTree as ET
root = ET.parse("android-emulator-ui.xml").getroot()
nodes = [
    node for node in root.iter("node")
    if node.attrib.get("package") == "com.vow.app"
    and (node.attrib.get("text", "").strip()
         or node.attrib.get("content-desc", "").strip())
]
texts = [
    value
    for node in nodes
    for value in (node.attrib.get("text", "").strip(),
                  node.attrib.get("content-desc", "").strip())
    if value
]
# A visible discovery heading is not enough: the native app must also complete
# its API request against the isolated CI fixture, rather than render a
# connection-error state while the shell remains alive.
connection_failures = (
    "Could not connect to the server.",
    "Не удалось подключиться к серверу.",
    "სერვერთან დაკავშირება ვერ მოხერხდა.",
    "Could not search profiles. Check server configuration and migrations.",
    "Не удалось выполнить поиск. Проверьте настройки сервера и применённые миграции.",
)
if any(marker in value for marker in connection_failures for value in texts):
    raise SystemExit("Native app rendered an API transport or server error")
expected_api_success = (
    "No matching profiles yet. Try changing filters.",
    "Подходящих анкет пока нет. Попробуйте изменить фильтры.",
)
if not any(marker in value for marker in expected_api_success for value in texts):
    raise SystemExit("Native app did not render the successful empty response from the API fixture")
# Native configuration and transport failures must never leak internal details
# into the rendered accessibility tree or user-visible UI.
forbidden_details = (
    "mobile_api_base_url_not_configured",
    "mobile_api_base_url_invalid",
    "mobile_api_https_required",
    "session_refresh_unavailable",
    "internal_database_connection_failed",
    "ECONNREFUSED",
)
if any(secret in value for secret in forbidden_details for value in texts):
    raise SystemExit("Internal API/transport error leaked into rendered UI")
# Require a real discovery-screen heading, not only the always-present
# accessibility labels from the native shell's bottom navigation.
expected_headings = {
    "Registered accounts",
    "Режим зарегистрированных аккаунтов",
    "რეგისტრირებული ანგარიშები",
}
has_discovery_content = any(
    heading in value
    for heading in expected_headings
    for value in texts
)
raise SystemExit(0 if len(nodes) >= 4 and has_discovery_content else 1)
PY
    then
      ui_ready=1
      break
    fi
  fi
  sleep 2
done
if [[ "$ui_ready" -ne 1 ]]; then
  echo "Vow native Activity is foreground, but its WebView did not expose a rendered app UI" >&2
  cat android-emulator-ui.xml >&2 || true
  exit 1
fi

capture_logcat
if grep -A 8 -E 'FATAL EXCEPTION|Fatal signal' "$LOG_FILE" | grep -F com.vow.app; then
  echo "Vow crashed on Android Emulator" >&2
  exit 1
fi
