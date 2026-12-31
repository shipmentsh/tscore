#!/bin/sh
# Puts the pinned, patched scriptc into the folder given (tscore setup passes ~/.tscore/scriptc-0.6.1), and does
# nothing when it's already there. Where the scriptc release has it prebuilt for this system, tag and patches, with its
# sha256 in prebuilt.txt, it downloads that; otherwise, or with TSCORE_SCRIPTC_SOURCE set, it builds it, which needs git,
# node, pnpm 11 and curl, with Xcode on a Mac, clang on Linux, or Git Bash and x64 Node on Windows, which runs emulated
# on ARM64 Windows. With ANDROID_NDK_ROOT set, as tscore setup does when there's an NDK, it also builds the Android
# runtime pack, and with TSCORE_WINDOWS_ARM64 set, as tscore setup does when Visual Studio has its ARM64 build tools, the
# ARM64 Windows one. Linux, Windows and Android builds, and a build from source on a Mac, whose runtime pack builds ICU
# with it, use Zig 0.16.0 in <folder>/zig, which a prebuilt build brings, or which it fetches. With TSCORE_SCRIPTC_PREBUILT_ONLY set, as tscore's builds do when scriptc is missing or older than
# the patches, it stops where it would build from source.
set -eu
# Globs sort the same everywhere, so the patches hash the same as the CLI's sorted list.
export LC_ALL=C
: "${1:?usage: setup.sh <folder>}"
HERE="$(cd "$(dirname "$0")" && pwd)"
VERSION=v0.6.1
PATCHES="$HERE/patches"

sha256() { if command -v shasum >/dev/null; then shasum -a 256; else sha256sum; fi | cut -d' ' -f1; }

# What a finished build was made from: the tag, the patches, and the optional packs it has: Android's, which a build
# without ANDROID_NDK_ROOT doesn't need, and ARM64 Windows', which one without TSCORE_WINDOWS_ARM64 doesn't.
PATCHED="$(cat "$PATCHES"/*.patch | sha256)"
EXTRAS="${ANDROID_NDK_ROOT:+ android}${TSCORE_WINDOWS_ARM64:+ arm64}"
STAMP="$VERSION $PATCHED$EXTRAS"
# What the runtime packs are built from: the parts of the patches outside the compiler, its tests and docs. A patch
# change that leaves those alone keeps the packs already built.
RUNTIME="$VERSION $(for patch in "$PATCHES"/*.patch; do
  awk '/^diff --git /{ keep = $3 !~ /^a\/(packages\/compiler|tests|docs)\// } keep' "$patch"
done | sha256)"
mkdir -p "$1"
cd "$1"
# One setup at a time in a folder: builds that start together wait for the first, then find scriptc there. A lock
# whose setup is gone, that another host or container took (a container's pids start over), or that never got its pid,
# is taken over.
LOCK="$(pwd)/setup.lock"
until mkdir "$LOCK" 2>/dev/null; do
  if [ -f "$LOCK/pid" ]; then
    read -r pid host < "$LOCK/pid"
    { [ "$host" = "$(hostname)" ] && kill -0 "$pid" 2>/dev/null; } || rm -rf "$LOCK"
  elif [ -n "$(find "$LOCK" -maxdepth 0 -mmin +1 2>/dev/null)" ]; then
    rm -rf "$LOCK"
  fi
  [ -n "${WAITING:-}" ] || { echo "Waiting for the tscore setup running in $(pwd)"; WAITING=1; }
  sleep 1
done
echo "$$ $(hostname)" > "$LOCK/pid"
trap 'rm -rf "$LOCK"' EXIT
trap 'exit 130' INT TERM
ARCH="$(uname -m | sed -e s/aarch64/arm64/ -e s/x86_64/x64/)"
case "$(uname -s)" in
  # scriptc's Windows build is x64 only, so it follows Node, which runs emulated on ARM64 Windows.
  MINGW* | MSYS* | CYGWIN*) OS=Windows EXE=.exe ARCH="$(node -p process.arch)" ;;
  *) OS="$(uname -s)" EXE= ;;
esac
# Git Bash's tar reads C:\ in the paths scriptc's build gives it as a remote host.
[ "$OS" != Windows ] || export TAR_OPTIONS="--force-local --no-unquote"
if [ "$OS-$ARCH" = Windows-arm64 ]; then
  echo "scriptc builds on Windows with x64 Node, which ARM64 Windows runs emulated: install it from nodejs.org" >&2
  exit 1
