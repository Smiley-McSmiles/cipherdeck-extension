import initWasm, * as wasmExports from "../pkg/cipherdeck_wasm.js";

let wasmInitPromise = null;

export async function ensureWasmReady() {
  if (!wasmInitPromise) {
    wasmInitPromise = (async () => {
      await initWasm();
      return wasmExports;
    })().catch((err) => {
      wasmInitPromise = null;
      throw new Error(
        `Failed to initialize CipherDeck WASM module: ${err?.message || err}`
      );
    });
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

export async function generateTotp(secretOrUri, unixSecs = Math.floor(Date.now() / 1000)) {
  const mod = await ensureWasmReady();
  return JSON.parse(mod.generate_totp_json(secretOrUri, BigInt(unixSecs)));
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

export async function restoreCardInVault(vault, cardId) {
  const mod = await ensureWasmReady();
  return JSON.parse(mod.restore_card_in_vault_json(JSON.stringify(vault), cardId));
}

export async function purgeCardInVault(vault, cardId) {
  const mod = await ensureWasmReady();
  return JSON.parse(mod.purge_card_in_vault_json(JSON.stringify(vault), cardId));
}

export async function addAttachmentInVault(vault, cardId, filename, bytes) {
  const mod = await ensureWasmReady();
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return JSON.parse(
    mod.add_attachment_in_vault_json(JSON.stringify(vault), cardId, filename, u8)
  );
}

export async function removeAttachmentInVault(vault, cardId, key) {
  const mod = await ensureWasmReady();
  return JSON.parse(mod.remove_attachment_in_vault_json(JSON.stringify(vault), cardId, key));
}

export async function getAttachmentBytes(vault, blake3Hex) {
  const mod = await ensureWasmReady();
  return new Uint8Array(mod.get_attachment_bytes(JSON.stringify(vault), blake3Hex));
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

export async function generateTotp(secretOrUri, unixSecs = Math.floor(Date.now() / 1000)) {
  const mod = await ensureWasmReady();
  return JSON.parse(mod.generate_totp_json(secretOrUri, BigInt(unixSecs)));
}
