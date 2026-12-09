import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CipherDeckSyncClient,
  HttpStatusError,
  extractHostname,
  isNewOrChangedCredential,
  matchAccountsForHost,
  normalizeBaseUrl,
  sanitizeVaultId,
} from "../src/sync_client.js";
import {
  initSync,
  create_new_vault_json,
  decrypt_cdeck_json,
  encrypt_cdeck_bytes,
  upsert_card_in_vault_json,
  generate_totp_json,
  merge_cdeck_with_remote_json,
} from "../pkg/cipherdeck_wasm.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

test("manifest.json (Firefox) and manifest.chrome.json (Chrome) are valid MV3", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, "manifest.json"), "utf8"));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, "0.1.4");
  assert.ok(manifest.browser_specific_settings?.gecko?.id);
  assert.ok(manifest.background?.scripts?.includes("src/background.js"));
  assert.equal(manifest.action?.default_popup, "src/popup.html");

  const chromeManifest = JSON.parse(fs.readFileSync(path.join(rootDir, "manifest.chrome.json"), "utf8"));
  assert.equal(chromeManifest.manifest_version, 3);
  assert.equal(chromeManifest.version, "0.1.4");
  assert.equal(chromeManifest.background?.service_worker, "src/background.js");
  assert.equal(chromeManifest.action?.default_popup, "src/popup.html");
  assert.equal(chromeManifest.browser_specific_settings, undefined);
});

test("URL normalization, vault_id sanitization, and host matching", () => {
  assert.equal(normalizeBaseUrl("vault.example.com/"), "https://vault.example.com");
  assert.equal(normalizeBaseUrl("http://127.0.0.1:8443/"), "http://127.0.0.1:8443");
  assert.equal(sanitizeVaultId("personal.cdeck"), "personal");
  assert.throws(() => sanitizeVaultId("../escape"));
  assert.equal(extractHostname("https://www.GitHub.com/login"), "github.com");

  const entries = [
    { id: "1", kind: "login", title: "GitHub", url: "https://github.com/login", username: "alice", password: "pw1", deleted: false, updated_at: 10 },
    { id: "2", kind: "login", title: "Gist", url: "https://gist.github.com", username: "alice", password: "pw2", deleted: false, updated_at: 20 },
    { id: "3", kind: "note", title: "github.com notes", url: "", deleted: false, updated_at: 30 },
  ];

  const matches = matchAccountsForHost(entries, "https://github.com/settings");
  assert.equal(matches.length, 2);
  assert.equal(matches[0].id, "1");

  assert.equal(isNewOrChangedCredential(entries, "https://github.com/login", "alice", "pw1"), false);
  assert.equal(isNewOrChangedCredential(entries, "https://github.com/login", "alice", "new-pw"), true);
  assert.equal(isNewOrChangedCredential(entries, "https://newsite.org/signup", "alice", "pw1"), true);
  assert.equal(isNewOrChangedCredential(entries, "https://newsite.org/signup", "alice", "pw1", ["newsite.org"]), false);
});

test("CipherDeckSyncClient login, list, download (304), upload (If-Match & 409)", async () => {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      if (req.method === "POST" && req.url === "/api/v1/login") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ token: "cds_test_tok", username: "alice", expires_at: "2026-12-31T00:00:00Z" }));
        return;
      }
      if (req.headers.authorization !== "Bearer cds_test_tok") {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized", message: "bad token" }));
        return;
      }
      if (req.method === "GET" && req.url === "/api/v1/vaults") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ vaults: [{ vault_id: "personal", revision: 2, sha256: "abc" }] }));
        return;
      }
      if (req.method === "GET" && req.url === "/api/v1/vaults/personal") {
        if (req.headers["if-none-match"] === '"abc"') {
          res.writeHead(304);
          res.end();
          return;
        }
        res.writeHead(200, { "Content-Type": "application/octet-stream", "x-vault-sha256": "abc", "x-vault-revision": "2" });
        res.end(Buffer.from("CDECK\x00\x01\x00" + "x".repeat(90)));
        return;
      }
      if (req.method === "PUT" && req.url === "/api/v1/vaults/personal") {
        if (req.headers["if-match"] === '"stale"') {
          res.writeHead(409, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "conflict", message: "etag mismatch", server_meta: { vault_id: "personal", revision: 2, sha256: "abc" } }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ vault_id: "personal", revision: 3, sha256: "def", size_bytes: body.length }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const client = new CipherDeckSyncClient();

  try {
    const loginRes = await client.login(baseUrl, "alice", "secret");
    assert.equal(loginRes.token, "cds_test_tok");

    const vaults = await client.listVaults(baseUrl, loginRes.token);
    assert.equal(vaults.length, 1);
    assert.equal(vaults[0].vault_id, "personal");

    const notMod = await client.downloadVault(baseUrl, loginRes.token, "personal", "abc");
    assert.equal(notMod.notModified, true);

    const dl = await client.downloadVault(baseUrl, loginRes.token, "personal");
    assert.equal(dl.notModified, false);
    assert.equal(dl.sha256, "abc");

    await assert.rejects(
      () => client.uploadVault(baseUrl, loginRes.token, "personal", new Uint8Array(100), { ifMatchSha: "stale" }),
      (err) => err instanceof HttpStatusError && err.status === 409 && err.serverMeta?.sha256 === "abc"
    );

    const up = await client.uploadVault(baseUrl, loginRes.token, "personal", new Uint8Array(100), { ifMatchSha: "abc" });
    assert.equal(up.revision, 3);
  } finally {
    server.close();
  }
});

test("WASM vault create, decrypt, upsert, TOTP, and merge work without SystemTime panic", () => {
  const wasmBytes = fs.readFileSync(path.join(rootDir, "pkg", "cipherdeck_wasm_bg.wasm"));
  initSync({ module: wasmBytes });

  const pw = "correct-horse-battery-staple";
  const created = JSON.parse(create_new_vault_json("Test Vault", pw, null, null));
  assert.ok(Array.isArray(created.bytes) && created.bytes.length > 0);

  const cdeckBytes = Uint8Array.from(created.bytes);
  const vault = JSON.parse(decrypt_cdeck_json(cdeckBytes, pw, null));
  assert.equal(vault.format_version, 2);

  const upsertedVaultJson = upsert_card_in_vault_json(
    JSON.stringify(vault),
    JSON.stringify({
      title: "Example",
      username: "alice",
      password: "secret",
      url: "https://example.com",
    })
  );
  const upsertedBytes = encrypt_cdeck_bytes(upsertedVaultJson, pw, null, null);
  assert.ok(upsertedBytes.length > 0);

  const totp = JSON.parse(generate_totp_json("JBSWY3DPEHPK3PXP", 1700000000n));
  assert.equal(totp.code.length, 6);

  const merged = JSON.parse(
    merge_cdeck_with_remote_json(JSON.stringify(vault), upsertedBytes, pw, null, null)
  );
  assert.ok(Array.isArray(merged.bytes) && merged.bytes.length > 0);
  const mergedVault = JSON.parse(decrypt_cdeck_json(Uint8Array.from(merged.bytes), pw, null));
  assert.equal(Object.keys(mergedVault.cards).length, 1);
});
