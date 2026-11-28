<div align="center">
  <img src="assets/icon.svg" alt="CipherDeck Icon" width="120" height="120" />
  <h1>CipherDeck Extension</h1>
  <p>
    <strong>Zero-knowledge encrypted <code>.cdeck</code> password &amp; Markdown note vault for Firefox</strong><br />
    Powered by Rust <code>vault-core</code> compiled to WebAssembly — with browser autofill, new-account capture, and CRDT merge-on-sync.
  </p>

  <p>
    <img src="https://img.shields.io/badge/Version-0.1.0-3584e4?style=for-the-badge" alt="Version 0.1.0" />
    <img src="https://img.shields.io/badge/Firefox-MV3-ff7139?style=for-the-badge&logo=firefox&logoColor=white" alt="Firefox MV3" />
    <img src="https://img.shields.io/badge/Chrome-MV3-4285f4?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Chrome MV3" />
    <img src="https://img.shields.io/badge/WASM-vault--core-654ff0?style=for-the-badge&logo=webassembly&logoColor=white" alt="WASM vault-core" />
    <img src="https://img.shields.io/badge/Sync-cipherdeck--server-62a0ea?style=for-the-badge" alt="Sync cipherdeck-server" />
    <img src="https://img.shields.io/badge/License-MIT-2ec27e?style=for-the-badge" alt="MIT License" />
  </p>
</div>

---

## Features

- **100% Native `.cdeck` Cryptography (WASM)** — Compiles [`vault-core`](https://github.com/Smiley-McSmiles/CipherDeck) (`Argon2id` + `BLAKE3` keyfile + `HKDF-SHA512` + `AES-256-GCM` + `XChaCha20-Poly1305` + `Ed25519` + 4 KiB padding) directly to WebAssembly.
- **Browser Autofill** — Focus any username, email, or password field for an inline matching-account dropdown, or click **Fill** from the popup.
- **Prompted New-Account Save &amp; Sync** — Submitting a login or signup form for an account not already in CipherDeck prompts to **Save &amp; Sync** straight into your `.cdeck` vault (or queues on the toolbar badge if locked).
- **CRDT Merge-on-Sync (`cipherdeck-server`)** — Connects to [`cipherdeck-server`](https://github.com/Smiley-McSmiles/cipherdeck-server) using `If-Match` / `If-None-Match: *` and merges concurrent edits across Linux, Android, and Firefox without overwriting.
- **Automatic Backups &amp; Embedded `sync_config`** — Supports **Off / Manual**, **Daily** (`browser.alarms`), and **After every new account or edit**, plus optional encrypted `sync_config` embedded inside `.cdeck`.
- **Keyboard-Friendly &amp; Secure** — `Enter`-key submission across unlock/login/edit forms, CSPRNG password generator, 15-minute auto-lock, and 30-second clipboard auto-clear.

---

## Connecting to `cipherdeck-server`

1. Open the CipherDeck popup → **Sync to CipherDeck Sync Server** (or click the **☁** icon in the toolbar).
2. Enter your **Server URL** (e.g. `https://vault.example.com`).
3. Enter your **Sync Username** and **Sync Password** → click **Sign In &amp; Fetch Token** *(keep your Sync Password separate from your Vault Master Password)*.
4. Click **Browse** to pick your remote vault (or enter a new **Vault ID**), then click **Pull &amp; Unlock Remote Vault** (or **Sync &amp; Merge Now** if a local vault is already open).

---

## Build from Source

`wasm/Cargo.toml` references `../CipherDeck/crates/vault-core` as a sibling directory:

```bash
git clone https://github.com/Smiley-McSmiles/CipherDeck.git
git clone https://github.com/Smiley-McSmiles/cipherdeck-extension.git
cd cipherdeck-extension

# Install wasm32 target & wasm-pack (Fedora: sudo dnf install -y rust-std-static-wasm32-unknown-unknown)
cargo install wasm-pack

# Build WASM module, run unit tests, and package dist/cipherdeck-firefox-0.1.0.xpi
./build.sh
```

---

## Installing in Chrome / Chromium / Brave

1. Run `./build.sh` (creates `dist/chrome/` and `dist/cipherdeck-chrome-0.1.0.zip`).
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select `dist/chrome/` (or upload `dist/cipherdeck-chrome-0.1.0.zip` to the Chrome Web Store).

---

## Installing in Firefox

- **Temporary (Testing):** Open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** → select `manifest.json` (after running `./build.sh`).
- **Permanent (Firefox Release):** Submit `dist/cipherdeck-firefox-0.1.0.xpi` to [Mozilla Add-ons](https://addons.mozilla.org/developers/addon/submit/) (listed or unlisted self-distribution) for Mozilla signing.
- **Permanent (Firefox Developer Edition / Nightly / LibreWolf):** Set `xpinstall.signatures.required` to `false` in `about:config`, then install `dist/cipherdeck-firefox-0.1.0.xpi` via `about:addons` → **Install Add-on From File…**.

---

## License

Licensed under the [MIT License](LICENSE).
