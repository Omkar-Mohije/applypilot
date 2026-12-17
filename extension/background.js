importScripts("lib/profile.js", "lib/db.js");

const DEFAULT_BRIDGE_URL = "http://127.0.0.1:8765";

const ALLOWED_ATS_HOST_RE = /(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|myworkdayjobs\.com|myworkdaysite\.com|smartrecruiters\.com|icims\.com|bamboohr\.com|jobvite\.com|taleo\.net|successfactors\.(com|eu)|recruitee\.com|breezy\.hr|teamtailor\.com|applytojob\.com|dayforcehcm\.com|ultipro\.com|eightfold\.ai|phenompeople\.com|paylocity\.com|comeet\.com|personio\.(de|com)|join\.com|pinpointhq\.com)$/i;

// Unified lock so SAVE_QA, SYNC_BRIDGE_PROFILE, IMPORT_PROFILE, and startup never race
let profileLock = Promise.resolve();
function withProfileLock(fn) {
  const result = profileLock.then(fn);
  profileLock = result.catch(() => {});
  return result;
}

// Short-lived gesture tokens: tabId -> { runId, runToken, expiresAt }
const activeRunTokens = new Map();
let globalRunCounter = 0;

function mintRunToken(tabId) {
  globalRunCounter += 1;
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const runToken = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const entry = { runId: globalRunCounter, runToken, expiresAt: Date.now() + 15000 };
  activeRunTokens.set(tabId, entry);
  return entry;
}

function isValidRunToken(tabId, token) {
  if (!tabId || !token) return false;
  const entry = activeRunTokens.get(tabId);
  if (!entry || entry.runToken !== token) return false;
  if (Date.now() > entry.expiresAt) {
    activeRunTokens.delete(tabId);
    return false;
  }
  return true;
}

function isAllowedAtsOrigin(origin) {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    return u.protocol === "https:" && ALLOWED_ATS_HOST_RE.test(u.hostname);
  } catch (_e) {
    return false;
  }
}

