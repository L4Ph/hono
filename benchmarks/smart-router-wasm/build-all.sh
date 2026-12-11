#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
zig=${ZIG:-zig}
asc=${ASC:-asc}

(cd "$here/rust" && cargo build --target wasm32-unknown-unknown --release)
(cd "$here/tinygo" && tinygo build -target=wasm-unknown -o smartrouter.wasm .)
(cd "$here/moonbit" && moon build --target wasm-gc --release)
(cd "$here/c" && "$zig" cc -target wasm32-freestanding -nostdlib -fno-sanitize=all \
  -Wl,--no-entry -Wl,--export-memory \
  -Wl,--export=buffer_ptr -Wl,--export=result_ptr -Wl,--export=add \
  -Wl,--export=finalize -Wl,--export=match_path -Wl,--export=match_id \
  -Wl,--initial-memory=8388608 -o router.wasm router.c)
(cd "$here/zig" && "$zig" build-exe router.zig -target wasm32-freestanding -fno-entry -O ReleaseFast \
  --export=buffer_ptr --export=result_ptr --export=add --export=finalize \
  --export=match_path --export=match_id --initial-memory=8388608 -femit-bin=router.wasm)
(cd "$here/assembly" && "$asc" router.ts -O3 --noAssert -o router.wasm)
