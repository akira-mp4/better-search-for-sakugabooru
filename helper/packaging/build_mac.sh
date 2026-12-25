#!/bin/bash
# Builds release/Sakuga-Upscaler-Mac-<arm64 or x86_64>.pkg for the kind of Mac it runs on.
# Needs: macOS 12 or later, Xcode command line tools, Python 3.10+, pkg-config, and nasm on Intel Macs.
# Everything it downloads and builds stays in helper/build/mac.
set -euo pipefail

packaging="$(cd "$(dirname "$0")" && pwd)"
helper="$(dirname "$packaging")"
project="$(dirname "$helper")"
build="$helper/build/mac"
release="$project/release"
arch="$(uname -m)"
jobs="$(sysctl -n hw.ncpu)"
export MACOSX_DEPLOYMENT_TARGET=12.0

FFMPEG=9.0.2
ESRGAN=realesrgan-ncnn-vulkan-20220424-macos.zip

need() { command -v "$1" >/dev/null || { echo "Missing: $1. Install it with: brew install $1" >&2; exit 1; }; }
need pkg-config
if [ "$arch" = x86_64 ]; then need nasm; fi
mkdir -p "$build" "$release" "$helper/build/engine"

echo "== Fast engine"
clang++ -std=c++17 -fobjc-arc -O2 -Wall -Wextra "$helper/engine/engine_mac.mm" -o "$helper/build/engine/SakugaEngine" \
  -framework Foundation -framework Metal -framework MetalPerformanceShaders -framework MetalPerformanceShadersGraph
(cd "$helper" && python3 -B engine/check.py && python3 -B -m unittest discover tests)

echo "== Fallback engine"
if [ ! -x "$build/esrgan/realesrgan-ncnn-vulkan" ]; then
  curl -fL --retry 3 -o "$build/$ESRGAN" "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/$ESRGAN"
  mkdir -p "$build/esrgan"
  unzip -oq "$build/$ESRGAN" -d "$build/esrgan"
  chmod +x "$build/esrgan/realesrgan-ncnn-vulkan"
fi

echo "== ffmpeg"
if [ ! -x "$build/ffmpeg/bin/ffmpeg" ]; then
  [ -d "$build/x264" ] || git clone --depth 1 --branch stable https://code.videolan.org/videolan/x264.git "$build/x264"
  (cd "$build/x264" && ./configure --prefix="$build/ffmpeg" --enable-static --enable-pic --disable-cli && make -j"$jobs" && make install)
  curl -fL --retry 3 "https://ffmpeg.org/releases/ffmpeg-$FFMPEG.tar.xz" | tar -xJ -C "$build"
  (cd "$build/ffmpeg-$FFMPEG" && PKG_CONFIG_PATH="$build/ffmpeg/lib/pkgconfig" ./configure --prefix="$build/ffmpeg" \
      --enable-gpl --enable-version3 --enable-libx264 --disable-autodetect --enable-zlib --disable-network --disable-doc --disable-ffplay \
    && make -j"$jobs" && make install)
fi

echo "== App"
python3 -m venv "$build/venv"
"$build/venv/bin/pip" install --quiet pyinstaller==6.22.3
cd "$helper"
version="$("$build/venv/bin/python" -B -c 'import sakuga_helper; print(sakuga_helper.__version__)')"
SAKUGA_ENGINE_DIR="$build/esrgan" SAKUGA_FFMPEG_DIR="$build/ffmpeg/bin" \
  "$build/venv/bin/pyinstaller" --noconfirm --log-level WARN --distpath "$build/dist" --workpath "$build/work" "$packaging/helper.spec"
app="$build/dist/SakugaUpscaler"
chmod +x "$app/_internal/fast/SakugaEngine" "$app/_internal/ffmpeg/ffmpeg" "$app/_internal/ffmpeg/ffprobe" \
  "$app/_internal/engines/realesrgan-ncnn-vulkan/realesrgan-ncnn-vulkan"
"$build/venv/bin/python" -B "$packaging/host_manifest.py" "$project/manifest.json" "$app/com.bettersearch.upscaler.json"
cp "$packaging/THIRD_PARTY_NOTICES-mac.txt" "$app/"
cp -R "$packaging/licenses" "$app/"
small=()
[ "$(uname -m)" = x86_64 ] && small=(--small)     # GitHub's Intel Macs need 14 seconds for one 480p frame
"$build/venv/bin/python" -B "$packaging/smoke.py" "$app" ${small[@]+"${small[@]}"}

echo "== Installer"
pkgbuild --root "$app" --identifier com.bettersearch.upscaler --version "$version" --scripts "$packaging/mac" \
  --install-location "/Library/Application Support/SakugaUpscaler/app" "$build/app.pkg"
sed -e "s/@VERSION@/$version/" -e "s/@ARCH@/$arch/" "$packaging/mac/distribution.xml" > "$build/distribution.xml"
productbuild --distribution "$build/distribution.xml" --package-path "$build" "$release/Sakuga-Upscaler-Mac-$arch.pkg"
ls -l "$release/Sakuga-Upscaler-Mac-$arch.pkg"
