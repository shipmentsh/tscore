#!/bin/sh
# Packs what setup.sh built in the folder given as the prebuilt scriptc setup.sh downloads: the native compiler, the
# runtime packs it links, beside it, Zig where it has it, and the stamp. Writes it into the second folder under the name setup.sh looks for,
# scriptc-<version>-<patches>-<system>.tar.xz, and prints its line for prebuilt.txt. Any packs named after the folders,
# such as android, must be in the build, so a prebuilt never lacks one that setup would then build from source for.
set -eu
: "${2:?usage: pack.sh <folder> <out> [android] [arm64]}"
mkdir -p "$2"
OUT="$(cd "$2" && pwd)"
cd "$1"
shift 2
[ -x "native/bin/scriptc" ] || [ -x "native/bin/scriptc.exe" ] || { echo "$(pwd) has no native compiler to pack" >&2; exit 1; }
for extra in "$@"; do
  case "$(cat built) " in *" $extra "*) ;; *) echo "$(pwd) was built without the $extra pack" >&2; exit 1 ;; esac
done
ASSET="$(cat asset)"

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
# Zig too, where the build has it, as ziglang.org is far slower to download from than a release.
PARTS="built native"
if [ -d zig ]; then cp -R zig "$STAGE" && PARTS="$PARTS zig"; fi
if command -v xz >/dev/null; then
  tar -cf - -C "$STAGE" $PARTS | xz -T0 -6 > "$OUT/$ASSET"
else
  tar -cJf "$OUT/$ASSET" -C "$STAGE" $PARTS
fi
SUM="$(if command -v shasum >/dev/null; then shasum -a 256; else sha256sum; fi < "$OUT/$ASSET" | cut -d' ' -f1)"
echo "$ASSET $SUM"
