#!/bin/sh
# Packs what setup.sh built in the folder given as the prebuilt scriptc setup.sh downloads: the native compiler, the
# runtime packs it links, beside it, and the stamp. Writes scriptc-<version>-<patches>-<system>.tar.xz into the second
# folder, and prints its line for prebuilt.txt.
set -eu
: "${2:?usage: pack.sh <folder> <out>}"
mkdir -p "$2"
OUT="$(cd "$2" && pwd)"
cd "$1"
[ -x native/bin/scriptc ] || { echo "$(pwd) has no native compiler to pack" >&2; exit 1; }
STAMP="$(cat built)"
VERSION="${STAMP%% *}"
PATCHED="$(echo "$STAMP" | cut -d' ' -f2 | cut -c1-12)"
SYSTEM="$(uname -s | tr '[:upper:]' '[:lower:]')-$(uname -m | sed -e s/aarch64/arm64/ -e s/x86_64/x64/)"
ASSET="scriptc-${VERSION#v}-$PATCHED-$SYSTEM.tar.xz"

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/native/lib"
cp built "$STAGE"
cp -R native/bin native/LICENSE native/THIRD_PARTY_NOTICES "$STAGE/native"
for each in native/lib/*; do
  name="$(basename "$each")"
  case "$name" in
    runtime-sources) cp -R "$each" "$STAGE/native/lib" ;;
    # Setup links the cross-compiling packs from the source tree; their scripts, tests and checks stay behind.
    runtime-*)
      mkdir "$STAGE/native/lib/$name"
      (cd "$each/" && tar -cf - package.json runtime-pack.json artifacts) | (cd "$STAGE/native/lib/$name" && tar -xf -)
      ;;
    *) cp -R "$each" "$STAGE/native/lib" ;;
  esac
done
if command -v xz >/dev/null; then
  tar -cf - -C "$STAGE" built native | xz -T0 -6 > "$OUT/$ASSET"
else
  tar -cJf "$OUT/$ASSET" -C "$STAGE" built native
fi
SUM="$(if command -v shasum >/dev/null; then shasum -a 256; else sha256sum; fi < "$OUT/$ASSET" | cut -d' ' -f1)"
echo "$ASSET $SUM"
