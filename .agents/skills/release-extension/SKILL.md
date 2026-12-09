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
1. **Bump versions** consistently across `manifest.json`, `manifest.chrome.json`, `build.sh` (`OUT_FF`, `OUT_CR_ZIP`), and `tests/extension.test.mjs`. Check `git describe --tags --abbrev=0` first and increment by one **patch** version unless instructed otherwise.
2. **Verify `wasm/Cargo.toml`:** Ensure `vault-core` points to `../../cipherdeck/crates/vault-core` (lowercase `cipherdeck`). For clean-room WASM builds, clone core as lowercase `cipherdeck`: `git clone --branch <core-tag> https://github.com/Smiley-McSmiles/CipherDeck.git cipherdeck`.
3. **Build & test:** Run `./build.sh` from the extension root and explicitly validate ES module files with `node --input-type=module --check < src/crypto_bridge.js` and `src/sync_client.js` (plain `node --check` misses duplicate ESM exports rejected by Mozilla Add-ons). Confirm `wasm-pack` succeeds, `node --test tests/extension.test.mjs` passes, and `dist/cipherdeck-firefox-<ver>.xpi` + `dist/cipherdeck-chrome-<ver>.zip` are created.
4. **Tag & release:** Push `main`, create annotated tag `v<ver>`, and run `gh release create v<ver>` attaching both the `.xpi` and `.zip` from `dist/`.
