#!/usr/bin/env bash
# Builds the on-device engine behind voice typing as one static library per ABI the app ships, libspeech.a, into
# app/src/main/cpp/tinyasr/: tinyasr (github.com/dkaraush/tinyasr) recognizes the speech and tinylid
# (github.com/dkaraush/tinylid) tells Persian from English; both GPL-3.0-or-later. engine/ joins the two into one
# library (one copy of Rust's standard library). Gradle links it into libpanbehspeech.so when it's there; without it
# the app builds as before and voice typing stays hidden.
#
#   android/tinyasr/build.sh            needs git, rustup and cargo (no NDK: a static library isn't linked here)
#
# The Rust code is compiled for the Android targets with rustc's own prebuilt standard library; the NDK links it later.
set -euo pipefail

# the revisions; the model files (res/values/speech.xml) come from tinyasr's commit (its tinylid.bin is tinylid's)
TINYASR_COMMIT=70ba462fabf7683f1da0252f8223a94396aca4f6
TINYLID_COMMIT=64739ceb84a49d2b57bf2b017ac5a70cb6659a4f

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT="$HERE/../app/src/main/cpp/tinyasr"

# Only the source of that one commit: no history, and none of the model files (tinyasr's models/ is about 1 GB) or
# web builds, which the app downloads or doesn't use.
fetch() { # repo url, commit, directory
  if [ "$(git -C "$3" rev-parse HEAD 2>/dev/null || true)" != "$2" ]; then
    rm -rf "$3"
    git init -q "$3"
    git -C "$3" remote add origin "$1"
    git -C "$3" sparse-checkout set --no-cone '/*' '!/models/' '!/web/' '!*.gz'
    git -C "$3" fetch -q --depth 1 --filter=blob:none origin "$2"
    git -C "$3" checkout -q FETCH_HEAD
  fi
}
fetch https://github.com/dkaraush/tinyasr "$TINYASR_COMMIT" "$HERE/src"
fetch https://github.com/dkaraush/tinylid "$TINYLID_COMMIT" "$HERE/tinylid"

# ABI -> Rust target. armeabi-v7a: tinyasr's 32-bit kernels are NEON, which every armeabi-v7a device has (NDK r21+)
declare -A TARGETS=(
  [arm64-v8a]=aarch64-linux-android
  [armeabi-v7a]=armv7-linux-androideabi
  [x86_64]=x86_64-linux-android
)
rustup target add "${TARGETS[@]}" >/dev/null

mkdir -p "$OUT/include"
cp "$HERE/src/include/tinyasr.h" "$HERE/tinylid/include/tinylid.h" "$OUT/include/"
for abi in "${!TARGETS[@]}"; do
  t=${TARGETS[$abi]}
  flags=""
  [ "$abi" = armeabi-v7a ] && flags="-C target-feature=+neon"
  echo "speech engine: $abi ($t)"
  RUSTFLAGS="$flags" cargo build --quiet --release --target "$t" --manifest-path "$HERE/engine/Cargo.toml" --target-dir "$HERE/target"
  mkdir -p "$OUT/$abi"
  rm -f "$OUT/$abi/libtinyasr.a" # the library's name before tinylid joined it
  cp "$HERE/target/$t/release/libspeech.a" "$OUT/$abi/"
done
echo "speech engine: built into $OUT"
