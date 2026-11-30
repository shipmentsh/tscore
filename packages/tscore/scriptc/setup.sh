#!/bin/sh
# Builds the pinned, patched scriptc into the folder given (tscore setup passes ~/.tscore/scriptc-0.4.17), and does
# nothing when that build is already there. Needs git, node, pnpm 11 and curl, with Xcode on a Mac or clang on Linux. With
# ANDROID_NDK_ROOT set, as tscore setup does when there's an NDK, it also builds the Android runtime pack. Linux and Android builds use Zig 0.16.0, which it
# fetches into <folder>/zig.
set -eu
: "${1:?usage: setup.sh <folder>}"
HERE="$(cd "$(dirname "$0")" && pwd)"
VERSION=v0.4.17
PATCHES="$HERE/patches"

sha256() { if command -v shasum >/dev/null; then shasum -a 256; else sha256sum; fi | cut -d' ' -f1; }

# What a finished build was made from: the tag, the patches, and whether it has the Android pack, which a build without
# ANDROID_NDK_ROOT doesn't need.
PATCHED="$(cat "$PATCHES"/*.patch | sha256)"
STAMP="$VERSION $PATCHED${ANDROID_NDK_ROOT:+ android}"
mkdir -p "$1"
cd "$1"
if [ -f built ] && { [ "$(cat built)" = "$STAMP" ] || [ "$(cat built)" = "$STAMP android" ]; }; then
  echo "scriptc $VERSION is already built in $(pwd)"
  exit 0
fi
rm -rf built cache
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

ARCH="$(uname -m | sed -e s/aarch64/arm64/ -e s/x86_64/x64/)"
if { [ "$(uname -s)" = Linux ] || [ -n "${ANDROID_NDK_ROOT:-}" ]; } && [ ! -e zig ]; then
  case "$(uname -s)-$ARCH" in
    Darwin-arm64) ZIG=zig-aarch64-macos-0.16.0 SUM=b23d70deaa879b5c2d486ed3316f7eaa53e84acf6fc9cc747de152450d401489 ;;
    Darwin-x64) ZIG=zig-x86_64-macos-0.16.0 SUM=0387557ed1877bc6a2e1802c8391953baddba76081876301c522f52977b52ba7 ;;
    Linux-arm64) ZIG=zig-aarch64-linux-0.16.0 SUM=ea4b09bfb22ec6f6c6ceac57ab63efb6b46e17ab08d21f69f3a48b38e1534f17 ;;
    Linux-x64) ZIG=zig-x86_64-linux-0.16.0 SUM=70e49664a74374b48b51e6f3fdfbf437f6395d42509050588bd49abe52ba3d00 ;;
    *) echo "no Zig 0.16.0 build for $(uname -sm); put one in $(pwd)/zig" >&2; exit 1 ;;
  esac
  curl -fsSL "https://ziglang.org/download/0.16.0/$ZIG.tar.xz" -o "$ZIG.tar.xz"
  if [ "$(sha256 < "$ZIG.tar.xz")" != "$SUM" ]; then
    rm "$ZIG.tar.xz"
    echo "$ZIG.tar.xz didn't match its sha256" >&2
    exit 1
  fi
  tar -xJf "$ZIG.tar.xz" && rm "$ZIG.tar.xz" && mv "$ZIG" zig
fi
PATH="$(pwd)/zig:$PATH"

cd src
pnpm install --frozen-lockfile
pnpm build
# scriptc publishes its LLVM helper prebuilt; a source build makes one only from a local LLVM.
case "$(uname -s)-$ARCH" in
  Darwin-arm64) HELPER=darwin-arm64 SUM=09bc7dd3f63141a1fa2481954490157be0b1f22e044a55978208491bb3ba97e8 ;;
  Darwin-x64) HELPER=darwin-x64 SUM=385af3fd5dbf15970530bbd6e398eb1a9ab100e6cc52d8c7853b9a3b7e4beecc ;;
  Linux-arm64) HELPER=linux-arm64-gnu SUM=677c2380d4bb199ca18f667457a9d982e45093445a2f5c5a50c63f14ee3d6d87 ;;
  Linux-x64) HELPER=linux-x64-gnu SUM=452c4bf62ad46dfbf170ecbc4a542a57dfe0eb7ad61631a294e3b872625e84e0 ;;
  *) echo "no scriptc LLVM helper for $(uname -sm)" >&2; exit 1 ;;
esac
if [ ! -x "packages/llvm-$HELPER/bin/scriptc-llvm-codegen" ]; then
  curl -fsSL "https://registry.npmjs.org/@scriptc/llvm-$HELPER/-/llvm-$HELPER-${VERSION#v}.tgz" -o helper.tgz
  if [ "$(sha256 < helper.tgz)" != "$SUM" ]; then
    rm helper.tgz
    echo "@scriptc/llvm-$HELPER didn't match its sha256" >&2
    exit 1
  fi
  tar -xzf helper.tgz -C "packages/llvm-$HELPER" --strip-components=1 package/bin && rm helper.tgz
fi
case "$(uname -s)" in
  Darwin) for pack in darwin-arm64 ios-arm64 ios-simulator-arm64; do node "packages/runtime-$pack/scripts/build.mjs"; done ;;
  Linux) node "packages/runtime-linux-$ARCH-gnu/scripts/build.mjs" ;;
esac
if [ -n "${ANDROID_NDK_ROOT:-}" ]; then node packages/runtime-android-arm64/scripts/build.mjs; fi
# The native compiler: scriptc compiled by itself, which builds about twice as fast as scriptc under node. It finds the
# runtime packs of the other targets beside its own, and is optimized with the profile profile.sh collected. Its build needs more memory than scriptc's; without it, tscore runs
# scriptc under node.
rm -rf ../native ../.scriptc
tar -xJf "$HERE/cli.profdata.tar.xz" -C ..
if SCRIPTC_NATIVE_PROFILE_USE="$(pwd)/../cli.profdata" node --max-old-space-size=8192 --import tsx scripts/build-native-cli.mts ../native; then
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
