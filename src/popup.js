import { matchAccountsForHost } from "./sync_client.js";

const ext = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);

let state = null;
let editingId = null;
let importedBytes = null;
let activeTabUrl = "";

const views = ["viewWelcome", "viewUnlock", "viewVault", "viewEditor", "viewGenerator", "viewSettings"];

function showView(id) {
  for (const v of views) {
    $(v).hidden = v !== id;
  }
}

function setStatus(msg, isError = false) {
  const bar = $("statusBar");
  if (!msg) {
    bar.hidden = true;
    return;
  }
  bar.textContent = msg;
  bar.style.background = isError ? "#450a0a" : "#1d283a";
  bar.hidden = false;
  setTimeout(() => {
    bar.hidden = true;
  }, 5000);
}

async function send(msg) {
  const res = await ext.runtime.sendMessage(msg);
  if (res?.error) throw new Error(res.error);
  return res;
}

function generatePassword(length = 20, { upper = true, lower = true, digits = true, symbols = true } = {}) {
  let charset = "";
  if (upper) charset += "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  if (lower) charset += "abcdefghijklmnopqrstuvwxyz";
  if (digits) charset += "0123456789";
  if (symbols) charset += "!@#$%^&*()-_=+[]{}|;:,.<>?";
  if (!charset) charset = "abcdefghijklmnopqrstuvwxyz0123456789";
  const buf = new Uint32Array(length);
  crypto.getRandomValues(buf);
  return Array.from(buf, (v) => charset[v % charset.length]).join("");
}

async function copyWithAutoClear(text, label) {
  await navigator.clipboard.writeText(text);
  setStatus(`${label} copied (clears in 30s)`);
  setTimeout(() => {
    navigator.clipboard.writeText("").catch(() => {});
  }, 30000);
}

function renderEntryRow(entry, isSiteMatch = false) {
  const row = document.createElement("div");
  row.className = "entry-item";

  const meta = document.createElement("div");
  meta.className = "entry-meta";
  const title = document.createElement("div");
  title.className = "entry-title";
  title.textContent = entry.title || "Untitled";
  const sub = document.createElement("div");
  sub.className = "entry-sub";
  sub.textContent = entry.kind === "note" ? "Secure Note" : entry.username || entry.url || "";
  meta.append(title, sub);
  meta.onclick = () => openEditor(entry);

  const actions = document.createElement("div");
  actions.className = "entry-actions";

  if (entry.kind === "login") {
    if (isSiteMatch) {
      const fillBtn = document.createElement("button");
      fillBtn.className = "btn primary small-btn";
      fillBtn.textContent = "Fill";
      fillBtn.onclick = async () => {
        await send({ type: "AUTOFILL_ACTIVE_TAB", username: entry.username, password: entry.password });
        window.close();
      };
      actions.appendChild(fillBtn);
    }
    if (entry.username) {
      const cu = document.createElement("button");
      cu.className = "btn small-btn";
      cu.textContent = "User";
      cu.onclick = () => copyWithAutoClear(entry.username, "Username");
      actions.appendChild(cu);
    }
    if (entry.password) {
      const cp = document.createElement("button");
      cp.className = "btn small-btn";
      cp.textContent = "Pass";
      cp.onclick = () => copyWithAutoClear(entry.password, "Password");
      actions.appendChild(cp);
    }
  }

  row.append(meta, actions);
  return row;
}

