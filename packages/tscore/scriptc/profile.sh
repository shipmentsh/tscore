#!/bin/sh
# Collects cli.profdata.tar.xz, the profile setup.sh builds the native compiler with, which makes it about 7% faster. Run
# it on a Mac or Linux after the patches change much of the compiler: a stale profile only loses part of its gain. Takes
# the folder of a finished setup and the stages of cores to train on (.tscore/stage, after a dev build). About 15 minutes.
set -eu
: "${2:?usage: profile.sh <folder> <stage>...}"
HERE="$(cd "$(dirname "$0")" && pwd)"
HOME_DIR="$(cd "$1" && pwd)"
shift
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
export PATH="$HOME_DIR/zig:$PATH"
export LLVM_PROFILE_FILE="$WORK/raw/%4m.profraw"

(cd "$HOME_DIR/src" && SCRIPTC_NATIVE_PROFILE_GENERATE="$LLVM_PROFILE_FILE" \
  node --max-old-space-size=8192 --import tsx scripts/build-native-cli.mts "$WORK/native")
for round in 1 2 3; do
  for stage in "$@"; do
    (cd "$stage" && SCRIPTC_CACHE_DIR="$WORK/cache$round" \
      "$WORK/native/bin/scriptc" build --lib --profile profile.json -o "$WORK/core.a" >/dev/null 2>&1) || echo "didn't build: $stage" >&2
  done
done
LLVM_PROFILE_FILE="$WORK/merge.profraw" "$WORK/native/bin/scriptc" merge-profiles -o "$WORK/cli.profdata" "$WORK"/raw/*.profraw
tar -cJf "$HERE/cli.profdata.tar.xz" -C "$WORK" cli.profdata
ls -l "$HERE/cli.profdata.tar.xz"
