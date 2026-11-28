#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.cargo/bin:$PATH"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR/wasm"

if ! command -v wasm-pack >/dev/null 2>&1; then
  echo "Error: wasm-pack is not installed."
  echo "Install Rust wasm32 target + wasm-pack:"
  echo "  rustup target add wasm32-unknown-unknown"
  echo "  cargo install wasm-pack"
  exit 1
fi

wasm-pack build --target web --out-dir ../pkg --release
echo "Built WASM module into $SCRIPT_DIR/pkg/"
