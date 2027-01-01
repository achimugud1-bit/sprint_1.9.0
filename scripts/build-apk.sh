#!/usr/bin/env bash
# Sprint Command — PWA build → Capacitor sync → release APK (signed when configured)
set -euo pipefail
cd "$(dirname "$0")/.."
npm run build
npx cap sync android
cd android
./gradlew assembleRelease "$@"

output_dir="$PWD/app/build/outputs/apk/release"
# AGP metadata names this build's artifact even if a different variant is still on disk.
if ! apk_name=$(node - "$output_dir/output-metadata.json" <<'JS'
const { readFileSync } = require('node:fs');
const { elements } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const name = elements?.length === 1 ? elements[0].outputFile : null;
if (name !== 'app-release.apk' && name !== 'app-release-unsigned.apk') process.exit(1);
process.stdout.write(name);
JS
); then
  printf 'Could not identify the release APK from %s\n' "$output_dir/output-metadata.json" >&2
  exit 1
fi
apk="$output_dir/$apk_name"
if [[ ! -f "$apk" || ! -s "$apk" ]]; then
  printf 'Release APK missing or empty: %s\n' "$apk" >&2
  exit 1
fi
if [[ "$apk_name" == app-release-unsigned.apk ]]; then
  printf 'Unsigned APK (not installable until signed): %s\n' "$apk"
else
  printf 'Signed APK (installable): %s\n' "$apk"
fi
