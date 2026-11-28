#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.cargo/bin:$PATH"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

if command -v wasm-pack >/dev/null 2>&1; then
  ./build-wasm.sh
elif [[ ! -f pkg/cipherdeck_wasm.js ]]; then
  echo "Warning: wasm-pack not found and pkg/cipherdeck_wasm.js is not built yet."
  echo "Packaging extension skeleton; run ./build-wasm.sh before loading in Firefox."
fi

node --test tests/extension.test.mjs

mkdir -p dist
OUT="dist/cipherdeck-firefox-0.1.0.xpi"
rm -f "$OUT"

INCLUDE=(manifest.json assets src)
if [[ -d pkg ]]; then
  INCLUDE+=(pkg)
fi

zip -r "$OUT" "${INCLUDE[@]}" -x "*.DS_Store"
echo "Packaged $OUT"