function renderVault() {
  const entries = (state.vault?.entries || []).filter((e) => !e.deleted);
  const query = $("searchInput").value.trim().toLowerCase();
  const filtered = query
    ? entries.filter(
        (e) =>
          (e.title || "").toLowerCase().includes(query) ||
          (e.username || "").toLowerCase().includes(query) ||
          (e.url || "").toLowerCase().includes(query) ||
          (e.notes || "").toLowerCase().includes(query)
      )
    : entries;

  const matches = matchAccountsForHost(entries, activeTabUrl);
  const matchSec = $("siteMatchesSection");
  const matchList = $("siteMatchesList");
  matchList.innerHTML = "";
  if (matches.length > 0 && !query) {
    matchSec.hidden = false;
    for (const m of matches) matchList.appendChild(renderEntryRow(m, true));
  } else {
    matchSec.hidden = true;
  }

  $("entryCount").textContent = String(filtered.length);
  const list = $("entriesList");
  list.innerHTML = "";
  for (const e of filtered) list.appendChild(renderEntryRow(e, false));

  // Pending new-account save banner (captured while locked)
  const banner = $("pendingBanner");
  if (state.pendingSaves?.length > 0) {
    const p = state.pendingSaves[0];
    banner.hidden = false;
    banner.innerHTML = "";
    const msg = document.createElement("div");
    msg.textContent = `Save captured login for ${p.hostname} (${p.username || "no username"})?`;
    const row = document.createElement("div");
    row.className = "row";
    row.style.marginTop = "8px";
    const btnSave = document.createElement("button");
    btnSave.className = "btn primary small-btn";
    btnSave.textContent = "Save & Sync";
    btnSave.onclick = async () => {
      await send({ type: "SAVE_PENDING_CREDENTIAL", ...p });
      await refresh();
    };
    const btnSkip = document.createElement("button");
    btnSkip.className = "btn small-btn";
    btnSkip.textContent = "Dismiss";
    btnSkip.onclick = async () => {
      await send({ type: "DISMISS_PENDING_SAVE", tabId: p.tabId });
      await refresh();
    };
    row.append(btnSave, btnSkip);
    banner.append(msg, row);
  } else {
    banner.hidden = true;
  }
}

function openEditor(entry = null) {
  editingId = entry?.id || null;
  $("editorTitle").textContent = entry ? "Edit Entry" : "New Entry";
  $("editKind").value = entry?.kind || "login";
  $("editTitle").value = entry?.title || "";
  $("editUrl").value = entry?.url || (entry ? "" : activeTabUrl);
  $("editUsername").value = entry?.username || "";
  $("editPassword").value = entry?.password || "";
  $("editNotes").value = entry?.notes || "";
  $("btnDeleteEntry").hidden = !entry;
  showView("viewEditor");
}

function populateSettings() {
  const cfg = state.syncConfig || {};
  $("syncUrl").value = cfg.serverUrl || "";
  $("syncUser").value = cfg.username || "";
  $("syncToken").value = cfg.authToken || "";
  $("syncVaultId").value = cfg.vaultId || "default";
  $("syncMode").value = cfg.syncMode || "off";
  $("embedSyncConfig").checked = Boolean(cfg.embedSyncConfig);
  $("syncStatusText").textContent = `Status: ${cfg.lastStatus || "Never synced"}`;
}

async function maybeOfferEmbeddedSync(embedded) {
  const banner = $("embeddedSyncBanner");
  if (!embedded || !embedded.server_url || !embedded.auth_token) {
    banner.hidden = true;
    return;
  }
  const cur = state.syncConfig || {};
  if (
    cur.serverUrl === embedded.server_url &&
    cur.authToken === embedded.auth_token &&
    (cur.vaultId || "default") === (embedded.vault_id || "default")
  ) {
    banner.hidden = true;
    return;
  }

  banner.hidden = false;
  banner.innerHTML = "";
  const msg = document.createElement("div");
  msg.textContent = `Vault contains embedded sync settings (${embedded.server_url}). Apply them?`;
  const row = document.createElement("div");
  row.className = "row";
  row.style.marginTop = "8px";

  const btnApply = document.createElement("button");
  btnApply.className = "btn primary small-btn";
  btnApply.textContent = "Apply Sync";
  btnApply.onclick = async () => {
    await send({
      type: "UPDATE_SYNC_CONFIG",
      patch: {
        serverUrl: embedded.server_url,
        vaultId: embedded.vault_id || "default",
        username: embedded.username || "",
        authToken: embedded.auth_token,
      },
    });
    banner.hidden = true;
    await refresh();
    setStatus("Applied embedded sync settings");
  };

  const btnIgnore = document.createElement("button");
  btnIgnore.className = "btn small-btn";
  btnIgnore.textContent = "Ignore";
  btnIgnore.onclick = () => {
    banner.hidden = true;
  };

  row.append(btnApply, btnIgnore);
  banner.append(msg, row);
}

async function refresh() {
  const tabs = await ext.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  activeTabUrl = tabs[0]?.url || "";
  state = await send({ type: "GET_STATE" });
  $("topbarActions").hidden = !state.isUnlocked;
  populateSettings();

  if (!state.hasVault) {
    showView("viewWelcome");
  } else if (!state.isUnlocked) {
    showView("viewUnlock");
    setTimeout(() => $("unlockPassword").focus(), 0);
  } else {
    renderVault();
    showView("viewVault");
  }
}