fi
if [ "$OS-$ARCH" = Darwin-x64 ]; then
  echo "tscore builds on Apple silicon Macs: its macOS and simulator cores are arm64, which an Intel Mac can't run" >&2
  exit 1
fi
if [ "$OS" = Linux ] && { ls /lib/ld-musl-* >/dev/null 2>&1 || ldd --version 2>&1 | grep -qi musl; }; then
  echo "tscore builds on Linux with glibc, as its Linux cores link against it: musl systems such as Alpine can't build them" >&2
  exit 1
fi
# Zig 0.16.0, which links Linux, Windows and Android cores, where it's not here yet: a prebuilt build brings it. A Mac
# needs it only for Android, or to build scriptc, which passes "build".
fetch_zig() {
  if { [ "$OS" = Darwin ] && [ -z "${ANDROID_NDK_ROOT:-}" ] && [ -z "${1:-}" ]; } || [ -e zig ]; then return; fi
  case "$OS-$ARCH" in
    Darwin-arm64) ZIG=zig-aarch64-macos-0.16.0 SUM=b23d70deaa879b5c2d486ed3316f7eaa53e84acf6fc9cc747de152450d401489 ;;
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
  # Windows' own tar reads zip files, which Git for Windows' doesn't.
  if [ "$OS" = Windows ]; then TAR_OPTIONS= "$(cygpath "$SYSTEMROOT")/System32/tar.exe" -xf "$FILE"; else tar -xJf "$FILE"; fi
  rm "$FILE" && mv "$ZIG" zig
}

# Built as asked: the same version and patches, with at least the optional packs asked for.
fits() {
  [ -f built ] || return 1
  case "$(cat built) " in "$VERSION $PATCHED "*) ;; *) return 1 ;; esac
  for extra in $EXTRAS; do
    case "$(cat built) " in *" $extra "*) ;; *) return 1 ;; esac
  done
}
# scriptc's caches go beside the folder, in ../cache, where CI can keep them between builds. scriptc keys them on its
# own version and compiler files, not on our patches, so they're emptied when the patches change.
own_cache() {
  if [ "$(cat ../cache/scriptc 2>/dev/null)" != "$VERSION $PATCHED" ]; then
    rm -rf ../cache && mkdir -p ../cache && echo "$VERSION $PATCHED" > ../cache/scriptc
  fi
}
# The prebuilt build's name for this system, which pack.sh packs a build under.
ASSET="scriptc-${VERSION#v}-$(echo "$PATCHED" | cut -c1-12)-$(echo "$OS" | tr '[:upper:]' '[:lower:]')-$ARCH.tar.xz"
if fits; then
  fetch_zig
  echo "$ASSET" > asset
  own_cache
  echo "scriptc $VERSION is already built in $(pwd)"
  exit 0
fi

# The prebuilt one: the native compiler with its runtime packs, as pack.sh packs it.
SUM="$(awk -v name="$ASSET" '$1 == name { print $2 }' "$HERE/prebuilt.txt" 2>/dev/null || true)"
# Building from source takes 35 to 40 minutes, so a download that fails stops here rather than starting one.
SOURCE="set TSCORE_SCRIPTC_SOURCE=1 to build it from source instead, which takes 35 to 40 minutes"
if [ -n "$SUM" ] && [ -z "${TSCORE_SCRIPTC_SOURCE:-}" ]; then
  echo "Downloading the prebuilt $ASSET"
  URL="${TSCORE_SCRIPTC_RELEASES:-https://github.com/shipmentsh/tscore/releases/download/scriptc}/$ASSET"
  if ! curl -fsSL --retry 4 --retry-all-errors "$URL" -o "$ASSET"; then
    rm -f "$ASSET"
    echo "$URL didn't download: run tscore setup again, or $SOURCE" >&2
    exit 1
  fi
  if [ "$(sha256 < "$ASSET")" != "$SUM" ]; then
    rm -f "$ASSET"
    echo "$ASSET didn't match its sha256 in prebuilt.txt, so it wasn't used: $SOURCE" >&2
    exit 1
  fi
  rm -rf native built cache src src.partial patched
  tar -xJf "$ASSET"
  rm "$ASSET"
  if fits; then
    fetch_zig
    own_cache
    echo "scriptc $VERSION is in $(pwd)"
    exit 0
  fi
  rm -rf native built
  echo "$ASSET was packed without the packs this setup asks for ($EXTRAS)" >&2
