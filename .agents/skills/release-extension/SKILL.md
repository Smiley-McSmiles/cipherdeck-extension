---
name: release-extension
description: >-
  Build, test, and publish a new release of the CipherDeck Firefox and Chrome
  extensions (WASM + MV3 packages). Use when bumping extension versions,
  rebuilding the WASM bridge, or creating a GitHub release.
---

# Release CipherDeck Browser Extensions

## Prerequisites (Fedora)
- System packages: `nodejs`, `zip`, `clang` (required by `zstd-sys` for `wasm32-unknown-unknown`), `rustup`.
- Rust target & tool: `rustup target add wasm32-unknown-unknown` and `cargo install wasm-pack`.

## Steps
1. **Bump versions** consistently across:
   - `manifest.json` (`version`)
   - `manifest.chrome.json` (`version`)
   - `build.sh` (`OUT_FF`, `OUT_CR_ZIP`)
   - `tests/extension.test.mjs` (version assertions, if present)
2. **Verify `wasm/Cargo.toml`:** Ensure `vault-core` points to `../../cipherdeck/crates/vault-core` (lowercase `cipherdeck`).
3. **Build & test:** Run `./build.sh` from the extension root. Confirm `wasm-pack` succeeds, `node --check` passes on `src/*.js`, `node --test tests/extension.test.mjs` passes, and `dist/cipherdeck-firefox-<ver>.xpi` + `dist/cipherdeck-chrome-<ver>.zip` are created.
4. **Tag & release:** Push `main`, create annotated tag `v<ver>`, and run `gh release create v<ver>` attaching both the `.xpi` and `.zip` from `dist/`.
