import { matchAccountsForHost } from "./sync_client.js";

const ext = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);

let state = null;
let editingId = null;
let editingMeta = {};
let importedBytes = null;
let activeTabUrl = "";
let currentFilter = "all"; // "all" | "trash"
let selectionMode = false;
let selectedIds = new Set();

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

function toggleEntrySelection(id) {
  if (selectedIds.has(id)) {
    selectedIds.delete(id);
  } else {
    selectedIds.add(id);
  }
  renderVault();
}

function getFilteredEntries() {
  const allEntries = state?.vault?.entries || [];
  let baseEntries;
  if (currentFilter === "trash") {
    baseEntries = allEntries.filter((e) => e.deleted);
  } else {
    const active = allEntries.filter((e) => !e.deleted);
    if (currentFilter === "logins") baseEntries = active.filter((e) => e.kind === "login");
    else if (currentFilter === "notes") baseEntries = active.filter((e) => e.kind === "note");
    else if (currentFilter === "favs") baseEntries = active.filter((e) => e.favorite);
    else if (currentFilter === "weak") baseEntries = active.filter((e) => e.kind === "login" && e.password && e.password.length < 12);
    else baseEntries = active;
  }
  const query = $("searchInput").value.trim().toLowerCase();
  const filtered = query
    ? baseEntries.filter(
        (e) =>
          (e.title || "").toLowerCase().includes(query) ||
          (e.username || "").toLowerCase().includes(query) ||
          (e.url || "").toLowerCase().includes(query) ||
          (e.notes || "").toLowerCase().includes(query) ||
          (e.custom_fields || []).some((cf) => (cf.key || "").toLowerCase().includes(query))
      )
    : [...baseEntries];
  const sortMode = $("sortSelect")?.value || "title";
  filtered.sort((a, b) => {
    if (sortMode === "modified") return (b.updated_at || 0) - (a.updated_at || 0);
    if (sortMode === "strength") return (a.password?.length || 999) - (b.password?.length || 999);
    return (a.title || "").localeCompare(b.title || "");
  });
  return { allEntries, baseEntries, filtered, query };
}

