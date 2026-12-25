#!/bin/bash
# Installs the package the way a person would, then uses the installed app from Chrome.
# Only for throwaway Macs: it installs for real.
set -euo pipefail
[ "${CI:-}" = true ] || { echo "This is for GitHub's test Macs." >&2; exit 1; }
cd "$(dirname "$0")/../../.."
support="$HOME/Library/Application Support"
app="$support/SakugaUpscaler/app"
small="" clip_size=s=854x480:r=24:d=10
[ "$(uname -m)" = x86_64 ] && small=--small clip_size=s=320x180:r=24:d=1      # very slow graphics
manifest="$support/Google/Chrome/NativeMessagingHosts/com.bettersearch.upscaler.json"

for round in "First install" "Install again on top"; do
  echo "== $round"
  installer -pkg release/Sakuga-Upscaler-Mac-*.pkg -target CurrentUserHomeDirectory
  cat "$manifest"; echo
  python3 -B helper/packaging/smoke.py "$app" $small
done

echo "== Oldest macOS each part can run on"
find "$app" -type f \( -perm -u+x -o -name '*.dylib' -o -name '*.so' \) -print0 | while IFS= read -r -d '' f; do
  file -b "$f" | grep -q Mach-O && echo "$(otool -l "$f" | awk '/cmd /{old = $2 == "LC_VERSION_MIN_MACOSX"} /^ *minos /{print $2} old && /^ *version /{print $2}' | sort -V | tail -1) ${f#"$app"/}"
done | sort -V | tail -4

echo "== From Chrome"
clip="$TMPDIR/from chrome.mp4"
"$app/_internal/ffmpeg/ffmpeg" -v error -y -f lavfi -i "testsrc2=$clip_size" -c:v libx264 -pix_fmt yuv420p "$clip"
node helper/packaging/browser_check.mjs . "$clip"
tail -n 12 "$support/SakugaUpscaler/log.txt"

echo "== Undo"
"$app/SakugaUpscaler" --unregister
if [ -e "$manifest" ]; then echo "BAD still registered"; exit 1; else echo "ok  unregistered"; fi
