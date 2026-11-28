(() => {
  if (window.__cipherdeckInjected) return;
  window.__cipherdeckInjected = true;
  const ext = globalThis.browser ?? globalThis.chrome;

  let activeDropdown = null;

  function isVisible(el) {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden" && el.offsetParent !== null;
  }

  function setInputValue(input, value) {
    if (!input || value == null) return;
    const proto =
      input instanceof HTMLTextAreaElement
        ? window.HTMLTextAreaElement.prototype
        : input instanceof HTMLSelectElement
          ? window.HTMLSelectElement.prototype
          : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(input, value);
    else input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function normalizeFieldKey(str) {
    return (str || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  function getFieldLabels(el) {
    const labels = [];
    if (el.name) labels.push(el.name);
    if (el.id) {
      labels.push(el.id);
      const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (lbl?.textContent) labels.push(lbl.textContent);
    }
    const parentLabel = el.closest("label");
    if (parentLabel?.textContent) labels.push(parentLabel.textContent);
    if (el.placeholder) labels.push(el.placeholder);
    const aria = el.getAttribute("aria-label");
    if (aria) labels.push(aria);
    if (el.autocomplete && el.autocomplete !== "off") labels.push(el.autocomplete);
    return labels.map(normalizeFieldKey).filter(Boolean);
  }

  function fillCustomFields(scope, customFields, usedInputs) {
    if (!Array.isArray(customFields) || customFields.length === 0) return false;
    const candidates = Array.from(
      scope.querySelectorAll("input, textarea, select")
    ).filter((el) => {
      if (usedInputs.has(el) || !isVisible(el) || el.disabled || el.readOnly) return false;
      if (el instanceof HTMLInputElement) {
        const t = (el.type || "text").toLowerCase();
        if (["hidden", "submit", "button", "reset", "image", "file", "checkbox", "radio"].includes(t)) {
          return false;
        }
      }
      return true;
    });

    let filledAny = false;
    for (const cf of customFields) {
      const keyNorm = normalizeFieldKey(cf?.key);
      if (!keyNorm || cf?.value == null || cf.value === "") continue;
      let match = candidates.find(
        (el) => !usedInputs.has(el) && getFieldLabels(el).some((lbl) => lbl === keyNorm)
      );
      if (!match) {
        match = candidates.find(
          (el) =>
            !usedInputs.has(el) &&
            getFieldLabels(el).some((lbl) => lbl.includes(keyNorm) || keyNorm.includes(lbl))
        );
      }
      if (match) {
        setInputValue(match, cf.value);
        usedInputs.add(match);
        filledAny = true;
      }
    }
    return filledAny;
  }

  function findUsernameInput(pwInput) {
    const scope = pwInput?.form || document;
    const candidates = Array.from(
      scope.querySelectorAll(
        'input[type="email"], input[type="text"], input[autocomplete="username"], input[name*="user" i], input[name*="email" i], input[name*="login" i]'
      )
    ).filter(isVisible);

    if (candidates.length === 0) return null;
    if (pwInput) {
      const pwIdx = Array.from(scope.querySelectorAll("input")).indexOf(pwInput);
      const before = candidates.filter(
        (c) => Array.from(scope.querySelectorAll("input")).indexOf(c) < pwIdx
      );
      if (before.length > 0) return before[before.length - 1];
    }
    return candidates[0];
  }

  function findPasswordInputs(scope = document) {
    return Array.from(scope.querySelectorAll('input[type="password"]')).filter(isVisible);
  }

  function fillForm(username, password, anchorPw = null, customFields = []) {
    const pws = anchorPw ? [anchorPw] : findPasswordInputs();
    const usedInputs = new Set();
    let filled = false;
    if (pws.length > 0) {
      const userField = findUsernameInput(pws[0]);
      if (userField && username) {
        setInputValue(userField, username);
        usedInputs.add(userField);
        filled = true;
      }
      for (const pw of pws) {
        setInputValue(pw, password);
        usedInputs.add(pw);
        filled = true;
      }
    }
    const scope = pws[0]?.form || document;
    if (fillCustomFields(scope, customFields, usedInputs)) {
      filled = true;
    }
    return filled;
  }

  function closeDropdown() {
    if (activeDropdown) {
      activeDropdown.remove();
      activeDropdown = null;
    }
  }

  async function showAutofillDropdown(targetInput) {
    closeDropdown();
    const res = await ext.runtime
      .sendMessage({ type: "GET_MATCHING_ACCOUNTS", url: window.location.href })
      .catch(() => null);
    if (!res) return;

    const rect = targetInput.getBoundingClientRect();
    const host = document.createElement("div");
    host.style.position = "fixed";
    host.style.left = `${Math.max(8, rect.left)}px`;
    host.style.top = `${Math.min(window.innerHeight - 60, rect.bottom + 4)}px`;
    host.style.zIndex = "2147483647";

    const shadow = host.attachShadow({ mode: "closed" });
    const box = document.createElement("div");
    box.setAttribute(
      "style",
      "min-width:240px;max-width:320px;background:#18181b;color:#f4f4f5;border:1px solid #3f3f46;border-radius:10px;box-shadow:0 12px 30px rgba(0,0,0,.45);font-family:system-ui,sans-serif;font-size:13px;overflow:hidden;"
    );

    if (!res.unlocked) {
      const msg = document.createElement("div");
      msg.textContent = "CipherDeck is locked — click toolbar icon to unlock";
      msg.setAttribute("style", "padding:10px 12px;color:#a1a1aa;");
      box.appendChild(msg);
    } else if (res.accounts.length === 0) {
      return;
    } else {
      for (const acc of res.accounts) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.setAttribute(
          "style",
          "display:block;width:100%;text-align:left;padding:9px 12px;background:transparent;border:none;border-bottom:1px solid #27272a;color:#f4f4f5;cursor:pointer;"
        );
        const title = document.createElement("div");
        title.textContent = acc.title || window.location.hostname;
        title.setAttribute("style", "font-weight:600;");
        const user = document.createElement("div");
        user.textContent = acc.username || "(no username)";
        user.setAttribute("style", "font-size:12px;color:#a1a1aa;");
        btn.append(title, user);
        btn.addEventListener("mousedown", (e) => {
          e.preventDefault();
          fillForm(
            acc.username,
            acc.password,
            targetInput.type === "password" ? targetInput : null,
            acc.custom_fields || []
          );
          closeDropdown();
        });
        box.appendChild(btn);
      }
    }

    shadow.appendChild(box);
    document.documentElement.appendChild(host);
    activeDropdown = host;
  }

  function showSavePrompt({ url, hostname, title, username, password }) {
    const existing = document.getElementById("cipherdeck-save-banner");
    if (existing) existing.remove();

    const host = document.createElement("div");
    host.id = "cipherdeck-save-banner";
    host.style.cssText = "position:fixed;top:14px;right:14px;z-index:2147483647;";
    const shadow = host.attachShadow({ mode: "closed" });

    const card = document.createElement("div");
    card.setAttribute(
      "style",
      "width:320px;background:#18181b;color:#f4f4f5;border:1px solid #3b82f6;border-radius:12px;padding:14px;box-shadow:0 16px 40px rgba(0,0,0,.5);font-family:system-ui,sans-serif;font-size:13px;"
    );

    const h = document.createElement("div");
    h.textContent = `Save account for ${hostname}?`;
    h.setAttribute("style", "font-weight:700;margin-bottom:6px;font-size:14px;");

    const sub = document.createElement("div");
    sub.textContent = username ? `Username: ${username}` : "New password detected";
    sub.setAttribute("style", "color:#a1a1aa;margin-bottom:12px;word-break:break-all;");

    const row = document.createElement("div");
    row.setAttribute("style", "display:flex;gap:8px;justify-content:flex-end;");

    const neverBtn = document.createElement("button");
    neverBtn.textContent = "Never";
    neverBtn.setAttribute("style", "background:#27272a;color:#d4d4d8;border:none;border-radius:7px;padding:7px 10px;cursor:pointer;");
    neverBtn.onclick = async () => {
      await ext.runtime.sendMessage({ type: "NEVER_SAVE_HOST", url, host: hostname });
      host.remove();
    };

    const dismissBtn = document.createElement("button");
    dismissBtn.textContent = "Not Now";
    dismissBtn.setAttribute("style", "background:#27272a;color:#d4d4d8;border:none;border-radius:7px;padding:7px 10px;cursor:pointer;");
    dismissBtn.onclick = () => host.remove();

    const saveBtn = document.createElement("button");
    saveBtn.textContent = "Save & Sync";
    saveBtn.setAttribute("style", "background:#2563eb;color:#fff;border:none;border-radius:7px;padding:7px 12px;font-weight:600;cursor:pointer;");
    saveBtn.onclick = async () => {
      saveBtn.disabled = true;
      saveBtn.textContent = "Saving...";
      try {
        await ext.runtime.sendMessage({
          type: "SAVE_PENDING_CREDENTIAL",
          url,
          title,
          username,
          password,
        });
      } finally {
        host.remove();
      }
    };

    row.append(neverBtn, dismissBtn, saveBtn);
    card.append(h, sub, row);
    shadow.appendChild(card);
    document.documentElement.appendChild(host);
    setTimeout(() => host.remove(), 20000);
  }

  document.addEventListener(
    "focusin",
    (e) => {
      const t = e.target;
      if (!(t instanceof HTMLInputElement)) return;
      if (t.type === "password" || t.autocomplete === "username" || t.type === "email") {
        showAutofillDropdown(t);
      } else {
        closeDropdown();
      }
    },
    true
  );

  document.addEventListener(
    "mousedown",
    (e) => {
      if (activeDropdown && !activeDropdown.contains(e.target)) {
        closeDropdown();
      }
    },
    true
  );

  document.addEventListener(
    "submit",
    async (e) => {
      const form = e.target;
      if (!(form instanceof HTMLFormElement)) return;
      const pws = findPasswordInputs(form);
      if (pws.length === 0) return;
      const password = pws[0].value;
      if (!password) return;
      const userField = findUsernameInput(pws[0]);
      const username = userField ? userField.value.trim() : "";

      const res = await ext.runtime
        .sendMessage({
          type: "CHECK_NEW_CREDENTIAL",
          url: window.location.href,
          title: document.title || window.location.hostname,
          username,
          password,
        })
        .catch(() => null);

      if (res?.shouldPrompt) {
        showSavePrompt({
          url: window.location.href,
          hostname: res.hostname,
          title: document.title || res.hostname,
          username,
          password,
        });
      }
    },
    true
  );

  ext.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "FILL_CREDENTIALS") {
      sendResponse({ ok: fillForm(msg.username, msg.password, null, msg.custom_fields || []) });
    }
  });
})();