function bindEnter(inputId, btnId) {
  $(inputId).addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      $(btnId).click();
    }
  });
}

bindEnter("unlockPassword", "btnUnlockSubmit");
bindEnter("pullMasterPass", "btnPullConfirm");
bindEnter("syncPass", "btnSignInSync");
bindEnter("newVaultPassConfirm", "btnCreateVaultSubmit");
bindEnter("importPass", "btnImportSubmit");
bindEnter("editPassword", "btnSaveEntry");

function refreshGenerator() {
  const len = Number($("genLen").value);
  $("genLenVal").textContent = String(len);
  $("genOutput").textContent = generatePassword(len, {
    upper: $("genUpper").checked,
    lower: $("genLower").checked,
    digits: $("genDigits").checked,
    symbols: $("genSymbols").checked,
  });
}

// Wire events
$("btnWelcomeSync").onclick = () => {
  populateSettings();
  showView("viewSettings");
};

$("btnWelcomeCreate").onclick = () => {
  $("createLocalBox").hidden = !$("createLocalBox").hidden;
};

$("btnCreateVaultSubmit").onclick = async () => {
  try {
    const pw = $("newVaultPass").value;
    if (!pw || pw !== $("newVaultPassConfirm").value) {
      return setStatus("Passwords do not match", true);
    }
    await send({ type: "CREATE_VAULT", name: $("newVaultName").value, password: pw });
    await refresh();
  } catch (e) {
    setStatus(e.message, true);
  }
};

$("inputImportWelcome").onchange = async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  importedBytes = Array.from(new Uint8Array(await file.arrayBuffer()));
  $("importPasswordBox").hidden = false;
};

$("btnImportSubmit").onclick = async () => {
  try {
    const res = await send({
      type: "IMPORT_CDECK_BYTES",
      bytes: importedBytes,
      password: $("importPass").value,
    });
    await refresh();
    await maybeOfferEmbeddedSync(res.embeddedSync);
  } catch (e) {
    setStatus(e.message, true);
  }
};

$("btnUnlockSubmit").onclick = async () => {
  try {
    const kf = $("unlockKeyfile").files?.[0];
    const kfBytes = kf ? Array.from(new Uint8Array(await kf.arrayBuffer())) : null;
    const res = await send({
      type: "UNLOCK_VAULT",
      password: $("unlockPassword").value,
      keyfileBytes: kfBytes,
    });
    await refresh();
    await maybeOfferEmbeddedSync(res.embeddedSync);
  } catch (e) {
    setStatus(e.message, true);
  }
};

$("searchInput").oninput = () => renderVault();
$("btnAddEntry").onclick = () => openEditor(null);
$("btnEditorBack").onclick = () => showView("viewVault");
$("btnToggleEditPw").onclick = () => {
  $("editPassword").type = $("editPassword").type === "password" ? "text" : "password";
};
$("btnFillGenPw").onclick = () => {
  $("editPassword").value = generatePassword(20);
};

$("btnSaveEntry").onclick = async () => {
  try {
    await send({
      type: "SAVE_ENTRY",
      entry: {
        id: editingId,
        kind: $("editKind").value,
        title: $("editTitle").value.trim(),
        url: $("editUrl").value.trim(),
        username: $("editUsername").value.trim(),
        password: $("editPassword").value,
        notes: $("editNotes").value,
      },
    });
    await refresh();
  } catch (e) {
    setStatus(e.message, true);
  }
};

let confirmDeletePending = false;
$("btnDeleteEntry").onclick = async () => {
  if (!editingId) return;
  if (!confirmDeletePending) {
    confirmDeletePending = true;
    $("btnDeleteEntry").textContent = "Confirm Delete?";
    setTimeout(() => {
      confirmDeletePending = false;
      $("btnDeleteEntry").textContent = "Delete";
    }, 4000);
    return;
  }
  confirmDeletePending = false;
  $("btnDeleteEntry").textContent = "Delete";
  await send({ type: "DELETE_ENTRY", id: editingId });
  await refresh();
};

$("btnLock").onclick = async () => {
  await send({ type: "LOCK_VAULT" });
  await refresh();
};

$("btnGenTab").onclick = () => {
  refreshGenerator();
  showView("viewGenerator");
};
$("btnSettingsTab").onclick = () => {
  populateSettings();
  showView("viewSettings");
};
for (const btn of document.querySelectorAll(".back-to-vault")) {
  btn.onclick = () => refresh();
}

