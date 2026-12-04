#!/bin/sh
# Puts the pinned, patched scriptc into the folder given (tscore setup passes ~/.tscore/scriptc-0.5.0), and does
# nothing when it's already there. Where tscore's releases have it prebuilt for this system, tag and patches, with its
# sha256 in prebuilt.txt, it downloads that; otherwise, or with TSCORE_SCRIPTC_SOURCE set, it builds it, which needs git,
# node, pnpm 11 and curl, with Xcode on a Mac, clang on Linux, or Git Bash on Windows (x64 only). With ANDROID_NDK_ROOT
# set, as tscore setup does when there's an NDK, it also builds the Android runtime pack. Linux, Windows and Android
# builds use Zig 0.16.0, which it fetches into <folder>/zig.
set -eu
: "${1:?usage: setup.sh <folder>}"
HERE="$(cd "$(dirname "$0")" && pwd)"
VERSION=v0.5.0
PATCHES="$HERE/patches"

sha256() { if command -v shasum >/dev/null; then shasum -a 256; else sha256sum; fi | cut -d' ' -f1; }

# What a finished build was made from: the tag, the patches, and whether it has the Android pack, which a build without
# ANDROID_NDK_ROOT doesn't need.
PATCHED="$(cat "$PATCHES"/*.patch | sha256)"
STAMP="$VERSION $PATCHED${ANDROID_NDK_ROOT:+ android}"
mkdir -p "$1"
cd "$1"
ARCH="$(uname -m | sed -e s/aarch64/arm64/ -e s/x86_64/x64/)"
case "$(uname -s)" in
  MINGW* | MSYS* | CYGWIN*) OS=Windows EXE=.exe ;;
  *) OS="$(uname -s)" EXE= ;;
esac
if { [ "$OS" != Darwin ] || [ -n "${ANDROID_NDK_ROOT:-}" ]; } && [ ! -e zig ]; then
  case "$OS-$ARCH" in
    Darwin-arm64) ZIG=zig-aarch64-macos-0.16.0 SUM=b23d70deaa879b5c2d486ed3316f7eaa53e84acf6fc9cc747de152450d401489 ;;
    Darwin-x64) ZIG=zig-x86_64-macos-0.16.0 SUM=0387557ed1877bc6a2e1802c8391953baddba76081876301c522f52977b52ba7 ;;
    Linux-arm64) ZIG=zig-aarch64-linux-0.16.0 SUM=ea4b09bfb22ec6f6c6ceac57ab63efb6b46e17ab08d21f69f3a48b38e1534f17 ;;
    Linux-x64) ZIG=zig-x86_64-linux-0.16.0 SUM=70e49664a74374b48b51e6f3fdfbf437f6395d42509050588bd49abe52ba3d00 ;;
    Windows-x64) ZIG=zig-x86_64-windows-0.16.0 SUM=68659eb5f1e4eb1437a722f1dd889c5a322c9954607f5edcf337bc3684a75a7e ;;
    *) echo "no Zig 0.16.0 build for $(uname -sm); put one in $(pwd)/zig" >&2; exit 1 ;;
  esac
  if [ "$OS" = Windows ]; then FILE="$ZIG.zip"; else FILE="$ZIG.tar.xz"; fi
  curl -fsSL "https://ziglang.org/download/0.16.0/$FILE" -o "$FILE"
  if [ "$(sha256 < "$FILE")" != "$SUM" ]; then
    rm "$FILE"
    echo "$FILE didn't match its sha256" >&2
    exit 1
  fi
  if [ "$OS" = Windows ]; then unzip -q "$FILE"; else tar -xJf "$FILE"; fi
  rm "$FILE" && mv "$ZIG" zig
fi
PATH="$(pwd)/zig:$PATH"

if [ -f built ] && { [ "$(cat built)" = "$STAMP" ] || [ "$(cat built)" = "$STAMP android" ]; }; then
  echo "scriptc $VERSION is already built in $(pwd)"
  exit 0
fi
rm -rf built cache

# The prebuilt one: the native compiler with its runtime packs, as pack.sh packs it.
ASSET="scriptc-${VERSION#v}-$(echo "$PATCHED" | cut -c1-12)-$(echo "$OS" | tr '[:upper:]' '[:lower:]')-$ARCH.tar.xz"
SUM="$(awk -v name="$ASSET" '$1 == name { print $2 }' "$HERE/prebuilt.txt" 2>/dev/null || true)"
if [ -n "$SUM" ] && [ -z "${TSCORE_SCRIPTC_SOURCE:-}" ]; then
  echo "Downloading the prebuilt $ASSET"
  if curl -fsSL "${TSCORE_SCRIPTC_RELEASES:-https://github.com/app-foundation/tscore/releases/download}/${ASSET%-*-*.tar.xz}/$ASSET" -o "$ASSET" && [ "$(sha256 < "$ASSET")" = "$SUM" ]; then
    rm -rf native src src.partial patched
    tar -xJf "$ASSET" native built
    rm "$ASSET"
    echo "scriptc $VERSION is in $(pwd)"
    exit 0
  fi
  rm -f "$ASSET"
  echo "$ASSET didn't download or didn't match its sha256 in prebuilt.txt, so scriptc builds from source" >&2