fi
if [ -n "${TSCORE_SCRIPTC_PREBUILT_ONLY:-}" ]; then
  echo "There's no prebuilt $ASSET: run tscore setup, which builds scriptc from source in 35 to 40 minutes" >&2
  exit 1
fi
for tool in git node pnpm; do
  command -v "$tool" >/dev/null || { echo "scriptc's build needs $tool on PATH" >&2; exit 1; }
done
# The build before stays usable until this one can start.
rm -rf built cache
fetch_zig build
PATH="$(pwd)/zig:$PATH"

KEPT=
if [ ! -d src ] || [ "$(cat patched 2>/dev/null)" != "$PATCHED" ]; then
  rm -rf packs
  if [ -d src ] && [ "$(cat runtime 2>/dev/null)" = "$RUNTIME" ]; then
    mkdir packs
    for pack in src/packages/runtime-*/; do
      if [ -d "${pack}artifacts" ]; then mv "$pack" "packs/$(basename "$pack")"; fi
    done
  fi
  rm -rf src src.partial patched runtime
  git clone --depth 1 --branch "$VERSION" https://github.com/vercel-labs/scriptc.git src.partial
  for patch in "$PATCHES"/*.patch; do git -C src.partial apply "$patch"; done
  for pack in packs/*/; do
    if [ -d "$pack" ]; then
      name="$(basename "$pack")"
      rm -rf "src.partial/packages/$name" && mv "$pack" "src.partial/packages/$name"
      KEPT="$KEPT $name"
    fi
  done
  rm -rf packs
  mv src.partial src
  echo "$PATCHED" > patched
fi
# Builds a runtime pack, unless it was kept from the build before.
pack() {
  case "$KEPT " in *" runtime-$1 "*) echo "Keeping the runtime-$1 pack: no patch to it changed" ;; *) node "packages/runtime-$1/scripts/build.mjs" ;; esac
}

cd src
pnpm install --frozen-lockfile
pnpm build
# scriptc publishes its LLVM helper prebuilt; a source build makes one only from a local LLVM.
case "$OS-$ARCH" in
  Darwin-arm64) HELPER=darwin-arm64 SUM=447adb7402f9ca2c68bf24a00c0cabe0354cf1c9578a5d0df1652215ba612be9 ;;
  Linux-arm64) HELPER=linux-arm64-gnu SUM=e7e19decf8a02599e83165b2808334e2935f3f920d21a7fddea0eedf4a1bc6eb ;;
  Linux-x64) HELPER=linux-x64-gnu SUM=289ea0aeb5cf73c5d5b45423c71f4f5264b4db21083f3e151daf46597c5a9e05 ;;
  Windows-x64) HELPER=win32-x64-msvc SUM=22eaf05cdcd1d704e42e994e2663c7821635a3a770ea0372aabbd3fb714cbe58 ;;
  *) echo "no scriptc LLVM helper for $(uname -sm)" >&2; exit 1 ;;
