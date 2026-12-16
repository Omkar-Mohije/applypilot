const ATS_ORIGINS = [
  "https://boards.greenhouse.io/*",
  "https://job-boards.greenhouse.io/*",
  "https://jobs.lever.co/*",
  "https://jobs.ashbyhq.com/*",
  "https://apply.workable.com/*"
];

const statusDot = document.getElementById("status-dot");
const statusText = document.getElementById("status-text");
const resumeSelect = document.getElementById("resume-select");
const toggleSkipFilled = document.getElementById("toggle-skipfilled");
const toggleAtsIframes = document.getElementById("toggle-ats-iframes");
const profileSummary = document.getElementById("profile-summary");
const bridgeUrlInput = document.getElementById("bridge-url");
const bridgeTokenInput = document.getElementById("bridge-token");

function setStatus(ok, text) {
  statusDot.className = `dot ${ok ? "online" : "offline"}`;
  statusText.textContent = text;
}

async function getActiveHttpTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id || !tab.url || !/^https?:/i.test(tab.url)) {
    setStatus(false, "Open an http/https form page first.");
    return null;
  }
  return tab;
}

async function refreshDocsMeta() {
  const metaMap = await IAFDb.listDocMeta();
  for (const key of IAFProfile.ALLOWED_DOC_KEYS) {
    const el = document.getElementById(`status-${key}`);
    if (el) el.textContent = metaMap[key]?.filename || "None";
  }
}

async function refreshState() {
  const data = await chrome.storage.local.get(["resumeChoice", "skipFilled", "profile", "bridgeUrl", "bridgeToken"]);
  resumeSelect.value = data.resumeChoice || "primary";
  toggleSkipFilled.checked = data.skipFilled !== undefined ? Boolean(data.skipFilled) : true;
  bridgeUrlInput.value = data.bridgeUrl || "http://127.0.0.1:8765";
  bridgeTokenInput.value = data.bridgeToken || "";

  const hasAtsPerm = await chrome.permissions.contains({ origins: ATS_ORIGINS });
  toggleAtsIframes.checked = hasAtsPerm;

  if (data.profile?.personal) {
    profileSummary.textContent = data.profile.personal.full_name || data.profile.personal.email || "Loaded";
    setStatus(true, "Ready (Click Autofill or Open HUD)");
  } else {
    profileSummary.textContent = "Not loaded";
    setStatus(false, "Load a profile.json to begin");
  }

  await refreshDocsMeta();

  if (data.bridgeToken) {
    chrome.runtime.sendMessage({ type: "BRIDGE_HEALTH" }, (res) => {
      if (res?.online) setStatus(true, "Ready · Local Bridge Connected");
    });
  }
}

resumeSelect.addEventListener("change", () => {
  chrome.storage.local.set({ resumeChoice: resumeSelect.value });
});

toggleSkipFilled.addEventListener("change", () => {
  chrome.storage.local.set({ skipFilled: toggleSkipFilled.checked });
});

toggleAtsIframes.addEventListener("change", async () => {
  if (toggleAtsIframes.checked) {
    const granted = await chrome.permissions.request({ origins: ATS_ORIGINS });
    toggleAtsIframes.checked = granted;
    setStatus(granted, granted ? "ATS iframe access enabled" : "ATS iframe permission declined");
  } else {
    await chrome.permissions.remove({ origins: ATS_ORIGINS });
    setStatus(true, "Restricted to same-origin frames only");
  }
});

document.getElementById("btn-open-hud").addEventListener("click", async () => {
  const tab = await getActiveHttpTab();
  if (!tab) return;
  chrome.runtime.sendMessage({ type: "OPEN_HUD", tabId: tab.id }, (res) => {
    if (!res?.ok) setStatus(false, res?.error || "Could not open HUD on this page");
  });
});

document.getElementById("btn-autofill").addEventListener("click", async () => {
  const { profile } = await chrome.storage.local.get("profile");
  if (!profile) {
    setStatus(false, "Load a profile.json first.");
    return;
  }
  const tab = await getActiveHttpTab();
  if (!tab) return;
  chrome.runtime.sendMessage({ type: "START_AUTOFILL", tabId: tab.id, injectFirst: true }, (res) => {
    if (!res?.ok) setStatus(false, res?.error || "Autofill failed on this page");
    else window.close();
  });
});

document.getElementById("btn-clear").addEventListener("click", async () => {
  const tab = await getActiveHttpTab();
  if (!tab) return;
  chrome.runtime.sendMessage({ type: "CLEAR_HIGHLIGHTS", tabId: tab.id });
});

document.getElementById("import-profile").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const rawProfile = JSON.parse(await file.text());
    chrome.runtime.sendMessage({ type: "IMPORT_PROFILE", rawProfile }, (res) => {
      if (res?.ok) {
        profileSummary.textContent = res.profile.personal.full_name || res.profile.personal.email || "Loaded";
        const warnNote = res.warnings?.length ? ` (${res.warnings.length} warnings)` : "";
        setStatus(true, `Imported ${file.name}${warnNote}`);
      } else {
        setStatus(false, res?.error || "Invalid profile");
      }
    });
  } catch (err) {
    setStatus(false, `JSON error: ${err.message}`);
  } finally {
    e.target.value = "";
  }
});

document.getElementById("btn-export-profile").addEventListener("click", async () => {
  const { profile } = await chrome.storage.local.get("profile");
  if (!profile) { setStatus(false, "No profile to export"); return; }
  const blob = new Blob([JSON.stringify(profile, null, 2) + "\n"], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "profile.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

document.getElementById("btn-sync-bridge").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "SYNC_BRIDGE_PROFILE" }, (res) => {
    if (res?.ok) {
      profileSummary.textContent = res.profile.personal.full_name || res.profile.personal.email || "Synced";
      setStatus(true, "Synced profile from local bridge");
    } else {
      setStatus(false, res?.error || "Bridge unavailable or unauthorized");
    }
  });
});

document.getElementById("btn-save-bridge").addEventListener("click", async () => {
  await chrome.storage.local.set({
    bridgeUrl: bridgeUrlInput.value.trim() || "http://127.0.0.1:8765",
    bridgeToken: bridgeTokenInput.value.trim()
  });
  chrome.runtime.sendMessage({ type: "BRIDGE_HEALTH" }, (res) => {
    if (res?.online) setStatus(true, "Bridge connected & authenticated");
    else setStatus(false, "Saved settings (bridge unreachable or bad token)");
  });
});

document.querySelectorAll('.pdf-grid input[type="file"]').forEach((input) => {
  input.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    const docKey = input.dataset.docKey;
    if (!file || !docKey) return;
    try {
      const buf = await file.arrayBuffer();
      await IAFDb.putDoc(docKey, file.name, buf, file.type || "application/pdf");
      await refreshDocsMeta();
      setStatus(true, `Saved ${file.name} to IndexedDB`);
    } catch (err) {
      setStatus(false, `Failed to store PDF: ${err.message}`);
    } finally {
      e.target.value = "";
    }
  });
});

document.querySelectorAll("[data-del-key]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    await IAFDb.deleteDoc(btn.dataset.delKey);
    await refreshDocsMeta();
  });
});

refreshState();
