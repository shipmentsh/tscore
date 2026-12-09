#!/bin/sh
# Checks that prebuilt.txt has a prebuilt scriptc for each system for this tag and these patches, so a published tscore
# never sends anyone to a 35 to 40 minute build from source. With --build, prints the name their files start with on
# the scriptc release, which the scriptc workflow uploads them to.
set -eu
# Globs sort the same everywhere, so the patches hash the same as the CLI's sorted list.
export LC_ALL=C
HERE="$(cd "$(dirname "$0")" && pwd)"
VERSION="$(sed -n 's/^VERSION=//p' "$HERE/setup.sh")"
PATCHED="$(cat "$HERE"/patches/*.patch | if command -v shasum >/dev/null; then shasum -a 256; else sha256sum; fi | cut -c1-12)"
BUILD="scriptc-${VERSION#v}-$PATCHED"
if [ "${1:-}" = --build ]; then
  echo "$BUILD"
  exit 0
fi
MISSING=
for system in darwin-arm64 linux-x64 linux-arm64 windows-x64; do
  grep -q "^$BUILD-$system\.tar\.xz [0-9a-f]\{64\}$" "$HERE/prebuilt.txt" || MISSING="$MISSING $system"
done
if [ -n "$MISSING" ]; then
  echo "prebuilt.txt has no $BUILD for:$MISSING. Merge the pull request the scriptc workflow opens for these patches first." >&2
  exit 1
fi
