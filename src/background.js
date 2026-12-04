import {
  CipherDeckSyncClient,
  HttpStatusError,
  extractHostname,
  isNewOrChangedCredential,
  matchAccountsForHost,
} from "./sync_client.js";
import {
  addAttachmentInVault,
  createNewVault,
  decryptCdeck,
  deleteCardInVault,
  encryptCdeck,
  generateTotp,
  getAttachmentBytes,
  listCards,
  mergeCdeckWithRemote,
  purgeCardInVault,
  removeAttachmentInVault,
  restoreCardInVault,
  sha256Hex,
  upsertCardInVault,
} from "./crypto_bridge.js";

const ext = globalThis.browser ?? globalThis.chrome;
const syncClient = new CipherDeckSyncClient();
const DAILY_ALARM = "cipherdeck-daily-sync";
const AUTOLOCK_ALARM = "cipherdeck-autolock";

// Unlocked state held strictly in background RAM (+ storage.session for Chrome MV3 SW restarts)
let unlocked = {
  vault: null,
  password: null,
  keyfileBytes: null,
  rawBytes: null,
};

async function persistSession() {
  if (!ext.storage?.session) return;
  if (!unlocked.vault || !unlocked.password) {
    await ext.storage.session.remove(["unlockedSession"]).catch(() => {});
    return;
  }
  await ext.storage.session
    .set({
      unlockedSession: {
        vault: unlocked.vault,
        password: unlocked.password,
        keyfileB64: unlocked.keyfileBytes ? bytesToBase64(unlocked.keyfileBytes) : null,
        rawB64: unlocked.rawBytes ? bytesToBase64(unlocked.rawBytes) : null,
      },
    })
    .catch(() => {});
}

async function hydrateSession() {
  if (unlocked.vault || !ext.storage?.session) return;
  const data = await ext.storage.session.get(["unlockedSession"]).catch(() => ({}));
  const s = data?.unlockedSession;
  if (s?.vault && s?.password) {
    unlocked = {
      vault: s.vault,
      password: s.password,
      keyfileBytes: s.keyfileB64 ? base64ToBytes(s.keyfileB64) : null,
      rawBytes: s.rawB64 ? base64ToBytes(s.rawB64) : null,
    };
  }
}

let pendingSaves = new Map(); // tabId -> { url, hostname, title, username, password, createdAt }
let onEditTimer = null;