function isAuthorizedFrame(sender) {
  if (!sender || !sender.tab || !sender.tab.url) return false;
  let topOrigin = "";
  try {
    topOrigin = new URL(sender.tab.url).origin;
  } catch (_e) {
    return false;
  }
  if (!/^https?:\/\//i.test(topOrigin)) return false;
  if (sender.frameId === 0) return true;
  const frameOrigin = sender.origin || "";
  return frameOrigin === topOrigin || isAllowedAtsOrigin(frameOrigin);
}

async function getBridgeConfig() {
  const { bridgeUrl, bridgeToken } = await chrome.storage.local.get(["bridgeUrl", "bridgeToken"]);
  return {
    url: (bridgeUrl || DEFAULT_BRIDGE_URL).replace(/\/+$/, ""),
    token: (bridgeToken || "").trim()
  };
}

async function bridgeFetch(path, options = {}, timeoutMs = 1500) {
  const { url, token } = await getBridgeConfig();
  if (!token) throw new Error("bridge_disabled");
  const headers = new Headers(options.headers || {});
  headers.set("X-Bridge-Token", token);
  return fetch(`${url}${path}`, {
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

async function injectScripts(tabId) {
  try {
    await chrome.scripting.insertCSS({
      target: { tabId, allFrames: true },
      files: ["overlay.css"]
    });
  } catch (_err) {
    // Non-fatal if CSS already applied or restricted subframe skipped
  }
  await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    files: ["lib/profile.js", "lib/matcher.js", "content.js"]
  });
}

chrome.runtime.onInstalled.addListener(() => {
  withProfileLock(async () => {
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
});

chrome.tabs.onRemoved.addListener((tabId) => {
  activeRunTokens.delete(tabId);
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;

  (async () => {
    try {
      if (msg.type === "OPEN_HUD") {
        if (sender.tab) { sendResponse({ ok: false, error: "Unauthorized caller" }); return; }
        const tabId = msg.tabId;
        if (!tabId) { sendResponse({ ok: false, error: "No active tab" }); return; }
        await injectScripts(tabId);
        await chrome.tabs.sendMessage(tabId, { type: "SHOW_HUD" }, { frameId: 0 });
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === "START_AUTOFILL") {
        const tabId = msg.tabId || sender?.tab?.id;
        if (sender?.tab && sender.frameId !== 0) {
          sendResponse({ ok: false, error: "Only top-frame HUD can start autofill" });
          return;
        }
        if (!tabId) { sendResponse({ ok: false, error: "No active tab" }); return; }
        if (msg.injectFirst) {
          await injectScripts(tabId);
        }
        const { runId, runToken } = mintRunToken(tabId);
        // Prepare top frame BEFORE broadcasting so early iframe reports are never cleared
        await chrome.tabs.sendMessage(tabId, { type: "PREPARE_RUN", runId }, { frameId: 0 }).catch(() => {});
        await chrome.tabs.sendMessage(tabId, { type: "RUN_AUTOFILL_FRAME", runId, runToken }).catch(() => {});
        sendResponse({ ok: true, runId });
        return;
      }

      if (msg.type === "GET_RUN_PROFILE") {
        const tabId = sender?.tab?.id;
        if (!isAuthorizedFrame(sender) || !isValidRunToken(tabId, msg.runToken)) {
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

      if (msg.type === "FETCH_DOC") {
        const tabId = sender?.tab?.id;
        if (!isAuthorizedFrame(sender) || !isValidRunToken(tabId, msg.runToken)) {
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
        if (idbDoc && idbDoc.buffer) {
          sendResponse({ ok: true, filename: idbDoc.filename, base64: arrayBufferToBase64(idbDoc.buffer), source: "indexeddb" });
          return;
        }

        // 2. Optional authenticated local bridge
        const { token } = await getBridgeConfig();
        if (token) {
          try {
            const res = await bridgeFetch(`/document/${encodeURIComponent(docKey)}`, { method: "GET" }, 2000);
            if (res.ok) {
              const buf = await res.arrayBuffer();
              const filename = res.headers.get("X-Filename") || `${docKey}.pdf`;
              sendResponse({ ok: true, filename, base64: arrayBufferToBase64(buf), source: "bridge" });
              return;
            }
          } catch (_err) {
            // Bridge offline
          }
        }

        // 3. Optional local bundled/<docKey>.pdf fallback (git-ignored)
        try {
          const res = await fetch(chrome.runtime.getURL(`bundled/${docKey}.pdf`));
          if (res.ok) {
            const buf = await res.arrayBuffer();
            sendResponse({ ok: true, filename: `${docKey}.pdf`, base64: arrayBufferToBase64(buf), source: "bundled" });
            return;
          }
        } catch (_err) {
          // Not bundled
        }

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

      if (msg.type === "APPLY_QA_IN_FRAME") {
        const tabId = sender?.tab?.id;
        if (!tabId || sender.frameId !== 0) { sendResponse({ ok: false }); return; }
        await chrome.tabs.sendMessage(tabId, msg.payload).catch(() => {});
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === "CLEAR_HIGHLIGHTS") {
        if (sender.tab && sender.frameId !== 0) { sendResponse({ ok: false }); return; }
        const tabId = msg.tabId || sender?.tab?.id;
        if (tabId) {
          await chrome.tabs.sendMessage(tabId, { type: "CLEAR_HIGHLIGHTS" }).catch(() => {});
        }
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === "BRIDGE_HEALTH") {
        const { token } = await getBridgeConfig();
        if (!token) {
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
        const result = await withProfileLock(async () => {
          const { profile, warnings } = IAFProfile.validateAndNormalizeProfile(msg.rawProfile);
          await chrome.storage.local.set({ profile });
          return { ok: true, profile, warnings };
        });
        sendResponse(result);
        return;
      }

      if (msg.type === "SYNC_BRIDGE_PROFILE") {
        const result = await withProfileLock(async () => {
          const res = await bridgeFetch("/profile", { method: "GET" }, 1500);
          if (!res.ok) {
            return { ok: false, error: `Bridge returned HTTP ${res.status}` };
          }
          const bridgeRaw = await res.json();
          const { profile: existing } = await chrome.storage.local.get("profile");
          if (existing?.custom_qa_cache) {
            bridgeRaw.custom_qa_cache = { ...(bridgeRaw.custom_qa_cache || {}), ...existing.custom_qa_cache };
          }
          const { profile, warnings } = IAFProfile.validateAndNormalizeProfile(bridgeRaw);
          await chrome.storage.local.set({ profile });
          return { ok: true, profile, warnings, source: "bridge" };
        });
        sendResponse(result);
        return;
      }

      if (msg.type === "SAVE_QA") {
        if (sender?.tab && !isAuthorizedFrame(sender)) {
          sendResponse({ ok: false, error: "Unauthorized frame" });
          return;
        }
        const normQuestion = IAFProfile.normalizeText(msg.question);
        const answer = String(msg.answer || "").trim();
        if (
          IAFProfile.isProtectedQaKey(normQuestion) ||
          !answer ||
          answer.length > 4000 ||
          IAFProfile.isSensitiveFieldText(answer)
        ) {
          sendResponse({ ok: false, error: "Refused to cache sensitive or protected field" });
          return;
        }

        const result = await withProfileLock(async () => {
          const { profile } = await chrome.storage.local.get("profile");
          if (!profile) return { ok: false, error: "No active profile loaded" };
          profile.custom_qa_cache = IAFProfile.sanitizeQaCache({
            ...(profile.custom_qa_cache || {}),
            [normQuestion]: answer
          });
          await chrome.storage.local.set({ profile });

          let syncedToDisk = false;
          const { token } = await getBridgeConfig();
          if (token) {
            try {
              const res = await bridgeFetch(
                "/qa-cache",
                {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ question: normQuestion, answer })
                },
                1500
              );
              syncedToDisk = res.ok;
            } catch (_err) {
              syncedToDisk = false;
            }
          }
          return { ok: true, syncedToDisk };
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
