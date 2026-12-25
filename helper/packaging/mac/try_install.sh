#!/bin/bash
# Installs the package the way a person would, then uses the installed app from Chrome.
# Only for throwaway Macs: it installs for real and uses the normal Chrome profile.
set -euo pipefail
[ "${CI:-}" = true ] || { echo "This is for GitHub's test Macs." >&2; exit 1; }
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
  file -b "$f" | grep -q Mach-O && echo "$(otool -l "$f" | awk '/cmd /{old = $2 == "LC_VERSION_MIN_MACOSX"} /^ *minos /{print $2} old && /^ *version /{print $2}' | sort -V | tail -1) ${f#"$app"/}"
done | sort -V | tail -4

echo "== From Chrome"
# The same folder under another name: Chrome refuses to be driven in the normal one.
ln -s "$support/Google/Chrome" "$TMPDIR/chrome-profile"
node helper/packaging/browser_check.mjs . "$TMPDIR/chrome-profile"
tail -n 12 "$support/SakugaUpscaler/log.txt"

echo "== Undo"
"$app/SakugaUpscaler" --unregister
if [ -e "$manifest" ]; then echo "BAD still registered"; exit 1; else echo "ok  unregistered"; fi