function bytesToBase64(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function getStorage() {
  const data = await ext.storage.local.get([
    "vaultB64",
    "vaultSha256",
    "syncConfig",
    "neverSaveHosts",
    "autoLockMinutes",
  ]);
  return {
    vaultBytes: data.vaultB64 ? base64ToBytes(data.vaultB64) : null,
    vaultSha256: data.vaultSha256 || null,
    syncConfig: {
      serverUrl: "",
      username: "",
      authToken: "",
      vaultId: "default",
      syncMode: "off", // off | daily | on_edit
      embedSyncConfig: false,
      lastSyncSha256: null,
      lastSyncAt: null,
      lastStatus: "Never synced",
      ...(data.syncConfig || {}),
    },
    neverSaveHosts: Array.isArray(data.neverSaveHosts) ? data.neverSaveHosts : [],
    autoLockMinutes: typeof data.autoLockMinutes === "number" ? data.autoLockMinutes : 15,
  };
}

async function saveVaultBytesLocally(bytes, sha = null) {
  const computedSha = sha || (await sha256Hex(bytes));
  unlocked.rawBytes = bytes;
  await ext.storage.local.set({
    vaultB64: bytesToBase64(bytes),
    vaultSha256: computedSha,
  });
  await persistSession();
  return computedSha;
}

async function updateSyncConfig(patch) {
  const { syncConfig } = await getStorage();
  const next = { ...syncConfig, ...patch };
  await ext.storage.local.set({ syncConfig: next });
  await configureAlarms(next.syncMode);
  return next;
}

async function configureAlarms(syncMode) {
  await ext.alarms.clear(DAILY_ALARM);
  if (syncMode === "daily") {
    ext.alarms.create(DAILY_ALARM, { periodInMinutes: 60 * 24 });
  }
}

function resetAutoLockTimer(minutes = 15) {
  ext.alarms.clear(AUTOLOCK_ALARM);
  if (unlocked.vault && minutes > 0) {
    ext.alarms.create(AUTOLOCK_ALARM, { delayInMinutes: minutes });
  }
}

function lockVault() {
  unlocked = { vault: null, password: null, keyfileBytes: null, rawBytes: null };
  ext.alarms.clear(AUTOLOCK_ALARM);
  if (ext.storage?.session) {
    ext.storage.session.remove(["unlockedSession"]).catch(() => {});
  }
}

function scheduleOnEditSync() {
  if (onEditTimer) clearTimeout(onEditTimer);
  onEditTimer = setTimeout(async () => {
    const { syncConfig } = await getStorage();
    if (syncConfig.syncMode === "on_edit" && syncConfig.serverUrl && syncConfig.authToken) {
      await performSync({ unlockedOnly: true }).catch(() => {});
    }
  }, 2000);
}

async function performSync({ unlockedOnly = false } = {}) {
  const { vaultBytes, syncConfig } = await getStorage();
  if (!syncConfig.serverUrl || !syncConfig.authToken) {
    throw new Error("Configure Server URL and Auth Token first");
  }

  // Locked background sync: only safe if remote has not diverged from lastSyncSha256
  if (!unlocked.vault) {
    if (unlockedOnly) throw new Error("Vault locked");
    if (!vaultBytes) throw new Error("No local vault found");
    const remoteMeta = await syncClient.getMeta(
      syncConfig.serverUrl,
      syncConfig.authToken,
      syncConfig.vaultId
    );
    if (!remoteMeta) {
      const meta = await syncClient.uploadVault(
        syncConfig.serverUrl,
        syncConfig.authToken,
        syncConfig.vaultId,
        vaultBytes,
        { ifNoneMatchStar: true }
      );
      await updateSyncConfig({
        lastSyncSha256: meta.sha256,
        lastSyncAt: new Date().toISOString(),
        lastStatus: `Backed up rev ${meta.revision}`,
      });
      return meta;
    }
    if (syncConfig.lastSyncSha256 && remoteMeta.sha256 === syncConfig.lastSyncSha256) {
      const meta = await syncClient.uploadVault(
        syncConfig.serverUrl,
        syncConfig.authToken,
        syncConfig.vaultId,
        vaultBytes,
        { ifMatchSha: remoteMeta.sha256 }
      );
      await updateSyncConfig({
        lastSyncSha256: meta.sha256,
        lastSyncAt: new Date().toISOString(),
        lastStatus: `Synced rev ${meta.revision}`,
      });
      return meta;
    }
    await updateSyncConfig({
      lastStatus: "Remote vault updated — unlock extension to CRDT-merge",
    });
    return null;
  }

  // Unlocked CRDT merge-on-sync
  let attempts = 0;
  while (attempts < 3) {
    attempts += 1;
    const remoteMeta = await syncClient.getMeta(
      syncConfig.serverUrl,
      syncConfig.authToken,
      syncConfig.vaultId
    );

    if (!remoteMeta) {
      const meta = await syncClient.uploadVault(
        syncConfig.serverUrl,
        syncConfig.authToken,
        syncConfig.vaultId,
        unlocked.rawBytes,
        { ifNoneMatchStar: true }
      );
      await updateSyncConfig({
        lastSyncSha256: meta.sha256,
        lastSyncAt: new Date().toISOString(),
        lastStatus: `Created remote rev ${meta.revision}`,
      });
      return meta;
    }

    if (syncConfig.lastSyncSha256 && remoteMeta.sha256 === syncConfig.lastSyncSha256) {
      const localSha = await sha256Hex(unlocked.rawBytes);
      if (localSha === remoteMeta.sha256) {
        await updateSyncConfig({
          lastSyncAt: new Date().toISOString(),
          lastStatus: `Up to date (rev ${remoteMeta.revision})`,
        });
        return remoteMeta;
      }
      try {
        const meta = await syncClient.uploadVault(
          syncConfig.serverUrl,
          syncConfig.authToken,
          syncConfig.vaultId,
          unlocked.rawBytes,
          { ifMatchSha: remoteMeta.sha256 }
        );
        await updateSyncConfig({
          lastSyncSha256: meta.sha256,
          lastSyncAt: new Date().toISOString(),
          lastStatus: `Synced rev ${meta.revision}`,
        });
        return meta;
      } catch (err) {
        if (err instanceof HttpStatusError && err.status === 409) continue;
        throw err;
      }
    }

    // Remote diverged -> download, decrypt, CRDT-merge, save locally, upload with If-Match
    const dl = await syncClient.downloadVault(
      syncConfig.serverUrl,
      syncConfig.authToken,
      syncConfig.vaultId
    );
    const merged = await mergeCdeckWithRemote(
      unlocked.vault,
      dl.bytes,
      unlocked.password,
      unlocked.keyfileBytes
    );
    unlocked.vault = merged.vault;
    await saveVaultBytesLocally(merged.bytes, merged.sha256);

    try {
      const meta = await syncClient.uploadVault(
        syncConfig.serverUrl,
        syncConfig.authToken,
        syncConfig.vaultId,
        merged.bytes,
        { ifMatchSha: remoteMeta.sha256 }
      );
      await updateSyncConfig({
        lastSyncSha256: meta.sha256,
        lastSyncAt: new Date().toISOString(),
        lastStatus: `Merged & synced rev ${meta.revision}`,
      });
      return meta;
    } catch (err) {
      if (err instanceof HttpStatusError && err.status === 409) continue;
      throw err;
    }
  }

  throw new Error("Sync conflicted repeatedly (409); please try again");
}

async function persistUnlockedVault() {
  if (!unlocked.vault || !unlocked.password) {
    throw new Error("Vault is locked");
  }
  const { syncConfig } = await getStorage();
  if (syncConfig.embedSyncConfig && syncConfig.serverUrl && syncConfig.authToken) {
    unlocked.vault.sync_config = {
      server_url: syncConfig.serverUrl,
      vault_id: syncConfig.vaultId,
      username: syncConfig.username || "",
      auth_token: syncConfig.authToken,
    };
  }
  const bytes = await encryptCdeck(unlocked.vault, unlocked.password, unlocked.keyfileBytes);
  await saveVaultBytesLocally(bytes);
  scheduleOnEditSync();
}

function updatePendingBadge() {
  const count = pendingSaves.size;
  ext.action.setBadgeText({ text: count > 0 ? String(count) : "" }).catch(() => {});
  if (count > 0) {
    ext.action.setBadgeBackgroundColor({ color: "#2563eb" }).catch(() => {});
  }
}

ext.alarms.onAlarm.addListener(async (alarm) => {
  await hydrateSession();
  if (alarm.name === AUTOLOCK_ALARM) {
    lockVault();
  } else if (alarm.name === DAILY_ALARM) {
    await performSync().catch(async (err) => {
      await updateSyncConfig({ lastStatus: `Daily sync failed: ${err.message}` });
    });
  }
});

ext.tabs.onRemoved.addListener((tabId) => {
  if (pendingSaves.delete(tabId)) {
    updatePendingBadge();
  }
});

async function unlockedSnapshot() {
  if (!unlocked.vault) return null;
  const entries = await listCards(unlocked.vault);
  return { ...unlocked.vault, entries };
}

async function applyVaultCardMutation(ids, mutator) {
  if (!unlocked.vault) throw new Error("Vault is locked");
  const uniqueIds = Array.from(new Set((Array.isArray(ids) ? ids : []).filter(Boolean)));
  for (const id of uniqueIds) {
    unlocked.vault = await mutator(unlocked.vault, id);
  }
  await persistUnlockedVault();
  return { ok: true, vault: await unlockedSnapshot() };
}

ext.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handleMessage(msg, sender)
    .then(sendResponse)
    .catch((err) => sendResponse({ error: err?.message || String(err) }));
  return true;
});