function renderEntryRow(entry, isSiteMatch = false) {
  const row = document.createElement("div");
  row.className = "entry-item";
  const inSelect = selectionMode && !isSiteMatch;
  if (inSelect && selectedIds.has(entry.id)) {
    row.classList.add("selected");
  }

  if (inSelect) {
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.className = "entry-checkbox";
    cb.checked = selectedIds.has(entry.id);
    cb.onclick = (e) => {
      e.stopPropagation();
      toggleEntrySelection(entry.id);
    };
    row.appendChild(cb);
  }

  const meta = document.createElement("div");
  meta.className = "entry-meta";
  const title = document.createElement("div");
  title.className = "entry-title";
  title.textContent = entry.title || "Untitled";
  const sub = document.createElement("div");
  sub.className = "entry-sub";
  sub.textContent = entry.kind === "note" ? "Secure Note" : entry.username || entry.url || "";
  meta.append(title, sub);
  meta.onclick = () => {
    if (inSelect) {
      toggleEntrySelection(entry.id);
    } else {
      openEditor(entry);
    }
  };

  const actions = document.createElement("div");
  actions.className = "entry-actions";

  if (!inSelect && !entry.deleted && entry.kind === "login") {
    if (isSiteMatch) {
      const fillBtn = document.createElement("button");
      fillBtn.className = "btn primary small-btn";
      fillBtn.textContent = "Fill";
      fillBtn.onclick = async () => {
        await send({
          type: "AUTOFILL_ACTIVE_TAB",
          username: entry.username,
          password: entry.password,
          custom_fields: entry.custom_fields || [],
        });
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
  const { allEntries, baseEntries, filtered, query } = getFilteredEntries();
  const activeEntries = allEntries.filter((e) => !e.deleted);
  const trashedEntries = allEntries.filter((e) => e.deleted);

  $("btnFilterAll").textContent = `All (${activeEntries.length})`;
  $("btnFilterTrash").textContent = `Trash (${trashedEntries.length})`;
  for (const [id, key] of [
    ["btnFilterAll", "all"],
    ["btnFilterLogins", "logins"],
    ["btnFilterNotes", "notes"],
    ["btnFilterFavs", "favs"],
    ["btnFilterWeak", "weak"],
    ["btnFilterTrash", "trash"],
  ]) {
    $(id)?.classList.toggle("active", currentFilter === key);
  }

  const validIds = new Set(baseEntries.map((e) => e.id));
  for (const id of Array.from(selectedIds)) {
    if (!validIds.has(id)) selectedIds.delete(id);
  }

  const matches = currentFilter === "all" && !selectionMode
    ? matchAccountsForHost(activeEntries, activeTabUrl)
    : [];
  const matchSec = $("siteMatchesSection");
  const matchList = $("siteMatchesList");
  matchList.innerHTML = "";
  if (matches.length > 0 && !query) {
    matchSec.hidden = false;
    for (const m of matches) matchList.appendChild(renderEntryRow(m, true));
  } else {
    matchSec.hidden = true;
  }

  $("entriesSectionLabel").textContent = currentFilter === "trash" ? "Trash" : "All Entries";
  $("entryCount").textContent = String(filtered.length);
  const list = $("entriesList");
  list.innerHTML = "";
  for (const e of filtered) list.appendChild(renderEntryRow(e, false));

  $("btnSelectMode").classList.toggle("active", selectionMode);
  $("btnSelectMode").textContent = selectionMode ? "Done" : "Select";

  const bulkBar = $("bulkActionBar");
  bulkBar.hidden = !selectionMode;
  if (selectionMode) {
    $("selectedCount").textContent = `${selectedIds.size} selected`;
    const allVisibleSelected = filtered.length > 0 && filtered.every((e) => selectedIds.has(e.id));
    $("btnSelectAll").textContent = allVisibleSelected ? "Deselect All" : "Select All";
    $("btnBulkTrash").hidden = currentFilter !== "all";
    $("btnBulkRestore").hidden = currentFilter !== "trash";
    $("btnBulkPurge").hidden = currentFilter !== "trash";
    $("btnBulkTrash").disabled = selectedIds.size === 0;
    $("btnBulkRestore").disabled = selectedIds.size === 0;
    $("btnBulkPurge").disabled = selectedIds.size === 0;
  }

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

function addCustomAttrRow({ key = "", value = "", secret = false } = {}) {
  const list = $("editCustomAttrsList");
  const row = document.createElement("div");
  row.className = "custom-attr-row";

  const top = document.createElement("div");
  top.className = "row";

  const keyInput = document.createElement("input");
  keyInput.type = "text";
  keyInput.className = "custom-attr-key";
  keyInput.placeholder = "Name (e.g. PIN, API Key)";
  keyInput.value = key;

  let isSecret = Boolean(secret);

  const secretBtn = document.createElement("button");
  secretBtn.type = "button";
  secretBtn.className = `btn small-btn${isSecret ? " active" : ""}`;
  secretBtn.textContent = "🔒";
  secretBtn.title = "Mark as sensitive";

  const delBtn = document.createElement("button");
  delBtn.type = "button";
  delBtn.className = "btn small-btn";
  delBtn.textContent = "✕";
  delBtn.title = "Remove attribute";
  delBtn.onclick = () => row.remove();

  top.append(keyInput, secretBtn, delBtn);

  const bottom = document.createElement("div");
  bottom.className = "row";

  const valInput = document.createElement("input");
  valInput.type = isSecret ? "password" : "text";
  valInput.className = "custom-attr-val";
  valInput.placeholder = "Value";
  valInput.value = value;

  const eyeBtn = document.createElement("button");
  eyeBtn.type = "button";
  eyeBtn.className = "btn small-btn";
  eyeBtn.textContent = "👁";
  eyeBtn.title = "Reveal / hide value";
  eyeBtn.onclick = () => {
    valInput.type = valInput.type === "password" ? "text" : "password";
  };

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "btn small-btn";
  copyBtn.textContent = "Copy";
  copyBtn.onclick = () => {
    const label = keyInput.value.trim() || "Attribute";
    copyWithAutoClear(valInput.value, label);
  };

  secretBtn.onclick = () => {
    isSecret = !isSecret;
    secretBtn.classList.toggle("active", isSecret);
    secretBtn.setAttribute("aria-pressed", String(isSecret));
    valInput.type = isSecret ? "password" : "text";
  };
  secretBtn.setAttribute("aria-pressed", String(isSecret));

  bottom.append(valInput, eyeBtn, copyBtn);
  row.append(top, bottom);
  list.appendChild(row);
}

function collectCustomAttrs() {
  const rows = $("editCustomAttrsList").querySelectorAll(".custom-attr-row");
  const out = [];
  for (const row of rows) {
    const key = row.querySelector(".custom-attr-key")?.value.trim() || "";
    if (!key) continue;
    const value = row.querySelector(".custom-attr-val")?.value ?? "";
    const secret = row.querySelector("[aria-pressed]")?.getAttribute("aria-pressed") === "true";
    out.push({ key, value, secret });
  }
  return out;
}

const MAX_ATTACHMENT_BYTES = 1_048_576;

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function renderAttachmentsList(attachments = [], isTrashed = false) {
  const list = $("editAttachmentsList");
  list.innerHTML = "";
  const canAttach = Boolean(editingId) && !isTrashed;
  $("lblAttachFile").hidden = !canAttach;
  $("editAttachmentsHint").hidden = Boolean(editingId) || isTrashed;

  if (!attachments.length) {
    if (editingId) {
      const empty = document.createElement("div");
      empty.className = "muted small";
      empty.textContent = "No attachments";
      list.appendChild(empty);
    }
    return;
  }

  for (const att of attachments) {
    const row = document.createElement("div");
    row.className = "attachment-row";

    const meta = document.createElement("div");
    meta.className = "attachment-meta";
    const nameEl = document.createElement("div");
    nameEl.className = "attachment-name";
    nameEl.textContent = att.filename || att.key || "attachment";
    nameEl.title = nameEl.textContent;
    const sizeEl = document.createElement("div");
    sizeEl.className = "attachment-size";
    sizeEl.textContent = formatBytes(Number(att.size || 0));
    meta.append(nameEl, sizeEl);

    const actions = document.createElement("div");
    actions.className = "row";

    const dlBtn = document.createElement("button");
    dlBtn.type = "button";
    dlBtn.className = "btn small-btn";
    dlBtn.textContent = "Download";
    dlBtn.onclick = async () => {
      try {
        const res = await send({
          type: "GET_ATTACHMENT_BYTES",
          blake3Hex: att.blake3_hex,
        });
        const blob = new Blob([new Uint8Array(res.bytes || [])], {
          type: "application/octet-stream",
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = att.filename || "attachment";
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch (e) {
        setStatus(e.message, true);
      }
    };
    actions.appendChild(dlBtn);

    if (!isTrashed) {
      const rmBtn = document.createElement("button");
      rmBtn.type = "button";
      rmBtn.className = "btn danger small-btn";
      rmBtn.textContent = "Remove";
      rmBtn.onclick = async () => {
        try {
          const res = await send({
            type: "REMOVE_ATTACHMENT",
            cardId: editingId,
            key: att.key,
          });
          state.vault = res.vault;
          const updated = state.vault?.entries?.find((x) => x.id === editingId);
          renderAttachmentsList(updated?.attachments || [], Boolean(updated?.deleted));
          setStatus(`Removed "${att.filename || att.key}"`);
        } catch (e) {
          setStatus(e.message, true);
        }
      };
      actions.appendChild(rmBtn);
    }

    row.append(meta, actions);
    list.appendChild(row);
  }
}

function openEditor(entry = null) {
  editingId = entry?.id || null;
  editingMeta = entry
    ? {
        email: entry.email || "",
        folder: entry.folder || "",
        tags: entry.tags || [],
        favorite: Boolean(entry.favorite),
      }
    : {};
  const isTrashed = Boolean(entry?.deleted);
  $("editorTitle").textContent = entry ? (isTrashed ? "Trashed Entry" : "Edit Entry") : "New Entry";
  $("editKind").value = entry?.kind || "login";
  $("editTitle").value = entry?.title || "";
  $("editUrl").value = entry?.url || (entry ? "" : activeTabUrl);
  $("editUsername").value = entry?.username || "";
  $("editPassword").value = entry?.password || "";
  $("editTotp").value = entry?.totp_secret || "";
  refreshTotpButton();
  $("editNotes").value = entry?.notes || "";
  $("editCustomAttrsList").innerHTML = "";
  for (const cf of entry?.custom_fields || []) {
    addCustomAttrRow(cf);
  }
  renderAttachmentsList(entry?.attachments || [], isTrashed);
  $("btnSaveEntry").hidden = isTrashed;
  $("btnDeleteEntry").hidden = !entry || isTrashed;
  $("btnRestoreEntry").hidden = !entry || !isTrashed;
  $("btnPurgeEntry").hidden = !entry || !isTrashed;
  resetConfirmButton($("btnDeleteEntry"), "Delete");
  resetConfirmButton($("btnPurgeEntry"), "Delete Permanently");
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
    const kf = $("importKeyfile").files?.[0];
    const kfBytes = kf ? Array.from(new Uint8Array(await kf.arrayBuffer())) : null;
    const res = await send({
      type: "IMPORT_CDECK_BYTES",
      bytes: importedBytes,
      password: $("importPass").value,
      keyfileBytes: kfBytes,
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

const confirmTimers = new WeakMap();

function resetConfirmButton(btn, defaultLabel) {
  const timer = confirmTimers.get(btn);
  if (timer) clearTimeout(timer);
  confirmTimers.delete(btn);
  btn.dataset.confirmPending = "";
  btn.textContent = defaultLabel;
}

function wireTwoStepConfirm(btn, defaultLabel, confirmLabel, onConfirm) {
  btn.onclick = async () => {
    if (btn.dataset.confirmPending !== "1") {
      btn.dataset.confirmPending = "1";
      btn.textContent = confirmLabel;
      const timer = setTimeout(() => resetConfirmButton(btn, defaultLabel), 4000);
      confirmTimers.set(btn, timer);
      return;
    }
    resetConfirmButton(btn, defaultLabel);
    try {
      await onConfirm();
    } catch (e) {
      setStatus(e.message, true);
    }
  };
}

$("searchInput").oninput = () => renderVault();
$("btnAddEntry").onclick = () => openEditor(null);

function setFilter(nextFilter) {
  if (currentFilter === nextFilter) return;
  currentFilter = nextFilter;
  selectedIds.clear();
  resetConfirmButton($("btnBulkPurge"), "Delete Permanently");
  renderVault();
}

$("btnFilterAll").onclick = () => setFilter("all");
$("btnFilterLogins").onclick = () => setFilter("logins");
$("btnFilterNotes").onclick = () => setFilter("notes");
$("btnFilterFavs").onclick = () => setFilter("favs");
$("btnFilterWeak").onclick = () => setFilter("weak");
$("btnFilterTrash").onclick = () => setFilter("trash");
$("sortSelect").onchange = () => renderVault();

$("btnSelectMode").onclick = () => {
  selectionMode = !selectionMode;
  if (!selectionMode) selectedIds.clear();
  resetConfirmButton($("btnBulkPurge"), "Delete Permanently");
  renderVault();
};

$("btnClearSelection").onclick = () => {
  selectionMode = false;
  selectedIds.clear();
  resetConfirmButton($("btnBulkPurge"), "Delete Permanently");
  renderVault();
};

$("btnSelectAll").onclick = () => {
  const { filtered } = getFilteredEntries();
  const allSelected = filtered.length > 0 && filtered.every((e) => selectedIds.has(e.id));
  if (allSelected) {
    for (const e of filtered) selectedIds.delete(e.id);
  } else {
    for (const e of filtered) selectedIds.add(e.id);
  }
  renderVault();
};

$("btnBulkTrash").onclick = async () => {
  try {
    const ids = Array.from(selectedIds);
    if (!ids.length) return;
    await send({ type: "BULK_TRASH_ENTRIES", ids });
    selectedIds.clear();
    selectionMode = false;
    await refresh();
    setStatus(`Moved ${ids.length} ${ids.length === 1 ? "entry" : "entries"} to Trash`);
  } catch (e) {
    setStatus(e.message, true);
  }
};

$("btnBulkRestore").onclick = async () => {
  try {
    const ids = Array.from(selectedIds);
    if (!ids.length) return;
    await send({ type: "BULK_RESTORE_ENTRIES", ids });
    selectedIds.clear();
    selectionMode = false;
    await refresh();
    setStatus(`Restored ${ids.length} ${ids.length === 1 ? "entry" : "entries"}`);
  } catch (e) {
    setStatus(e.message, true);
  }
};

wireTwoStepConfirm(
  $("btnBulkPurge"),
  "Delete Permanently",
  "Confirm Permanent Delete?",
  async () => {
    const ids = Array.from(selectedIds);
    if (!ids.length) return;
    await send({ type: "BULK_PURGE_ENTRIES", ids });
    selectedIds.clear();
    selectionMode = false;
    await refresh();
    setStatus(`Permanently deleted ${ids.length} ${ids.length === 1 ? "entry" : "entries"}`);
  }
);

$("btnEditorBack").onclick = () => showView("viewVault");
let totpTimer = null;
let lastTotpCode = "";

async function refreshTotpButton() {
  const btn = $("btnCopyTotp");
  const secret = $("editTotp")?.value?.trim() || "";
  if (!secret) {
    btn.hidden = true;
    lastTotpCode = "";
    return;
  }
  try {
    const res = await send({ type: "GENERATE_TOTP", secret });
    lastTotpCode = res.code;
    btn.textContent = `${res.code} (${res.remaining_secs}s)`;
    btn.hidden = false;
  } catch {
    btn.hidden = true;
    lastTotpCode = "";
  }
}

$("editTotp").oninput = () => refreshTotpButton();
$("btnCopyTotp").onclick = () => {
  if (lastTotpCode) copyWithAutoClear(lastTotpCode, "TOTP code");
};
totpTimer = setInterval(() => {
  if (!$("viewEditor").hidden && $("editTotp").value.trim()) {
    refreshTotpButton();
  }
}, 1000);

$("btnToggleEditPw").onclick = () => {
  $("editPassword").type = $("editPassword").type === "password" ? "text" : "password";
};
$("btnAddCustomAttr").onclick = () => addCustomAttrRow();
$("inputAttachFile").onchange = async (e) => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  if (!editingId) {
    return setStatus("Save entry first before attaching files", true);
  }
  if (file.size >= MAX_ATTACHMENT_BYTES) {
    return setStatus(
      `Attachment "${file.name}" is too large (${formatBytes(file.size)}). Max size is < 1 MB.`,
      true
    );
  }
  try {
    const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
    const res = await send({
      type: "ADD_ATTACHMENT",
      cardId: editingId,
      filename: file.name,
      bytes,
    });
    state.vault = res.vault;
    const updated = state.vault?.entries?.find((x) => x.id === editingId);
    renderAttachmentsList(updated?.attachments || [], Boolean(updated?.deleted));
    setStatus(`Attached "${file.name}"`);
  } catch (err) {
    setStatus(err.message, true);
  }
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
        totp_secret: $("editTotp").value.trim(),
        notes: $("editNotes").value,
        email: editingMeta.email || "",
        folder: editingMeta.folder || "",
        tags: editingMeta.tags || [],
        favorite: Boolean(editingMeta.favorite),
        custom_fields: collectCustomAttrs(),
      },
    });
    await refresh();
  } catch (e) {
    setStatus(e.message, true);
  }
};

wireTwoStepConfirm($("btnDeleteEntry"), "Delete", "Confirm Delete?", async () => {
  if (!editingId) return;
  await send({ type: "DELETE_ENTRY", id: editingId });
  await refresh();
  setStatus("Moved entry to Trash");
});

$("btnRestoreEntry").onclick = async () => {
  if (!editingId) return;
  try {
    await send({ type: "RESTORE_ENTRY", id: editingId });
    await refresh();
    setStatus("Entry restored");
  } catch (e) {
    setStatus(e.message, true);
  }
};

wireTwoStepConfirm(
  $("btnPurgeEntry"),
  "Delete Permanently",
  "Confirm Permanent Delete?",
  async () => {
    if (!editingId) return;
    await send({ type: "PURGE_ENTRY", id: editingId });
    await refresh();
    setStatus("Entry permanently deleted");
  }
);

$("btnLock").onclick = async () => {
  selectionMode = false;
  selectedIds.clear();
  currentFilter = "all";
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
    const kf = $("pullKeyfile").files?.[0];
    const kfBytes = kf ? Array.from(new Uint8Array(await kf.arrayBuffer())) : null;
    await persistSyncFields();
    await send({
      type: "PULL_REMOTE_VAULT",
      serverUrl: $("syncUrl").value.trim(),
      authToken: $("syncToken").value.trim(),
      vaultId: $("syncVaultId").value.trim() || "default",
      masterPassword,
      keyfileBytes: kfBytes,
    });
    $("pullPromptBox").hidden = true;
    $("pullMasterPass").value = "";
    $("pullKeyfile").value = "";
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