esac
# The published helper refuses ARM64 Windows, which patch 08 adds to its allowlist, so for it the helper is built from
# LLVM's development archive, about 1 GB, with Visual Studio's CMake. The archive goes once the helper is built.
if [ "$OS" = Windows ] && [ -n "${TSCORE_WINDOWS_ARM64:-}" ]; then
  if [ ! -e packages/llvm-win32-x64-msvc/bin/allows-arm64 ]; then
    command -v cmake >/dev/null || {
      echo "building scriptc's LLVM helper for ARM64 Windows needs CMake: run tscore setup from a Developer Command Prompt for Visual Studio" >&2
      exit 1
    }
    LLVM=clang+llvm-22.1.8-x86_64-pc-windows-msvc
    rm -rf ../llvm "../$LLVM"
    curl -fsSL "https://github.com/llvm/llvm-project/releases/download/llvmorg-22.1.8/clang%2Bllvm-22.1.8-x86_64-pc-windows-msvc.tar.xz" -o ../llvm.tar.xz
    sh scripts/verify-toolchain.sh ../llvm.tar.xz "$LLVM.tar.xz" || { rm ../llvm.tar.xz; exit 1; }
    tar -xJf ../llvm.tar.xz -C .. && rm ../llvm.tar.xz && mv "../$LLVM" ../llvm
    # lld's COFF driver, which the helper links, needs a static libxml2 the archive leaves out: built as upstream's
    # .github/actions/libxml2 builds it, with the static CRT LLVM's archive uses.
    XML=libxml2-2.9.14
    rm -rf ../libxml2 "../$XML" ../libxml2-build
    curl -fsSL "https://download.gnome.org/sources/libxml2/2.9/$XML.tar.xz" -o ../libxml2.tar.xz
    sh scripts/verify-toolchain.sh ../libxml2.tar.xz "$XML.tar.xz" || { rm ../libxml2.tar.xz; exit 1; }
    tar -xJf ../libxml2.tar.xz -C .. && rm ../libxml2.tar.xz
    cmake -S "../$XML" -B ../libxml2-build -A x64 -DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded -DBUILD_SHARED_LIBS=OFF \
      -DCMAKE_INSTALL_PREFIX="$(cd .. && pwd -W)/libxml2" $(for option in C14N CATALOG DEBUG DOCB FTP HTML HTTP ICONV ICU \
      ISO8859X LEGACY LZMA MEM_DEBUG MODULES PATTERN PROGRAMS PUSH PYTHON READER REGEXPS RUN_DEBUG SCHEMAS SCHEMATRON \
      TESTS THREAD_ALLOC VALID WRITER XINCLUDE XPATH XPTR ZLIB; do echo "-DLIBXML2_WITH_$option=OFF"; done) \
      -DLIBXML2_WITH_OUTPUT=ON -DLIBXML2_WITH_SAX1=ON -DLIBXML2_WITH_THREADS=ON -DLIBXML2_WITH_TREE=ON
    cmake --build ../libxml2-build --config Release --target install
    CMAKE_PREFIX_PATH="$(cd ../libxml2 && pwd -W)" LLVM_DIR="$(cd ../llvm && pwd -W)/lib/cmake/llvm" \
      node packages/llvm-win32-x64-msvc/scripts/build.mjs
    rm -rf ../llvm ../libxml2 "../$XML" ../libxml2-build
    touch packages/llvm-win32-x64-msvc/bin/allows-arm64
  fi
elif [ ! -x "packages/llvm-$HELPER/bin/scriptc-llvm-codegen$EXE" ]; then
  curl -fsSL "https://registry.npmjs.org/@scriptc/llvm-$HELPER/-/llvm-$HELPER-${VERSION#v}.tgz" -o helper.tgz
  if [ "$(sha256 < helper.tgz)" != "$SUM" ]; then
    rm helper.tgz
    echo "@scriptc/llvm-$HELPER didn't match its sha256" >&2
    exit 1
  fi
  tar -xzf helper.tgz -C "packages/llvm-$HELPER" --strip-components=1 package/bin && rm helper.tgz
fi
rm -f ../runtime
# scriptc strips x86-64 Linux runtime objects with llvm-objcopy, which a Linux without LLVM's tools lacks: binutils'
# objcopy, beside clang, does the same.
if [ "$OS" = Linux ] && ! command -v llvm-objcopy >/dev/null; then export OBJCOPY=objcopy; fi
case "$OS" in
  Darwin) for target in darwin-arm64 ios-arm64 ios-simulator-arm64; do pack "$target"; done ;;
  Linux) pack "linux-$ARCH-gnu" ;;
  Windows) pack win32-x64-msvc ;;
esac
if [ -n "${TSCORE_WINDOWS_ARM64:-}" ]; then (export SCRIPTC_BUILD_CROSS=1 && pack win32-arm64-msvc); fi
if [ -n "${ANDROID_NDK_ROOT:-}" ]; then pack android-arm64; fi
echo "$RUNTIME" > ../runtime
# The native compiler: scriptc compiled by itself, which builds about twice as fast as scriptc under node. It finds the
# runtime packs of the other targets beside its own, and is optimized with the profile profile.sh collected. Its build
# takes the heap upstream's self-compile budget gives this system, 12 GB but 8 on an ARM64 Mac; without that memory,
# tscore runs scriptc under node.
rm -rf ../native ../.scriptc
tar -xJf "$HERE/cli.profdata.tar.xz" -C ..
HEAP="$(node --input-type=module -e "import { readBudget, heapLimitMbFor } from './scripts/self-compile-budget.mjs'
console.log(heapLimitMbFor(readBudget('.'), process.argv[1]))" "$(echo "$OS" | tr A-Z a-z)-$ARCH")"
if SCRIPTC_NATIVE_PROFILE_USE="$(pwd)/../cli.profdata" node --max-old-space-size="$HEAP" --import tsx scripts/build-native-cli.mts ../native; then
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

echo "$ASSET" > asset
echo "$STAMP" > built
own_cache
