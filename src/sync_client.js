export function normalizeBaseUrl(raw) {
  let url = (raw || "").trim();
  if (!url) throw new Error("Server URL cannot be empty");
  if (!/^https?:\/\//i.test(url)) {
    url = `https://${url}`;
  }
  return url.replace(/\/+$/, "");
}

export function sanitizeVaultId(raw) {
  let id = (raw || "default").trim();
  if (id.endsWith(".cdeck")) id = id.slice(0, -6);
  if (!id || id.length > 64) {
    throw new Error("Vault ID must be 1-64 characters");
  }
  if (id.includes("..") || id.includes("/") || id.includes("\\")) {
    throw new Error("Vault ID contains invalid path characters");
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) {
    throw new Error("Vault ID may only contain letters, digits, '.', '_', and '-'");
  }
  return id;
}

export function extractHostname(rawUrl) {
  if (!rawUrl) return "";
  try {
    const withProto = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
    return new URL(withProto).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return String(rawUrl).trim().toLowerCase().replace(/^www\./, "");
  }
}

export function matchAccountsForHost(entries, pageUrl) {
  const host = extractHostname(pageUrl);
  if (!host || !Array.isArray(entries)) return [];

  return entries
    .filter((e) => !e.deleted && e.kind === "login")
    .map((e) => {
      const entryHost = extractHostname(e.url || "");
      let score = 0;
      if (entryHost && entryHost === host) score = 3;
      else if (entryHost && (host.endsWith(`.${entryHost}`) || entryHost.endsWith(`.${host}`))) score = 2;
      else if ((e.title || "").toLowerCase().includes(host)) score = 1;
      return { entry: e, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || (b.entry.updated_at || 0) - (a.entry.updated_at || 0))
    .map((item) => item.entry);
}

export function isNewOrChangedCredential(entries, pageUrl, username, password, neverSaveHosts = []) {
  const host = extractHostname(pageUrl);
  if (!host || !password) return false;
  if (neverSaveHosts.includes(host)) return false;

  const userNorm = (username || "").trim().toLowerCase();
  const matching = matchAccountsForHost(entries, pageUrl);
  const exact = matching.find((e) => {
    const u = (e.username || "").trim().toLowerCase();
    return (!userNorm || u === userNorm) && e.password === password;
  });
  return !exact;
}

export class HttpStatusError extends Error {
  constructor(status, message, serverMeta = null) {
    super(message);
    this.name = "HttpStatusError";
    this.status = status;
    this.serverMeta = serverMeta;
  }
}

async function parseError(res) {
  const text = await res.text().catch(() => "");
  try {
    const json = JSON.parse(text);
    const msg = json.message || json.error || `HTTP ${res.status}`;
    return new HttpStatusError(res.status, `HTTP ${res.status}: ${msg}`, json.server_meta || null);
  } catch {
    return new HttpStatusError(res.status, `HTTP ${res.status}${text ? `: ${text}` : ""}`);
  }
}

export class CipherDeckSyncClient {
  constructor(fetchImpl = globalThis.fetch.bind(globalThis)) {
    this.fetch = fetchImpl;
  }

  async healthCheck(serverUrl) {
    const base = normalizeBaseUrl(serverUrl);
    const res = await this.fetch(`${base}/health`, { method: "GET" });
    if (!res.ok) throw await parseError(res);
    return res.json();
  }

  async login(serverUrl, username, password) {
    const base = normalizeBaseUrl(serverUrl);
    const res = await this.fetch(`${base}/api/v1/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: username.trim(), password }),
    });
    if (!res.ok) throw await parseError(res);
    return res.json();
  }

  async listVaults(serverUrl, authToken) {
    const base = normalizeBaseUrl(serverUrl);
    const res = await this.fetch(`${base}/api/v1/vaults`, {
      method: "GET",
      headers: { Authorization: `Bearer ${authToken}` },
    });
    if (!res.ok) throw await parseError(res);
    const body = await res.json();
    return body.vaults || [];
  }

  async getMeta(serverUrl, authToken, vaultId) {
    const base = normalizeBaseUrl(serverUrl);
    const id = sanitizeVaultId(vaultId);
    const res = await this.fetch(`${base}/api/v1/vaults/${encodeURIComponent(id)}/meta`, {
      method: "GET",
      headers: { Authorization: `Bearer ${authToken}` },
    });
    if (res.status === 404) return null;
    if (!res.ok) throw await parseError(res);
    return res.json();
  }

  async downloadVault(serverUrl, authToken, vaultId, ifNoneMatchSha = null) {
    const base = normalizeBaseUrl(serverUrl);
    const id = sanitizeVaultId(vaultId);
    const headers = { Authorization: `Bearer ${authToken}` };
    if (ifNoneMatchSha) {
      headers["If-None-Match"] = `"${ifNoneMatchSha}"`;
    }
    const res = await this.fetch(`${base}/api/v1/vaults/${encodeURIComponent(id)}`, {
      method: "GET",
      headers,
    });
    if (res.status === 304) return { notModified: true, bytes: null };
    if (!res.ok) throw await parseError(res);
    const buf = await res.arrayBuffer();
    return {
      notModified: false,
      bytes: new Uint8Array(buf),
      sha256: res.headers.get("x-vault-sha256") || null,
      revision: Number(res.headers.get("x-vault-revision") || 0),
    };
  }

  async uploadVault(serverUrl, authToken, vaultId, bytes, { ifMatchSha = null, ifNoneMatchStar = false } = {}) {
    const base = normalizeBaseUrl(serverUrl);
    const id = sanitizeVaultId(vaultId);
    const headers = {
      Authorization: `Bearer ${authToken}`,
      "Content-Type": "application/octet-stream",
    };
    if (ifNoneMatchStar) {
      headers["If-None-Match"] = "*";
    } else if (ifMatchSha) {
      headers["If-Match"] = `"${ifMatchSha}"`;
    }
    const res = await this.fetch(`${base}/api/v1/vaults/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers,
      body: bytes,
    });
    if (!res.ok) throw await parseError(res);
    return res.json();
  }
}
