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

for f in src/*.js; do
  node --check "$f"
done

node --test tests/extension.test.mjs

mkdir -p dist
OUT_FF="dist/cipherdeck-firefox-0.1.0.xpi"
OUT_CR_ZIP="dist/cipherdeck-chrome-0.1.0.zip"
CR_DIR="dist/chrome"
rm -f "$OUT_FF" "$OUT_CR_ZIP"
rm -rf "$CR_DIR"

INCLUDE=(assets src)
if [[ -d pkg ]]; then
  INCLUDE+=(pkg)
fi

zip -r "$OUT_FF" manifest.json "${INCLUDE[@]}" -x "*.DS_Store"
echo "Packaged $OUT_FF"

mkdir -p "$CR_DIR"
cp manifest.chrome.json "$CR_DIR/manifest.json"
cp -r "${INCLUDE[@]}" "$CR_DIR/"
(cd "$CR_DIR" && zip -r "../cipherdeck-chrome-0.1.0.zip" . -x "*.DS_Store")
echo "Packaged $OUT_CR_ZIP (and unpacked at $CR_DIR/)"
