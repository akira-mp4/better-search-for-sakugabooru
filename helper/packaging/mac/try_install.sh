#!/bin/bash
# Installs the package the way a person would, then uses the installed app. For test Macs: it installs for real.
set -euo pipefail
cd "$(dirname "$0")/../../.."
support="$HOME/Library/Application Support"
app="$support/SakugaUpscaler/app"
manifest="$support/Google/Chrome/NativeMessagingHosts/com.bettersearch.upscaler.json"

for round in "First install" "Install again on top"; do
  echo "== $round"
  installer -pkg release/Sakuga-Upscaler-Mac-*.pkg -target CurrentUserHomeDirectory
  cat "$manifest"; echo
  python3 -B helper/packaging/smoke.py "$app"
done

echo "== Oldest macOS each part can run on"
find "$app" -type f \( -perm -u+x -o -name '*.dylib' -o -name '*.so' \) -print0 | while IFS= read -r -d '' f; do
  file -b "$f" | grep -q Mach-O && echo "$(otool -l "$f" | awk '/minos|LC_VERSION_MIN_MACOSX/{found=1} /minos/{print $2} /^ *version [0-9]+\.[0-9]+/{if(found)print $2}' | sort -V | tail -1) ${f#"$app"/}"
done | sort -V | tail -4

echo "== From Chrome"
node helper/packaging/browser_check.mjs .
tail -n 12 "$support/SakugaUpscaler/log.txt"

echo "== Undo"
"$app/SakugaUpscaler" --unregister
if [ -e "$manifest" ]; then echo "BAD still registered"; exit 1; else echo "ok  unregistered"; fi