["genLen", "genUpper", "genLower", "genDigits", "genSymbols"].forEach((id) => {
  $(id).oninput = refreshGenerator;
});
$("btnRegenerate").onclick = refreshGenerator;
$("btnCopyGen").onclick = () => copyWithAutoClear($("genOutput").textContent, "Generated password");

$("btnSignInSync").onclick = async () => {
  try {
    const res = await send({
      type: "SYNC_LOGIN",
      serverUrl: $("syncUrl").value,
      username: $("syncUser").value,
      password: $("syncPass").value,
    });
    $("syncToken").value = res.syncConfig.authToken;
    $("syncPass").value = "";
    setStatus(`Signed in as ${res.syncConfig.username}`);
  } catch (e) {
    setStatus(e.message, true);
  }
};

$("btnBrowseVaults").onclick = async () => {
  try {
    const res = await send({
      type: "LIST_REMOTE_VAULTS",
      serverUrl: $("syncUrl").value,
      authToken: $("syncToken").value,
    });
    const picker = $("remoteVaultPicker");
    picker.innerHTML = "";
    for (const v of res.vaults) {
      const opt = document.createElement("option");
      opt.value = v.vault_id;
      opt.textContent = `${v.vault_id} (rev ${v.revision})`;
      picker.appendChild(opt);
    }
    picker.hidden = res.vaults.length === 0;
    if (res.vaults.length > 0) {
      $("syncVaultId").value = res.vaults[0].vault_id;
    } else {
      setStatus("No remote vaults found for this user");
    }
  } catch (e) {
    setStatus(e.message, true);
  }
};

$("remoteVaultPicker").onchange = (e) => {
  $("syncVaultId").value = e.target.value;
};

async function persistSyncFields() {
  return send({
    type: "UPDATE_SYNC_CONFIG",
    patch: {
      serverUrl: $("syncUrl").value.trim(),
      username: $("syncUser").value.trim(),
      authToken: $("syncToken").value.trim(),
      vaultId: $("syncVaultId").value.trim() || "default",
      syncMode: $("syncMode").value,
      embedSyncConfig: $("embedSyncConfig").checked,
    },
  });
}

$("btnSaveSyncCfg").onclick = async () => {
  await persistSyncFields();
  setStatus("Sync settings saved");
};

$("btnSyncNow").onclick = async () => {
  try {
    await persistSyncFields();
    const res = await send({ type: "SYNC_NOW" });
    await refresh();
    setStatus(res.syncConfig?.lastStatus || "Sync complete");
  } catch (e) {
    setStatus(e.message, true);
  }
};

$("btnSyncQuick").onclick = async () => {
  try {
    const res = await send({ type: "SYNC_NOW" });
    await refresh();
    setStatus(res.syncConfig?.lastStatus || "Sync complete");
  } catch (e) {
    setStatus(e.message, true);
  }
};

$("btnPullRemote").onclick = () => {
  $("pullPromptBox").hidden = false;
  $("pullMasterPass").value = "";
  $("pullMasterPass").focus();
};

$("btnPullCancel").onclick = () => {
  $("pullPromptBox").hidden = true;
  $("pullMasterPass").value = "";
};

$("btnPullConfirm").onclick = async () => {
  try {
    const masterPassword = $("pullMasterPass").value;
    if (!masterPassword) return setStatus("Enter your Vault Master Password", true);
    await persistSyncFields();
    await send({
      type: "PULL_REMOTE_VAULT",
      serverUrl: $("syncUrl").value.trim(),
      authToken: $("syncToken").value.trim(),
      vaultId: $("syncVaultId").value.trim() || "default",
      masterPassword,
    });
    $("pullPromptBox").hidden = true;
    $("pullMasterPass").value = "";
    await refresh();
    setStatus("Pulled and unlocked remote vault");
  } catch (e) {
    setStatus(e.message, true);
  }
};

$("btnExportCdeck").onclick = async () => {
  try {
    const res = await send({ type: "EXPORT_CDECK" });
    const blob = new Blob([new Uint8Array(res.bytes)], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${$("syncVaultId").value.trim() || "vault"}.cdeck`;
    a.click();
    URL.revokeObjectURL(url);
  } catch (e) {
    setStatus(e.message, true);
  }
};

refresh().catch((e) => setStatus(e.message, true));
