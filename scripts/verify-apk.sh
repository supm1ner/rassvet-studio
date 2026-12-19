#!/bin/sh
set -eu
apk=$1
: "${ANDROID_HOME:?Expected Android SDK}"
tools=$ANDROID_HOME/build-tools/35.0.0
"$tools/apksigner" verify --verbose --print-certs "$apk"
"$tools/aapt2" dump badging "$apk" | grep -E "^(package:|sdkVersion:|targetSdkVersion:|uses-permission:|launchable-activity:|native-code:)"
manifest=$("$tools/aapt2" dump xmltree --file AndroidManifest.xml "$apk")
printf '%s\n' "$manifest" | grep -q 'android.permission.CAMERA'
printf '%s\n' "$manifest" | grep -q 'android.permission.INTERNET'
if printf '%s\n' "$manifest" | grep -E 'RECORD_AUDIO|MediaProjection|FOREGROUND_SERVICE'; then
    echo 'Unexpected background, screen, or microphone permission' >&2
    exit 1
fi
printf '%s\n' "$manifest" | grep 'usesCleartextTraffic'
sha256sum "$apk"