async function handleMessage(msg, sender) {
  await hydrateSession();
  const tabId = sender?.tab?.id;
  switch (msg?.type) {
    case "GET_STATE": {
      const st = await getStorage();
      resetAutoLockTimer(st.autoLockMinutes);
      return {
        hasVault: Boolean(st.vaultBytes),
        isUnlocked: Boolean(unlocked.vault),
        vault: await unlockedSnapshot(),
        syncConfig: st.syncConfig,
        neverSaveHosts: st.neverSaveHosts,
        pendingSaves: Array.from(pendingSaves.entries()).map(([tid, item]) => ({
          tabId: tid,
          ...item,
        })),
      };
    }

    case "CREATE_VAULT": {
      const created = await createNewVault(msg.name || "Personal", msg.password, msg.keyfileBytes || null);
      unlocked = {
        vault: created.vault,
        password: msg.password,
        keyfileBytes: msg.keyfileBytes || null,
        rawBytes: created.bytes,
      };
      await saveVaultBytesLocally(created.bytes, created.sha256);
      const st = await getStorage();
      resetAutoLockTimer(st.autoLockMinutes);
      scheduleOnEditSync();
      return { ok: true, vault: await unlockedSnapshot() };
    }

    case "IMPORT_CDECK_BYTES": {
      const bytes = new Uint8Array(msg.bytes);
      const vault = await decryptCdeck(bytes, msg.password, msg.keyfileBytes || null);
      unlocked = {
        vault,
        password: msg.password,
        keyfileBytes: msg.keyfileBytes || null,
        rawBytes: bytes,
      };
      await saveVaultBytesLocally(bytes);
      const st = await getStorage();
      resetAutoLockTimer(st.autoLockMinutes);
      return { ok: true, vault: await unlockedSnapshot(), embeddedSync: vault.sync_config || null };
    }

    case "UNLOCK_VAULT": {
      const st = await getStorage();
      if (!st.vaultBytes) throw new Error("No vault stored locally");
      const vault = await decryptCdeck(st.vaultBytes, msg.password, msg.keyfileBytes || null);
      unlocked = {
        vault,
        password: msg.password,
        keyfileBytes: msg.keyfileBytes || null,
        rawBytes: st.vaultBytes,
      };
      await persistSession();
      resetAutoLockTimer(st.autoLockMinutes);
      if (st.syncConfig.lastStatus?.includes("unlock extension to CRDT-merge")) {
        await performSync().catch(() => {});
      }
      return { ok: true, vault: await unlockedSnapshot(), embeddedSync: vault.sync_config || null };
    }

    case "LOCK_VAULT": {
      lockVault();
      return { ok: true };
    }

    case "SAVE_ENTRY": {
      if (!unlocked.vault) throw new Error("Vault is locked");
      const entry = msg.entry || {};
      unlocked.vault = await upsertCardInVault(unlocked.vault, {
        id: entry.id || "",
        kind: entry.kind || "login",
        title: entry.title || extractHostname(entry.url) || "Untitled",
        username: entry.username || "",
        password: entry.password || "",
        email: entry.email || "",
        url: entry.url || "",
        notes: entry.notes || "",
        folder: entry.folder || "",
        tags: entry.tags || [],
        favorite: Boolean(entry.favorite),
        totp_secret: entry.totp_secret || "",
        custom_fields: Array.isArray(entry.custom_fields) ? entry.custom_fields : [],
      });
      await persistUnlockedVault();
      return { ok: true, vault: await unlockedSnapshot() };
    }

    case "GENERATE_TOTP": {
      const data = await generateTotp(msg.secret || "", msg.unixSecs);
      return { ok: true, ...data };
    }

    case "DELETE_ENTRY":
      return applyVaultCardMutation([msg.id], deleteCardInVault);

    case "RESTORE_ENTRY":
      return applyVaultCardMutation([msg.id], restoreCardInVault);

    case "PURGE_ENTRY":
      return applyVaultCardMutation([msg.id], purgeCardInVault);

    case "BULK_TRASH_ENTRIES":
      return applyVaultCardMutation(msg.ids, deleteCardInVault);

    case "BULK_RESTORE_ENTRIES":
      return applyVaultCardMutation(msg.ids, restoreCardInVault);

    case "BULK_PURGE_ENTRIES":
      return applyVaultCardMutation(msg.ids, purgeCardInVault);

    case "ADD_ATTACHMENT": {
      if (!unlocked.vault) throw new Error("Vault is locked");
      const bytes = new Uint8Array(msg.bytes || []);
      unlocked.vault = await addAttachmentInVault(
        unlocked.vault,
        msg.cardId,
        msg.filename || "attachment",
        bytes
      );
      await persistUnlockedVault();
      return { ok: true, vault: await unlockedSnapshot() };
    }

    case "REMOVE_ATTACHMENT": {
      if (!unlocked.vault) throw new Error("Vault is locked");
      unlocked.vault = await removeAttachmentInVault(unlocked.vault, msg.cardId, msg.key);
      await persistUnlockedVault();
      return { ok: true, vault: await unlockedSnapshot() };
    }

    case "GET_ATTACHMENT_BYTES": {
      if (!unlocked.vault) throw new Error("Vault is locked");
      const bytes = await getAttachmentBytes(unlocked.vault, msg.blake3Hex);
      return { ok: true, bytes: Array.from(bytes) };
    }

    case "UPDATE_SYNC_CONFIG": {
      const next = await updateSyncConfig(msg.patch || {});
      return { ok: true, syncConfig: next };
    }

    case "SYNC_LOGIN": {
      const res = await syncClient.login(msg.serverUrl, msg.username, msg.password);
      const next = await updateSyncConfig({
        serverUrl: msg.serverUrl,
        username: res.username,
        authToken: res.token,
        lastStatus: `Signed in as ${res.username}`,
      });
      return { ok: true, syncConfig: next };
    }

    case "LIST_REMOTE_VAULTS": {
      const { syncConfig } = await getStorage();
      const vaults = await syncClient.listVaults(
        msg.serverUrl || syncConfig.serverUrl,
        msg.authToken || syncConfig.authToken
      );
      return { ok: true, vaults };
    }

    case "PULL_REMOTE_VAULT": {
      const st = await getStorage();
      const url = msg.serverUrl || st.syncConfig.serverUrl;
      const token = msg.authToken || st.syncConfig.authToken;
      const vaultId = msg.vaultId || st.syncConfig.vaultId;
      const dl = await syncClient.downloadVault(url, token, vaultId);
      const vault = await decryptCdeck(dl.bytes, msg.masterPassword, msg.keyfileBytes || null);
      unlocked = {
        vault,
        password: msg.masterPassword,
        keyfileBytes: msg.keyfileBytes || null,
        rawBytes: dl.bytes,
      };
      const sha = await saveVaultBytesLocally(dl.bytes, dl.sha256);
      await updateSyncConfig({
        serverUrl: url,
        authToken: token,
        vaultId,
        lastSyncSha256: sha,
        lastSyncAt: new Date().toISOString(),
        lastStatus: `Pulled rev ${dl.revision || 1}`,
      });
      return { ok: true, vault: await unlockedSnapshot() };
    }

    case "SYNC_NOW": {
      const meta = await performSync();
      const st = await getStorage();
      return { ok: true, meta, syncConfig: st.syncConfig, vault: await unlockedSnapshot() };
    }

    case "EXPORT_CDECK": {
      const st = await getStorage();
      const bytes = unlocked.rawBytes || st.vaultBytes;
      if (!bytes) throw new Error("No vault to export");
      return { ok: true, bytes: Array.from(bytes) };
    }

    case "GET_MATCHING_ACCOUNTS": {
      if (!unlocked.vault) return { unlocked: false, accounts: [] };
      const cards = await listCards(unlocked.vault);
      const accounts = matchAccountsForHost(cards, msg.url || sender?.tab?.url || "");
      return {
        unlocked: true,
        accounts: accounts.map((a) => ({
          id: a.id,
          title: a.title,
          username: a.username,
          password: a.password,
          url: a.url,
          custom_fields: a.custom_fields || [],
        })),
      };
    }

    case "CHECK_NEW_CREDENTIAL": {
      const st = await getStorage();
      const host = extractHostname(msg.url);
      if (!host || st.neverSaveHosts.includes(host)) {
        return { shouldPrompt: false };
      }
      if (!unlocked.vault) {
        if (tabId != null) {
          pendingSaves.set(tabId, {
            url: msg.url,
            hostname: host,
            title: msg.title || host,
            username: msg.username || "",
            password: msg.password,
            createdAt: Date.now(),
          });
          updatePendingBadge();
        }
        return { shouldPrompt: false, queuedLocked: true };
      }
      const cards = await listCards(unlocked.vault);
      const isNew = isNewOrChangedCredential(
        cards,
        msg.url,
        msg.username,
        msg.password,
        st.neverSaveHosts
      );
      return { shouldPrompt: isNew, hostname: host };
    }

    case "SAVE_PENDING_CREDENTIAL": {
      if (!unlocked.vault) throw new Error("Unlock CipherDeck first to save this account");
      const host = extractHostname(msg.url);
      const cards = await listCards(unlocked.vault);
      const existing = matchAccountsForHost(cards, msg.url).find(
        (e) => (e.username || "").toLowerCase() === (msg.username || "").trim().toLowerCase()
      );
      unlocked.vault = await upsertCardInVault(unlocked.vault, {
        id: existing ? existing.id : "",
        kind: "login",
        title: existing ? existing.title : msg.title || host || "Website Login",
        username: msg.username || "",
        password: msg.password,
        email: existing ? existing.email : "",
        url: existing ? existing.url : msg.url,
        notes: existing ? existing.notes : "",
        folder: existing ? existing.folder : "",
        tags: existing ? existing.tags : [],
        favorite: existing ? existing.favorite : false,
        custom_fields: existing ? existing.custom_fields || [] : [],
      });
      if (msg.tabId != null) pendingSaves.delete(msg.tabId);
      if (tabId != null) pendingSaves.delete(tabId);
      updatePendingBadge();
      await persistUnlockedVault();

      // Immediately sync to server if sync is configured
      const st = await getStorage();
      let synced = false;
      if (st.syncConfig.serverUrl && st.syncConfig.authToken && st.syncConfig.syncMode !== "off") {
        await performSync().then(() => { synced = true; }).catch(() => {});
      }
      return { ok: true, synced, vault: await unlockedSnapshot() };
    }

    case "DISMISS_PENDING_SAVE": {
      if (msg.tabId != null) pendingSaves.delete(msg.tabId);
      if (tabId != null) pendingSaves.delete(tabId);
      updatePendingBadge();
      return { ok: true };
    }

    case "NEVER_SAVE_HOST": {
      const host = extractHostname(msg.host || msg.url);
      if (host) {
        const st = await getStorage();
        if (!st.neverSaveHosts.includes(host)) {
          await ext.storage.local.set({
            neverSaveHosts: [...st.neverSaveHosts, host],
          });
        }
      }
      if (tabId != null) pendingSaves.delete(tabId);
      updatePendingBadge();
      return { ok: true };
    }

    case "AUTOFILL_ACTIVE_TAB": {
      const tabs = await ext.tabs.query({ active: true, currentWindow: true });
      if (!tabs[0]?.id) throw new Error("No active tab");
      await ext.tabs.sendMessage(tabs[0].id, {
        type: "FILL_CREDENTIALS",
        username: msg.username,
        password: msg.password,
        custom_fields: msg.custom_fields || [],
      });
      return { ok: true };
    }

    default:
      return { error: "Unknown message type" };
  }
}
