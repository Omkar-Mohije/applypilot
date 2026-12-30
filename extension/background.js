importScripts("lib/profile.js", "lib/permissions.js", "lib/db.js");

const CONTENT_SCRIPT_FILES = [
  "lib/profile.js",
  "lib/permissions.js",
  "lib/ats_adapters.js",
  "lib/matcher.js",
  "lib/dom_context.js",
  "lib/hud.js",
  "content.js"
];

// Unified lock so SAVE_QA, SYNC_BRIDGE_PROFILE, IMPORT_PROFILE, and startup never race
let profileLock = Promise.resolve();
function withProfileLock(fn) {
  const result = profileLock.then(fn);
  profileLock = result.catch(() => {});
  return result;
}

// Short-lived gesture tokens: tabId -> { runId, runToken, expiresAt, qaExpiresAt, registeredFrames, frameRegistrations, consumedQaKeys }
const activeRunTokens = new Map();
let globalRunCounter = 0;

function mintRunToken(tabId) {
  globalRunCounter += 1;
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const runToken = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const now = Date.now();
  const entry = {
    runId: globalRunCounter,
    runToken,
    expiresAt: now + 15000,
    qaExpiresAt: now + 10 * 60 * 1000,
    registeredFrames: new Set(),
    frameRegistrations: new Map(),
    consumedQaKeys: new Set()
  };
  activeRunTokens.set(tabId, entry);
  return entry;
}

function getValidRunEntry(tabId, token, allowQaWindow = false) {
  if (!tabId || !token) return null;
  const entry = activeRunTokens.get(tabId);
  if (!entry || entry.runToken !== token) return null;
  const deadline = allowQaWindow ? entry.qaExpiresAt : entry.expiresAt;
  if (Date.now() > deadline) {
    if (Date.now() > entry.qaExpiresAt) activeRunTokens.delete(tabId);
    return null;
  }
  return entry;
}

function isExtensionPageSender(sender) {
  if (!sender || sender.id !== chrome.runtime.id || typeof sender.url !== "string") return false;
  try {
    const popup = new URL(chrome.runtime.getURL("popup.html"));
    const u = new URL(sender.url);
    if (u.origin !== popup.origin || u.pathname !== popup.pathname) return false;
    if (sender.origin && sender.origin !== popup.origin) return false;
    // Reject any sender from a tab whose URL is not the extension's own popup.html.
    // Chrome sets sender.tab on popup.html when opened as a browser tab (e.g. in Playwright E2E),
    // whereas content scripts always have a non-extension sender.tab.url populated by the browser process.
    if (sender.tab) {
      if (typeof sender.tab.url !== "string") return false;
      const tabUrl = new URL(sender.tab.url);
      if (tabUrl.origin !== popup.origin || tabUrl.pathname !== popup.pathname) return false;
    }
    return true;
  } catch (_e) {
    return false;
  }
}

