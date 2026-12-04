use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;
use vault_core::{
    decrypt_vault, encrypt_vault, merge_vaults, Card, CardKind, Credentials, CustomFieldValue,
    Hlc, KdfParams, LwwField, MergeOptions, SourceVaultInput, Vault,
};
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

fn make_creds(password: &str, keyfile: Option<&[u8]>) -> Credentials {
    Credentials {
        password: Zeroizing::new(password.to_string()),
        keyfile_bytes: keyfile.filter(|k| !k.is_empty()).map(|k| Zeroizing::new(k.to_vec())),
    }
}

fn kdf_from_str(preset: Option<&str>) -> KdfParams {
    match preset {
        Some("balanced") => KdfParams::balanced(),
        Some("fast") => KdfParams::test_fast(),
        _ => KdfParams::strong(),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomFieldDto {
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub value: String,
    #[serde(default)]
    pub secret: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AttachmentDto {
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub blake3_hex: String,
    #[serde(default)]
    pub filename: String,
    #[serde(default)]
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CardDto {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub folder: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub favorite: bool,
    #[serde(default)]
    pub custom_fields: Vec<CustomFieldDto>,
    #[serde(default)]
    pub attachments: Vec<AttachmentDto>,
    #[serde(default)]
    pub totp_secret: String,
    #[serde(default)]
    pub deleted: bool,
    #[serde(default)]
    pub updated_at: u64,
}

fn card_to_dto(card: &Card) -> CardDto {
    let kind = match card.kind.value {
        CardKind::Login => "login",
        CardKind::Note => "note",
    };
    let max_custom_hlc = card
        .custom_fields
        .values()
        .map(|f| f.hlc.unix_ms)
        .max()
        .unwrap_or(0);
    let updated_at = [
        card.title.hlc.unix_ms,
        card.username.hlc.unix_ms,
        card.password.hlc.unix_ms,
        card.url.hlc.unix_ms,
        card.notes_markdown.hlc.unix_ms,
        max_custom_hlc,
        card.created_at_ms,
    ]
    .into_iter()
    .max()
    .unwrap_or(card.created_at_ms);

    let custom_fields = card
        .custom_fields
        .iter()
        .map(|(k, f)| CustomFieldDto {
            key: k.clone(),
            value: f.value.value.clone(),
            secret: f.value.secret,
        })
        .collect();

    let attachments = card
        .active_attachments()
        .map(|(k, att)| AttachmentDto {
            key: k.to_string(),
            blake3_hex: att.blake3_hex.clone(),
            filename: att.filename.clone(),
            size: att.size,
        })
        .collect();

    CardDto {
        id: card.id.to_string(),
        kind: kind.to_string(),
        title: card.title.value.clone(),
        username: card.username.value.clone(),
        password: card.password.value.clone(),
        email: card.email.value.clone(),
        url: card.url.value.clone(),
        notes: card.notes_markdown.value.clone(),
        folder: card.folder.value.clone(),
        tags: card.tags.value.clone(),
        favorite: card.favorite.value,
        custom_fields,
        attachments,
        totp_secret: card
            .totp
            .value
            .as_ref()
            .map(|t| t.secret.clone())
            .unwrap_or_default(),
        deleted: card.is_deleted(),
        updated_at,
    }
}

#[wasm_bindgen]
pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

#[wasm_bindgen]
pub fn create_new_vault_json(
    name: &str,
    password: &str,
    keyfile: Option<Vec<u8>>,
    kdf_preset: Option<String>,
) -> Result<String, JsValue> {
    let mut vault = Vault::new(name, "Firefox Extension");
    let creds = make_creds(password, keyfile.as_deref());
    let kdf = kdf_from_str(kdf_preset.as_deref());
    let encrypted =
        encrypt_vault(&mut vault, &creds, kdf).map_err(|e| JsValue::from_str(&e.to_string()))?;

    let out = serde_json::json!({
        "vault": vault,
        "bytes": encrypted,
        "sha256": sha256_hex(&encrypted),
    });
    Ok(out.to_string())
}

#[wasm_bindgen]
pub fn decrypt_cdeck_json(
    bytes: &[u8],
    password: &str,
    keyfile: Option<Vec<u8>>,
) -> Result<String, JsValue> {
    let creds = make_creds(password, keyfile.as_deref());
    let dec = decrypt_vault(bytes, &creds).map_err(|e| JsValue::from_str(&e.to_string()))?;
    serde_json::to_string(&dec.vault).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn encrypt_cdeck_bytes(
    vault_json: &str,
    password: &str,
    keyfile: Option<Vec<u8>>,
    kdf_preset: Option<String>,
) -> Result<Vec<u8>, JsValue> {
    let mut vault: Vault =
        serde_json::from_str(vault_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let creds = make_creds(password, keyfile.as_deref());
    let kdf = kdf_from_str(kdf_preset.as_deref());
    encrypt_vault(&mut vault, &creds, kdf).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn list_cards_json(vault_json: &str) -> Result<String, JsValue> {
    let vault: Vault =
        serde_json::from_str(vault_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let list: Vec<CardDto> = vault.cards.values().map(card_to_dto).collect();
    serde_json::to_string(&list).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn upsert_card_in_vault_json(vault_json: &str, card_json: &str) -> Result<String, JsValue> {
    let mut vault: Vault =
        serde_json::from_str(vault_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let dto: CardDto =
        serde_json::from_str(card_json).map_err(|e| JsValue::from_str(&e.to_string()))?;

    let dev_id = vault.device_id;
    let dev_name = vault.device_name.clone();
    let kind = if dto.kind == "note" {
        CardKind::Note
    } else {
        CardKind::Login
    };

    let uuid = Uuid::parse_str(&dto.id).unwrap_or_else(|_| Uuid::new_v4());
    let card = vault.cards.entry(uuid).or_insert_with(|| {
        let mut c = Card::new(kind, dev_id, &dev_name, dto.title.clone());
        c.id = uuid;
        c
    });

    const MAX_HIST: usize = 16;
    card.kind.set(kind, dev_id, &dev_name, MAX_HIST);
    card.title.set(dto.title, dev_id, &dev_name, MAX_HIST);
    card.username.set(dto.username, dev_id, &dev_name, MAX_HIST);
    card.password.set(dto.password, dev_id, &dev_name, MAX_HIST);
    card.email.set(dto.email, dev_id, &dev_name, MAX_HIST);
    card.url.set(dto.url, dev_id, &dev_name, MAX_HIST);
    card.notes_markdown
        .set(dto.notes, dev_id, &dev_name, MAX_HIST);
    card.folder.set(dto.folder, dev_id, &dev_name, MAX_HIST);
    card.tags.set(dto.tags, dev_id, &dev_name, MAX_HIST);
    card.favorite.set(dto.favorite, dev_id, &dev_name, MAX_HIST);
    let mut new_custom = std::collections::BTreeMap::new();
    for cf in dto.custom_fields {
        let k = cf.key.trim().to_string();
        if k.is_empty() {
            continue;
        }
        let val = CustomFieldValue {
            value: cf.value,
            secret: cf.secret,
        };
        if let Some(mut existing) = card.custom_fields.remove(&k) {
            existing.set(val, dev_id, &dev_name, MAX_HIST);
            new_custom.insert(k, existing);
        } else {
            new_custom.insert(k, LwwField::new(val, Hlc::now(dev_id), &dev_name));
        }
    }
    card.custom_fields = new_custom;
    let parsed_totp = parse_totp_input(&dto.totp_secret);
    if card.totp.value != parsed_totp {
        card.totp.set(parsed_totp, dev_id, &dev_name, MAX_HIST);
    }
    card.deleted = None;

    serde_json::to_string(&vault).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn delete_card_in_vault_json(vault_json: &str, card_id: &str) -> Result<String, JsValue> {
    let mut vault: Vault =
        serde_json::from_str(vault_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    if let Ok(uuid) = Uuid::parse_str(card_id) {
        let dev_id = vault.device_id;
        if let Some(card) = vault.cards.get_mut(&uuid) {
            card.mark_deleted(dev_id);
        }
    }
    serde_json::to_string(&vault).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn restore_card_in_vault_json(vault_json: &str, card_id: &str) -> Result<String, JsValue> {
    let mut vault: Vault =
        serde_json::from_str(vault_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    if let Ok(uuid) = Uuid::parse_str(card_id) {
        let dev_id = vault.device_id;
        let dev_name = vault.device_name.clone();
        if let Some(card) = vault.cards.get_mut(&uuid) {
            card.restore(dev_id, &dev_name);
        }
    }
    serde_json::to_string(&vault).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn purge_card_in_vault_json(vault_json: &str, card_id: &str) -> Result<String, JsValue> {
    let mut vault: Vault =
        serde_json::from_str(vault_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    if let Ok(uuid) = Uuid::parse_str(card_id) {
        vault.purge_card(uuid);
    }
    serde_json::to_string(&vault).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn add_attachment_in_vault_json(
    vault_json: &str,
    card_id: &str,
    filename: &str,
    bytes: &[u8],
) -> Result<String, JsValue> {
    let mut vault: Vault =
        serde_json::from_str(vault_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let uuid = Uuid::parse_str(card_id).map_err(|e| JsValue::from_str(&e.to_string()))?;
    vault
        .add_attachment(uuid, filename, bytes.to_vec())
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    serde_json::to_string(&vault).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn remove_attachment_in_vault_json(
    vault_json: &str,
    card_id: &str,
    key: &str,
) -> Result<String, JsValue> {
    let mut vault: Vault =
        serde_json::from_str(vault_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let uuid = Uuid::parse_str(card_id).map_err(|e| JsValue::from_str(&e.to_string()))?;
    vault.remove_attachment(uuid, key);
    serde_json::to_string(&vault).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn get_attachment_bytes(vault_json: &str, blake3_hex: &str) -> Result<Vec<u8>, JsValue> {
    let vault: Vault =
        serde_json::from_str(vault_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    vault
        .blobs
        .get(blake3_hex)
        .cloned()
        .ok_or_else(|| JsValue::from_str("Attachment blob not found"))
}

#[wasm_bindgen]
pub fn merge_cdeck_with_remote_json(
    local_vault_json: &str,
    remote_bytes: &[u8],
    password: &str,
    keyfile: Option<Vec<u8>>,
    kdf_preset: Option<String>,
) -> Result<String, JsValue> {
    let local_vault: Vault =
        serde_json::from_str(local_vault_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let creds = make_creds(password, keyfile.as_deref());
    let remote_dec = decrypt_vault(remote_bytes, &creds)
        .map_err(|e| JsValue::from_str(&format!("Remote decrypt failed: {e}")))?;

    let inputs = [
        SourceVaultInput {
            label: "Local".to_string(),
            vault: local_vault.clone(),
        },
        SourceVaultInput {
            label: "Remote".to_string(),
            vault: remote_dec.vault,
        },
    ];
    let mut outcome = merge_vaults(
        &inputs,
        None,
        &local_vault.device_name,
        &MergeOptions::default(),
    );

    let temp_dev_id = outcome.merged.device_id;
    if temp_dev_id != local_vault.device_id {
        outcome.merged.trusted_devices.remove(&temp_dev_id);
        outcome.merged.device_id = local_vault.device_id;
        outcome.merged.signing_seed = local_vault.signing_seed;
        outcome.merged.pq_signing_seed = local_vault.pq_signing_seed;
    }
    if outcome.merged.sync_config.is_none() {
        outcome.merged.sync_config = local_vault.sync_config;
    }

    let kdf = kdf_from_str(kdf_preset.as_deref());
    let merged_bytes = encrypt_vault(&mut outcome.merged, &creds, kdf)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;

    let out = serde_json::json!({
        "vault": outcome.merged,
        "bytes": merged_bytes,
        "sha256": sha256_hex(&merged_bytes),
    });
    Ok(out.to_string())
}

fn parse_totp_input(raw: &str) -> Option<vault_core::TotpConfig> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.starts_with("otpauth://") {
        vault_core::parse_otpauth_uri(trimmed).ok()
    } else if vault_core::decode_base32(trimmed).is_ok() {
        Some(vault_core::TotpConfig {
            secret: trimmed.to_ascii_uppercase(),
            issuer: String::new(),
            account: String::new(),
            algorithm: vault_core::TotpAlgorithm::Sha1,
            digits: 6,
            period: 30,
        })
    } else {
        None
    }
}

#[wasm_bindgen]
pub fn generate_totp_json(secret_or_uri: &str, unix_secs: u64) -> Result<String, JsValue> {
    let cfg = parse_totp_input(secret_or_uri)
        .ok_or_else(|| JsValue::from_str("Invalid TOTP secret or otpauth URI"))?;
    let code = vault_core::generate_totp(&cfg, unix_secs)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    Ok(serde_json::json!({
        "code": code.code,
        "remaining_secs": code.remaining_secs,
        "period": code.period,
    })
    .to_string())
}