fi
for tool in git node pnpm; do
  command -v "$tool" >/dev/null || { echo "scriptc's build needs $tool on PATH" >&2; exit 1; }
done

if [ ! -d src ] || [ "$(cat patched 2>/dev/null)" != "$PATCHED" ]; then
  rm -rf src src.partial patched
  git clone --depth 1 --branch "$VERSION" https://github.com/vercel-labs/scriptc.git src.partial
  for patch in "$PATCHES"/*.patch; do git -C src.partial apply "$patch"; done
  mv src.partial src
  echo "$PATCHED" > patched
fi

cd src
pnpm install --frozen-lockfile
pnpm build
# scriptc publishes its LLVM helper prebuilt; a source build makes one only from a local LLVM.
case "$OS-$ARCH" in
  Darwin-arm64) HELPER=darwin-arm64 SUM=55d3b8ffca6e8535649685582977081df03ffe6c3ca677fc5fd56b1d88efed1a ;;
  Darwin-x64) HELPER=darwin-x64 SUM=44760e46ed1e2eebddddc2b0ef8ecb08acf804ef5cfbc9801bb9d5337593fee2 ;;
  Linux-arm64) HELPER=linux-arm64-gnu SUM=44528c89053bd5b12d60ad3de56250b48fbbe7e592c1d4b32b86e49d67abbe05 ;;
  Linux-x64) HELPER=linux-x64-gnu SUM=721d82c8eea896b7f92e4a91267e8d035d559281be3db89849e169ddd809fc87 ;;
  Windows-x64) HELPER=win32-x64-msvc SUM=dfa5d4a770ff99a8e3e0b984e240f17e0e49ffccd5dc65cde027f36e13be72d5 ;;
  *) echo "no scriptc LLVM helper for $(uname -sm)" >&2; exit 1 ;;
esac
if [ ! -x "packages/llvm-$HELPER/bin/scriptc-llvm-codegen$EXE" ]; then
  curl -fsSL "https://registry.npmjs.org/@scriptc/llvm-$HELPER/-/llvm-$HELPER-${VERSION#v}.tgz" -o helper.tgz
  if [ "$(sha256 < helper.tgz)" != "$SUM" ]; then
    rm helper.tgz
    echo "@scriptc/llvm-$HELPER didn't match its sha256" >&2
    exit 1
  fi
  tar -xzf helper.tgz -C "packages/llvm-$HELPER" --strip-components=1 package/bin && rm helper.tgz
fi
case "$OS" in
  Darwin) for pack in darwin-arm64 ios-arm64 ios-simulator-arm64; do node "packages/runtime-$pack/scripts/build.mjs"; done ;;
  Linux) node "packages/runtime-linux-$ARCH-gnu/scripts/build.mjs" ;;
  Windows) node packages/runtime-win32-x64-msvc/scripts/build.mjs ;;
esac
if [ -n "${ANDROID_NDK_ROOT:-}" ]; then node packages/runtime-android-arm64/scripts/build.mjs; fi
# The native compiler: scriptc compiled by itself, which builds about twice as fast as scriptc under node. It finds the
# runtime packs of the other targets beside its own, and is optimized with the profile profile.sh collected. Its build
# takes up to 14 GB of heap, past the 8 GB it took before the patches grew; without that memory, tscore runs scriptc
# under node.
rm -rf ../native ../.scriptc
tar -xJf "$HERE/cli.profdata.tar.xz" -C ..
if SCRIPTC_NATIVE_PROFILE_USE="$(pwd)/../cli.profdata" node --max-old-space-size=14336 --import tsx scripts/build-native-cli.mts ../native; then
  for pack in packages/runtime-*/; do
    name="$(basename "$pack")"
    if [ -d "$pack/artifacts" ] && [ ! -e "../native/lib/$name" ]; then ln -s "$(pwd)/$pack" "../native/lib/$name"; fi
  done
else
  rm -rf ../native
  echo "scriptc's native compiler didn't build, likely for lack of memory: tscore runs scriptc under node, about half as fast" >&2
fi
rm -rf ../.scriptc ../cli.profdata
cd ..

echo "$STAMP" > built
