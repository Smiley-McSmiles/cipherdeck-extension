let wasmMod = null;
let wasmInitPromise = null;

export async function ensureWasmReady() {
  if (wasmMod) return wasmMod;
  if (!wasmInitPromise) {
    wasmInitPromise = (async () => {
      try {
        const mod = await import("../pkg/cipherdeck_wasm.js");
        if (typeof mod.default === "function") {
          await mod.default();
        }
        wasmMod = mod;
        return mod;
      } catch (err) {
        wasmInitPromise = null;
        throw new Error(
          `CipherDeck WASM module (pkg/cipherdeck_wasm.js) is not built yet. Run ./build-wasm.sh first. (${err?.message || err})`
        );
      }
    })();
  }
  return wasmInitPromise;
}

export async function sha256Hex(bytes) {
  const mod = await ensureWasmReady();
  return mod.sha256_hex(bytes);
}

export async function createNewVault(name, password, keyfileBytes = null, kdfPreset = "strong") {
  const mod = await ensureWasmReady();
  const parsed = JSON.parse(mod.create_new_vault_json(name, password, keyfileBytes, kdfPreset));
  return {
    vault: parsed.vault,
    bytes: new Uint8Array(parsed.bytes),
    sha256: parsed.sha256,
  };
}

export async function decryptCdeck(bytes, password, keyfileBytes = null) {
  const mod = await ensureWasmReady();
  return JSON.parse(mod.decrypt_cdeck_json(bytes, password, keyfileBytes));
}

export async function encryptCdeck(vault, password, keyfileBytes = null, kdfPreset = "strong") {
  const mod = await ensureWasmReady();
  return new Uint8Array(
    mod.encrypt_cdeck_bytes(JSON.stringify(vault), password, keyfileBytes, kdfPreset)
  );
}

export async function listCards(vault) {
  const mod = await ensureWasmReady();
  return JSON.parse(mod.list_cards_json(JSON.stringify(vault)));
}

export async function upsertCardInVault(vault, cardDto) {
  const mod = await ensureWasmReady();
  return JSON.parse(mod.upsert_card_in_vault_json(JSON.stringify(vault), JSON.stringify(cardDto)));
}

export async function deleteCardInVault(vault, cardId) {
  const mod = await ensureWasmReady();
  return JSON.parse(mod.delete_card_in_vault_json(JSON.stringify(vault), cardId));
}

export async function mergeCdeckWithRemote(localVault, remoteBytes, password, keyfileBytes = null, kdfPreset = "strong") {
  const mod = await ensureWasmReady();
  const parsed = JSON.parse(
    mod.merge_cdeck_with_remote_json(
      JSON.stringify(localVault),
      remoteBytes,
      password,
      keyfileBytes,
      kdfPreset
    )
  );
  return {
    vault: parsed.vault,
    bytes: new Uint8Array(parsed.bytes),
    sha256: parsed.sha256,
  };
}
