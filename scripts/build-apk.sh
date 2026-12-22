#!/usr/bin/env bash
# Sprint Command — PWA build → Capacitor sync → signed release APK
set -euo pipefail
cd "$(dirname "$0")/.."
npm run build
npx cap sync android
cd android
./gradlew assembleRelease "$@"
APK=app/build/outputs/apk/release/app-release.apk
echo "APK: $(pwd)/$APK"