function isAuthorizedFrame(sender) {
  if (!sender || !sender.tab || !sender.tab.url) return false;
  let topOrigin;
  try {
    topOrigin = new URL(sender.tab.url).origin;
  } catch (_e) {
    return false;
  }
  if (!/^https?:\/\//i.test(topOrigin)) return false;
  if (sender.frameId === 0) return true;
  let frameOrigin = sender.origin || "";
  if (!frameOrigin && sender.url) {
    try {
      frameOrigin = new URL(sender.url).origin;
    } catch (_e) {}
  }
  return frameOrigin === topOrigin || IAFPermissions.isAllowedAtsOrigin(frameOrigin);
}

async function getBridgeConfig() {
  const { bridgeEnabled, bridgeUrl, bridgeToken } = await chrome.storage.local.get(["bridgeEnabled", "bridgeUrl", "bridgeToken"]);
  const token = (bridgeToken || "").trim();
  const enabled = bridgeEnabled !== undefined ? Boolean(bridgeEnabled) : Boolean(token);
  const check = IAFPermissions.validateBridgeUrl(bridgeUrl);
  if (!check.ok) {
    return { enabled, valid: false, error: check.error, url: "", token };
  }
  return {
    enabled,
    valid: true,
    url: check.url,
    originPattern: check.originPattern,
    token
  };
}

async function bridgeFetch(path, options = {}, timeoutMs = 1500) {
  const cfg = await getBridgeConfig();
  if (!cfg.enabled) throw new Error("Local bridge is turned off. Enable it under Local Bridge Settings.");
  if (!cfg.valid) throw new Error(cfg.error || "Invalid bridge URL");
  if (!cfg.token) throw new Error("Bridge token not configured. Paste token from bridge/server.py.");
  const headers = new Headers(options.headers || {});
  headers.set("X-Bridge-Token", cfg.token);
  return fetch(`${cfg.url}${path}`, {
    ...options,
    headers,
    signal: AbortSignal.timeout(timeoutMs)
  });
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function injectScripts(tabId, allFrames = true) {
  const target = allFrames ? { tabId, allFrames: true } : { tabId, frameIds: [0] };
  try {
    await chrome.scripting.insertCSS({
      target,
      files: ["overlay.css"]
    });
  } catch (_err) {}
  await chrome.scripting.executeScript({
    target,
    files: CONTENT_SCRIPT_FILES
  });
}

async function readBoundedPdfResponse(res) {
  const clHeader = res.headers?.get?.("Content-Length");
  if (clHeader !== null && clHeader !== undefined) {
    const cl = Number(clHeader);
    if (Number.isFinite(cl) && cl > IAFProfile.MAX_PDF_BYTES) {
      return { ok: false, error: "Document exceeds 8 MB limit" };
    }
  }
  const buf = await res.arrayBuffer();
  if (buf.byteLength > IAFProfile.MAX_PDF_BYTES) {
    return { ok: false, error: "Document exceeds 8 MB limit" };
  }
  if (!IAFProfile.isValidPdfBytes(buf)) {
    return { ok: false, error: "Invalid or corrupted PDF payload" };
  }
  return { ok: true, buffer: buf };
}

async function startupTasks() {
  await IAFDb.migrateLegacyDocs().catch(() => {});
  await withProfileLock(async () => {
    const data = await chrome.storage.local.get(["resumeChoice", "skipFilled", "profile"]);
    await chrome.storage.local.set({
      resumeChoice: data.resumeChoice || "primary",
      skipFilled: data.skipFilled !== undefined ? Boolean(data.skipFilled) : true
    });
    if (data.profile) {
      const { profile } = IAFProfile.validateAndNormalizeProfile(data.profile);
      await chrome.storage.local.set({ profile });
    }
  }).catch(() => {});
}

chrome.runtime.onInstalled.addListener(() => {
  startupTasks();
});

chrome.runtime.onStartup.addListener(() => {
  IAFDb.migrateLegacyDocs().catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
  activeRunTokens.delete(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) {
    activeRunTokens.delete(tabId);
  }
});

async function isExtensionEnabled() {
  const { enabled } = await chrome.storage.local.get("enabled");
  return enabled !== false;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;

  (async () => {
    try {
      if (msg.type === "SET_ENABLED") {
        if (!isExtensionPageSender(sender)) { sendResponse({ ok: false, error: "Unauthorized caller" }); return; }
        const enabled = Boolean(msg.enabled);
        await chrome.storage.local.set({ enabled });
        if (!enabled) activeRunTokens.clear();
        sendResponse({ ok: true, enabled });
        return;
      }

      if (msg.type === "SET_BRIDGE_ENABLED") {
        if (!isExtensionPageSender(sender)) { sendResponse({ ok: false, error: "Unauthorized caller" }); return; }
        const bridgeEnabled = Boolean(msg.enabled);
        await chrome.storage.local.set({ bridgeEnabled });
        sendResponse({ ok: true, enabled: bridgeEnabled });
        return;
      }

      if (msg.type === "OPEN_HUD") {
        if (!isExtensionPageSender(sender)) { sendResponse({ ok: false, error: "Unauthorized caller" }); return; }
        if (!(await isExtensionEnabled())) { sendResponse({ ok: false, error: "ApplyPilot is paused" }); return; }
        const tabId = msg.tabId;
        if (!tabId) { sendResponse({ ok: false, error: "No active tab" }); return; }
        await injectScripts(tabId, false);
        await chrome.tabs.sendMessage(tabId, { type: "SHOW_HUD" }, { frameId: 0 });
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === "DETECT_TAB_ATS") {
        if (!isExtensionPageSender(sender)) { sendResponse({ ok: false, error: "Unauthorized caller" }); return; }
        const tabId = msg.tabId;
        if (!tabId) { sendResponse({ ok: false, origins: [] }); return; }
        // Only inspect top frame (frameIds: [0]) without injecting autofill scripts into subframes
        await chrome.scripting.executeScript({
          target: { tabId, frameIds: [0] },
          files: ["lib/permissions.js"]
        });
        const [res] = await chrome.scripting.executeScript({
          target: { tabId, frameIds: [0] },
          func: () => {
            const perms = globalThis.IAFPermissions;
            if (!perms) return [];
            const topOrigin = location.origin;
            const origins = new Set();
            const walk = (node) => {
              if (!node || !node.querySelectorAll) return;
              node.querySelectorAll("iframe").forEach((iframe) => {
                const src = iframe.getAttribute("src") || "";
                if (!src || src === "about:blank") return;
                try {
                  const abs = new URL(src, location.href).href;
                  const pat = perms.getAtsOriginPatternForFrameUrl(abs, topOrigin);
                  if (pat) origins.add(pat);
                } catch (_e) {}
              });
              node.querySelectorAll("*").forEach((el) => {
                if (el.shadowRoot) walk(el.shadowRoot);
              });
            };
            // eslint-disable-next-line no-undef
            walk(document);
            return Array.from(origins);
          }
        });
        sendResponse({ ok: true, origins: Array.isArray(res?.result) ? res.result : [] });
        return;
      }

      if (msg.type === "START_AUTOFILL") {
        if (!isExtensionPageSender(sender) && (!sender?.tab || sender.frameId !== 0 || !isAuthorizedFrame(sender))) {
          sendResponse({ ok: false, error: "Only top-frame HUD or extension popup can start autofill" });
          return;
        }
        if (!(await isExtensionEnabled())) { sendResponse({ ok: false, error: "ApplyPilot is paused" }); return; }
        const tabId = isExtensionPageSender(sender) ? msg.tabId : sender.tab.id;
        if (!tabId) { sendResponse({ ok: false, error: "No active tab" }); return; }
        if (msg.injectFirst) {
          await injectScripts(tabId, true);
        }
        const { runId, runToken } = mintRunToken(tabId);
        await chrome.tabs.sendMessage(tabId, { type: "PREPARE_RUN", runId }, { frameId: 0 }).catch(() => {});
        await chrome.tabs.sendMessage(tabId, { type: "RUN_AUTOFILL_FRAME", runId, runToken }).catch(() => {});
        sendResponse({ ok: true, runId });
        return;
      }

      if (msg.type === "GET_RUN_PROFILE") {
        if (!(await isExtensionEnabled())) { sendResponse({ ok: false, error: "ApplyPilot is paused" }); return; }
        const tabId = sender?.tab?.id;
        if (!isAuthorizedFrame(sender) || !getValidRunEntry(tabId, msg.runToken, false)) {
          sendResponse({ ok: false, error: "Unauthorized frame or expired gesture token" });
          return;
        }
        const { profile, resumeChoice, skipFilled } = await chrome.storage.local.get(["profile", "resumeChoice", "skipFilled"]);
        if (!profile) {
          sendResponse({ ok: false, error: "No profile loaded. Import a profile.json in the popup." });
          return;
        }
        sendResponse({
          ok: true,
          profile,
          resumeChoice: resumeChoice || "primary",
          skipFilled: skipFilled !== undefined ? Boolean(skipFilled) : true
        });
        return;
      }

      if (msg.type === "REGISTER_UNANSWERED") {
        if (!(await isExtensionEnabled())) { sendResponse({ ok: false, error: "ApplyPilot is paused" }); return; }
        const tabId = sender?.tab?.id;
        const entry = getValidRunEntry(tabId, msg.runToken, false);
        if (!isAuthorizedFrame(sender) || !entry) {
          sendResponse({ ok: false, error: "Unauthorized or expired run token" });
          return;
        }
        const frameToken = String(msg.frameToken || "").trim();
        if (!frameToken || frameToken.length > 32) {
          sendResponse({ ok: false, error: "Invalid frame token" });
          return;
        }
        if (entry.registeredFrames.has(sender.frameId) || entry.frameRegistrations.has(frameToken)) {
          sendResponse({ ok: false, error: "Duplicate unanswered-field registration" });
          return;
        }
        const itemsMap = new Map();
        const rawItems = Array.isArray(msg.items) ? msg.items.slice(0, 100) : [];
        for (const it of rawItems) {
          const elId = String(it?.elId || "").trim();
          const normQ = IAFProfile.normalizeText(it?.question);
          if (!elId || elId.length > 32 || !normQ || IAFProfile.isProtectedQaKey(normQ)) continue;
          itemsMap.set(elId, normQ);
        }
        const regUrl = sender.url && /^https?:/i.test(sender.url) ? sender.url : sender.tab?.url;
        const regScopeKey = IAFProfile.computeScopeKey(regUrl);
        entry.registeredFrames.add(sender.frameId);
        entry.frameRegistrations.set(frameToken, { frameId: sender.frameId, scopeKey: regScopeKey, items: itemsMap });
        sendResponse({ ok: true, count: itemsMap.size });
        return;
      }

      if (msg.type === "FETCH_DOC") {
        if (!(await isExtensionEnabled())) { sendResponse({ ok: false, error: "ApplyPilot is paused" }); return; }
        const tabId = sender?.tab?.id;
        if (!isAuthorizedFrame(sender) || !getValidRunEntry(tabId, msg.runToken, false)) {
          sendResponse({ ok: false, error: "Unauthorized frame or expired gesture token" });
          return;
        }
        const docKey = msg.docKey;
        if (!IAFProfile.ALLOWED_DOC_KEYS.includes(docKey)) {
          sendResponse({ ok: false, error: "Invalid document key" });
          return;
        }

        // 1. IndexedDB uploaded document
        const idbDoc = await IAFDb.getDoc(docKey);
        if (idbDoc && idbDoc.buffer && IAFProfile.isValidPdfBytes(idbDoc.buffer)) {
          sendResponse({ ok: true, filename: idbDoc.filename, base64: arrayBufferToBase64(idbDoc.buffer), source: "indexeddb" });
          return;
        }

        // 2. Optional authenticated local bridge
        const cfg = await getBridgeConfig();
        if (cfg.enabled && cfg.valid && cfg.token) {
          try {
            const res = await bridgeFetch(`/document/${encodeURIComponent(docKey)}`, { method: "GET" }, 2000);
            if (res.ok) {
              const bounded = await readBoundedPdfResponse(res);
              if (bounded.ok) {
                const filename = res.headers.get("X-Filename") || `${docKey}.pdf`;
                sendResponse({ ok: true, filename, base64: arrayBufferToBase64(bounded.buffer), source: "bridge" });
                return;
              }
              sendResponse({ ok: false, error: bounded.error });
              return;
            }
          } catch (_err) {}
        }

        // 3. Optional local bundled/<docKey>.pdf fallback (git-ignored)
        try {
          const res = await fetch(chrome.runtime.getURL(`bundled/${docKey}.pdf`));
          if (res.ok) {
            const bounded = await readBoundedPdfResponse(res);
            if (bounded.ok) {
              sendResponse({ ok: true, filename: `${docKey}.pdf`, base64: arrayBufferToBase64(bounded.buffer), source: "bundled" });
              return;
            }
          }
        } catch (_err) {}

        sendResponse({ ok: false, error: `Document '${docKey}' not uploaded.` });
        return;
      }

      if (msg.type === "SEND_TOP_FRAME") {
        const tabId = sender?.tab?.id;
        if (!isAuthorizedFrame(sender)) { sendResponse({ ok: false }); return; }
        await chrome.tabs.sendMessage(tabId, msg.payload, { frameId: 0 }).catch(() => {});
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === "APPLY_QA_IN_FRAME" || msg.type === "FOCUS_FIELD") {
        const tabId = sender?.tab?.id;
        if (!tabId || sender.frameId !== 0 || !isAuthorizedFrame(sender)) { sendResponse({ ok: false }); return; }
        const entry = activeRunTokens.get(tabId);
        const fToken = msg.frameToken || msg.payload?.frameToken;
        const reg = fToken && entry ? entry.frameRegistrations.get(fToken) : null;
        const opts = reg ? { frameId: reg.frameId } : undefined;
        const res = await chrome.tabs.sendMessage(tabId, msg.payload, opts).catch(() => null);
        sendResponse(res || { ok: true });
        return;
      }

      if (msg.type === "CLEAR_HIGHLIGHTS") {
        if (!isExtensionPageSender(sender) && (!sender?.tab || sender.frameId !== 0 || !isAuthorizedFrame(sender))) {
          sendResponse({ ok: false, error: "Unauthorized caller" });
          return;
        }
        const tabId = isExtensionPageSender(sender) ? msg.tabId : sender.tab.id;
        if (tabId) {
          await chrome.tabs.sendMessage(tabId, { type: "CLEAR_HIGHLIGHTS" }).catch(() => {});
        }
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === "BRIDGE_HEALTH") {
        if (!isExtensionPageSender(sender)) { sendResponse({ ok: false, online: false, authOk: false, error: "Unauthorized caller" }); return; }
        const cfg = await getBridgeConfig();
        if (!cfg.enabled) {
          sendResponse({ online: false, authOk: false, reason: "disabled" });
          return;
        }
        if (!cfg.valid) {
          sendResponse({ online: false, authOk: false, reason: "invalid_url" });
          return;
        }
        if (!cfg.token) {
          sendResponse({ online: false, authOk: false, reason: "not_configured" });
          return;
        }
        try {
          const res = await bridgeFetch("/health", { method: "GET" }, 1200);
          sendResponse({
            online: res.ok,
            authOk: res.status !== 401 && res.status !== 403,
            reason: res.status === 401 || res.status === 403 ? "bad_token" : res.ok ? "ok" : "error"
          });
        } catch (_err) {
          sendResponse({ online: false, authOk: false, reason: "offline" });
        }
        return;
      }

      if (msg.type === "IMPORT_PROFILE") {
        if (!isExtensionPageSender(sender)) { sendResponse({ ok: false, error: "Unauthorized caller" }); return; }
        const result = await withProfileLock(async () => {
          const { profile: existing } = await chrome.storage.local.get("profile");
          const { profile, warnings } = IAFProfile.validateAndNormalizeProfile(msg.rawProfile);
          if (existing?.custom_qa_cache) {
            // Preserve existing newer entries and never drop or widen any existing scope
            profile.custom_qa_cache = IAFProfile.mergeQaCaches(profile.custom_qa_cache, existing.custom_qa_cache);
          }
          await chrome.storage.local.set({ profile });
          return { ok: true, profile, warnings };
        });
        sendResponse(result);
        return;
      }

      if (msg.type === "SYNC_BRIDGE_PROFILE") {
        if (!isExtensionPageSender(sender)) { sendResponse({ ok: false, error: "Unauthorized caller" }); return; }
        const cfg = await getBridgeConfig();
        if (!cfg.enabled) {
          sendResponse({ ok: false, error: "Local bridge is turned off. Enable it under Local Bridge Settings." });
          return;
        }
        if (!cfg.valid) {
          sendResponse({ ok: false, error: cfg.error || "Invalid bridge URL" });
          return;
        }
        if (!cfg.token) {
          sendResponse({ ok: false, error: "Bridge token not configured. Paste token from bridge/server.py." });
          return;
        }
        const result = await withProfileLock(async () => {
          const res = await bridgeFetch("/profile", { method: "GET" }, 1500);
          if (!res.ok) {
            return { ok: false, error: `Bridge returned HTTP ${res.status}` };
          }
          const bridgeRaw = await res.json();
          if (!bridgeRaw || typeof bridgeRaw !== "object" || Array.isArray(bridgeRaw)) {
            return { ok: false, error: "Bridge returned invalid profile JSON object" };
          }
          const { profile: existing } = await chrome.storage.local.get("profile");
          if (existing?.custom_qa_cache) {
            bridgeRaw.custom_qa_cache = IAFProfile.mergeQaCaches(bridgeRaw.custom_qa_cache, existing.custom_qa_cache);
          }
          const { profile, warnings } = IAFProfile.validateAndNormalizeProfile(bridgeRaw);
          await chrome.storage.local.set({ profile });
          return { ok: true, profile, warnings, source: "bridge" };
        });
        sendResponse(result);
        return;
      }

      if (msg.type === "GET_QA_CACHE") {
        if (!isExtensionPageSender(sender)) { sendResponse({ ok: false, error: "Unauthorized caller" }); return; }
        const { profile } = await chrome.storage.local.get("profile");
        const cache = IAFProfile.sanitizeQaCache(profile?.custom_qa_cache);
        sendResponse({
          ok: true,
          cache,
          scopeCount: Object.keys(cache).length,
          totalEntries: IAFProfile.countQaEntries(cache)
        });
        return;
      }

      if (msg.type === "DELETE_QA_ENTRY") {
        if (!isExtensionPageSender(sender)) { sendResponse({ ok: false, error: "Unauthorized caller" }); return; }
        const scopeKey = typeof msg.scopeKey === "string"
          ? (msg.scopeKey === IAFProfile.LEGACY_QA_SCOPE ? IAFProfile.LEGACY_QA_SCOPE : msg.scopeKey.trim().toLowerCase())
          : "";
        const rawQ = typeof msg.question === "string" ? msg.question.trim() : "";
        const normQ = IAFProfile.normalizeText(rawQ);
        if (
          !IAFProfile.isValidScopeKey(scopeKey) ||
          !rawQ ||
          !normQ ||
          ["__proto__", "constructor", "prototype"].includes(rawQ) ||
          ["__proto__", "constructor", "prototype"].includes(normQ)
        ) {
          sendResponse({ ok: false, error: "Invalid scopeKey or question" });
          return;
        }
        const result = await withProfileLock(async () => {
          const { profile } = await chrome.storage.local.get("profile");
          if (!profile) return { ok: false, error: "No active profile loaded" };
          const cache = IAFProfile.sanitizeQaCache(profile.custom_qa_cache);
          let deleted = false;
          if (Object.prototype.hasOwnProperty.call(cache, scopeKey)) {
            const bucket = cache[scopeKey];
            if (Object.prototype.hasOwnProperty.call(bucket, normQ)) {
              delete bucket[normQ];
              deleted = true;
              if (Object.keys(bucket).length === 0) {
                delete cache[scopeKey];
              }
            }
          }
          if (deleted) {
            profile.custom_qa_cache = cache;
            await chrome.storage.local.set({ profile });
          }
          return {
            ok: true,
            deleted,
            cache,
            scopeCount: Object.keys(cache).length,
            totalEntries: IAFProfile.countQaEntries(cache)
          };
        });
        sendResponse(result);
        return;
      }

      if (msg.type === "DELETE_QA_SCOPE") {
        if (!isExtensionPageSender(sender)) { sendResponse({ ok: false, error: "Unauthorized caller" }); return; }
        const scopeKey = typeof msg.scopeKey === "string"
          ? (msg.scopeKey === IAFProfile.LEGACY_QA_SCOPE ? IAFProfile.LEGACY_QA_SCOPE : msg.scopeKey.trim().toLowerCase())
          : "";
        if (!IAFProfile.isValidScopeKey(scopeKey)) {
          sendResponse({ ok: false, error: "Invalid scopeKey" });
          return;
        }
        const result = await withProfileLock(async () => {
          const { profile } = await chrome.storage.local.get("profile");
          if (!profile) return { ok: false, error: "No active profile loaded" };
          const cache = IAFProfile.sanitizeQaCache(profile.custom_qa_cache);
          let deleted = false;
          if (Object.prototype.hasOwnProperty.call(cache, scopeKey)) {
            delete cache[scopeKey];
            deleted = true;
          }
          if (deleted) {
            profile.custom_qa_cache = cache;
            await chrome.storage.local.set({ profile });
          }
          return {
            ok: true,
            deleted,
            cache,
            scopeCount: Object.keys(cache).length,
            totalEntries: IAFProfile.countQaEntries(cache)
          };
        });
        sendResponse(result);
        return;
      }

      if (msg.type === "CLEAR_ALL_DATA") {
        if (!isExtensionPageSender(sender)) { sendResponse({ ok: false, error: "Unauthorized caller" }); return; }
        await withProfileLock(async () => {
          await chrome.storage.local.clear();
          await IAFDb.clearAllDocs();
          activeRunTokens.clear();
        });
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === "SAVE_QA") {
        if (!(await isExtensionEnabled())) { sendResponse({ ok: false, error: "ApplyPilot is paused" }); return; }
        const tabId = sender?.tab?.id;
        if (!sender?.tab || !isAuthorizedFrame(sender)) {
          sendResponse({ ok: false, error: "Unauthorized caller or frame" });
          return;
        }
        const entry = getValidRunEntry(tabId, msg.runToken, true);
        if (!entry) {
          sendResponse({ ok: false, error: "Expired or invalid run token" });
          return;
        }
        const frameToken = String(msg.frameToken || "").trim();
        const elId = String(msg.elId || "").trim();
        const normQuestion = IAFProfile.normalizeText(msg.question);
        const answer = String(msg.answer || "").trim();

        const reg = entry.frameRegistrations.get(frameToken);
        if (!reg || (sender.frameId !== 0 && sender.frameId !== reg.frameId)) {
          sendResponse({ ok: false, error: "Unregistered frame for Q&A write" });
          return;
        }
        if (!elId || reg.items.get(elId) !== normQuestion) {
          sendResponse({ ok: false, error: "Field was not registered as unanswered in this run" });
          return;
        }
        const consumeKey = `${frameToken}:${elId}`;
        if (entry.consumedQaKeys.has(consumeKey)) {
          sendResponse({ ok: false, error: "Replayed Q&A cache write rejected" });
          return;
        }

        if (
          IAFProfile.isProtectedQaKey(normQuestion) ||
          !answer ||
          answer.length > 4000 ||
          IAFProfile.isSensitiveFieldText(answer) ||
          IAFProfile.CONSENT_FIELD_RE.test(answer)
        ) {
          sendResponse({ ok: false, error: "Refused to cache sensitive or protected field" });
          return;
        }

        const senderUrl = sender.url && /^https?:/i.test(sender.url) ? sender.url : sender.tab?.url;
        const senderScope = IAFProfile.computeScopeKey(senderUrl);
        const scopeKey = sender.frameId === 0 && reg.scopeKey ? reg.scopeKey : senderScope;
        if (!scopeKey || scopeKey === IAFProfile.LEGACY_QA_SCOPE) {
          sendResponse({ ok: false, error: "Could not derive valid scope from sender URL" });
          return;
        }

        entry.consumedQaKeys.add(consumeKey);
        reg.items.delete(elId);

        const result = await withProfileLock(async () => {
          const { profile } = await chrome.storage.local.get("profile");
          if (!profile) return { ok: false, error: "No active profile loaded" };
          const scopedCache = IAFProfile.sanitizeQaCache(profile.custom_qa_cache);
          const existingBucket = scopedCache[scopeKey] || {};
          scopedCache[scopeKey] = {
            ...existingBucket,
            [normQuestion]: { answer, savedAt: Date.now() }
          };
          profile.custom_qa_cache = IAFProfile.sanitizeQaCache(scopedCache);
          await chrome.storage.local.set({ profile });

          let syncedToDisk = false;
          const cfg = await getBridgeConfig();
          if (cfg.enabled && cfg.valid && cfg.token) {
            try {
              const res = await bridgeFetch(
                "/qa-cache",
                {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ scopeKey, question: normQuestion, answer })
                },
                1500
              );
              syncedToDisk = res.ok;
            } catch (_err) {
              syncedToDisk = false;
            }
          }
          return { ok: true, scopeKey, syncedToDisk };
        });
        sendResponse(result);
        return;
      }

      sendResponse({ ok: false, error: "Unknown message type" });
    } catch (err) {
      sendResponse({ ok: false, error: String(err?.message || err) });
    }
  })();
  return true;
});
