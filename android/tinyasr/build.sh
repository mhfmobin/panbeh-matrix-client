#!/usr/bin/env bash
# Builds tinyasr (github.com/dkaraush/tinyasr, GPL-3.0-or-later), the on-device speech recognizer behind voice typing,
# as a static library for each ABI the app ships, into app/src/main/cpp/tinyasr/. Gradle links it into
# libpanbehspeech.so when it's there; without it the app builds as before and voice typing stays hidden.
#
#   android/tinyasr/build.sh            needs git, rustup and cargo (no NDK: a static library isn't linked here)
#
# The Rust code is compiled for the Android targets with rustc's own prebuilt standard library; the NDK links it later.
set -euo pipefail

# the engine revision; the model files (res/values/speech.xml) come from the same commit
COMMIT=70ba462fabf7683f1da0252f8223a94396aca4f6
REPO=https://github.com/dkaraush/tinyasr

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="$HERE/src"
OUT="$HERE/../app/src/main/cpp/tinyasr"

if [ "$(git -C "$SRC" rev-parse HEAD 2>/dev/null || true)" != "$COMMIT" ]; then
  rm -rf "$SRC"
  git init -q "$SRC"
  git -C "$SRC" remote add origin "$REPO"
  git -C "$SRC" fetch -q --depth 1 origin "$COMMIT"
  git -C "$SRC" checkout -q FETCH_HEAD
fi

# ABI -> Rust target. armeabi-v7a: tinyasr's 32-bit kernels are NEON, which every armeabi-v7a device has (NDK r21+)
declare -A TARGETS=(
  [arm64-v8a]=aarch64-linux-android
  [armeabi-v7a]=armv7-linux-androideabi
  [x86_64]=x86_64-linux-android
)
rustup target add "${TARGETS[@]}" >/dev/null

mkdir -p "$OUT/include"
cp "$SRC/include/tinyasr.h" "$OUT/include/"
for abi in "${!TARGETS[@]}"; do
  t=${TARGETS[$abi]}
  flags=""
  [ "$abi" = armeabi-v7a ] && flags="-C target-feature=+neon"
  echo "tinyasr: $abi ($t)"
  RUSTFLAGS="$flags" cargo build --quiet --release --features c-api --target "$t" --manifest-path "$SRC/Cargo.toml" --target-dir "$HERE/target"
  mkdir -p "$OUT/$abi"
  cp "$HERE/target/$t/release/libtinyasr.a" "$OUT/$abi/"
done
echo "tinyasr: built into $OUT"
