const statusDot = document.getElementById("status-dot");
const statusText = document.getElementById("status-text");
const resumeSelect = document.getElementById("resume-select");
const toggleSkipFilled = document.getElementById("toggle-skipfilled");
const toggleAtsIframes = document.getElementById("toggle-ats-iframes");
const atsIframeLabel = document.getElementById("ats-iframe-label");
const permActions = document.getElementById("perm-actions");
const btnRevokePerms = document.getElementById("btn-revoke-perms");
const profileSummary = document.getElementById("profile-summary");
const profileWarn = document.getElementById("profile-warn");
const bridgeUrlInput = document.getElementById("bridge-url");
const bridgeTokenInput = document.getElementById("bridge-token");

let pageAtsOrigins = [];

function setStatus(ok, text) {
  statusDot.className = `dot ${ok ? "online" : "offline"}`;
  statusText.textContent = text;
}

function showWarnings(warnings) {
  if (Array.isArray(warnings) && warnings.length) {
    profileWarn.textContent = warnings.join(" · ");
    profileWarn.style.display = "block";
  } else {
    profileWarn.textContent = "";
    profileWarn.style.display = "none";
  }
}

function applyDocumentLabels(profile) {
  const labels = {
    ...IAFProfile.DOC_DEFAULT_LABELS,
    ...((profile && profile.document_labels) || {})
  };
  for (const key of IAFProfile.ALLOWED_DOC_KEYS) {
    const el = document.getElementById(`label-${key}`);
    if (el && labels[key]) el.textContent = labels[key];
  }
  if (resumeSelect.options[0] && labels.resume_primary) {
    resumeSelect.options[0].textContent = labels.resume_primary;
  }
  if (resumeSelect.options[1] && labels.resume_secondary) {
    resumeSelect.options[1].textContent = labels.resume_secondary;
  }
}

async function getActiveHttpTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id || !tab.url || !/^https?:/i.test(tab.url)) {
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

async function refreshPermissionsUi(tab) {
  pageAtsOrigins = [];
  if (tab) {
    const det = await new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: "DETECT_TAB_ATS", tabId: tab.id }, (res) => {
        if (chrome.runtime.lastError) resolve(null);
        else resolve(res);
      });
    });
    pageAtsOrigins = Array.isArray(det?.origins) ? det.origins : [];
  }

  if (pageAtsOrigins.length > 0) {
    const hosts = pageAtsOrigins.map((p) => p.replace(/^https:\/\//, "").replace(/\/\*$/, "")).join(", ");
    atsIframeLabel.textContent = `Allow embedded ATS iframe (${hosts})`;
    toggleAtsIframes.disabled = false;
    toggleAtsIframes.checked = await chrome.permissions.contains({ origins: pageAtsOrigins });
  } else {
    atsIframeLabel.textContent = "No cross-origin ATS iframes detected on this page";
    toggleAtsIframes.checked = false;
    toggleAtsIframes.disabled = true;
  }

  const allPerms = await chrome.permissions.getAll();
  const defaultOrigins = new Set(["http://127.0.0.1:8765/*", "http://localhost:8765/*"]);
  const extraOrigins = (allPerms.origins || []).filter((o) => !defaultOrigins.has(o));
  permActions.style.display = extraOrigins.length > 0 ? "block" : "none";
}

async function refreshState() {
  const data = await chrome.storage.local.get(["resumeChoice", "skipFilled", "profile", "bridgeUrl", "bridgeToken"]);
  resumeSelect.value = data.resumeChoice || "primary";
  toggleSkipFilled.checked = data.skipFilled !== undefined ? Boolean(data.skipFilled) : true;
  bridgeUrlInput.value = data.bridgeUrl || "http://127.0.0.1:8765";
  bridgeTokenInput.value = data.bridgeToken || "";

  applyDocumentLabels(data.profile);

  const tab = await getActiveHttpTab();
  await refreshPermissionsUi(tab);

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
      else if (res && res.reason === "bad_token") setStatus(false, "Ready · Bridge token rejected");
      else if (res && res.reason === "invalid_url") setStatus(false, "Invalid Bridge URL configured");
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
  if (!pageAtsOrigins.length) {
    toggleAtsIframes.checked = false;
    return;
  }
  if (toggleAtsIframes.checked) {
    const granted = await chrome.permissions.request({ origins: pageAtsOrigins });
    toggleAtsIframes.checked = granted;
    setStatus(granted, granted ? "ATS iframe access enabled for this origin" : "ATS iframe permission declined");
  } else {
    await chrome.permissions.remove({ origins: pageAtsOrigins });
    setStatus(true, "Revoked ATS iframe access for this origin");
  }
  const tab = await getActiveHttpTab();
  await refreshPermissionsUi(tab);
});

btnRevokePerms.addEventListener("click", async () => {
  const allPerms = await chrome.permissions.getAll();
  const defaultOrigins = new Set(["http://127.0.0.1:8765/*", "http://localhost:8765/*"]);
  const extraOrigins = (allPerms.origins || []).filter((o) => !defaultOrigins.has(o));
  if (extraOrigins.length) {
    await chrome.permissions.remove({ origins: extraOrigins });
    setStatus(true, `Revoked ${extraOrigins.length} optional host permission(s)`);
  }
  const tab = await getActiveHttpTab();
  await refreshPermissionsUi(tab);
});

document.getElementById("btn-open-hud").addEventListener("click", async () => {
  const tab = await getActiveHttpTab();
  if (!tab) { setStatus(false, "Open an http/https form page first."); return; }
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
  if (!tab) { setStatus(false, "Open an http/https form page first."); return; }
  chrome.runtime.sendMessage({ type: "START_AUTOFILL", tabId: tab.id, injectFirst: true }, (res) => {
    if (!res?.ok) setStatus(false, res?.error || "Autofill failed on this page");
    else window.close();
  });
});

document.getElementById("btn-clear").addEventListener("click", async () => {
  const tab = await getActiveHttpTab();
  if (!tab) { setStatus(false, "Open an http/https form page first."); return; }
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
        applyDocumentLabels(res.profile);
        showWarnings(res.warnings);
        const warnNote = res.warnings?.length ? ` (${res.warnings.length} notes)` : "";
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
      applyDocumentLabels(res.profile);
      showWarnings(res.warnings);
      setStatus(true, "Synced profile from local bridge");
    } else {
      setStatus(false, res?.error || "Bridge unavailable or unauthorized");
    }
  });
});

document.getElementById("btn-save-bridge").addEventListener("click", async () => {
  const check = IAFPermissions.validateBridgeUrl(bridgeUrlInput.value);
  if (!check.ok) {
    setStatus(false, check.error);
    return;
  }

  if (!check.isDefaultPort) {
    if (!(await chrome.permissions.contains({ origins: [check.originPattern] }))) {
      const granted = await chrome.permissions.request({ origins: [check.originPattern] });
      if (!granted) {
        setStatus(false, "Bridge host permission declined");
        return;
      }
    }
  }

  await chrome.storage.local.set({
    bridgeUrl: check.url,
    bridgeToken: bridgeTokenInput.value.trim()
  });

  const tab = await getActiveHttpTab();
  await refreshPermissionsUi(tab);

  chrome.runtime.sendMessage({ type: "BRIDGE_HEALTH" }, (res) => {
    if (res?.online) setStatus(true, "Bridge connected & authenticated");
    else if (res && res.reason === "bad_token") setStatus(false, "Saved settings (bridge rejected token)");
    else setStatus(false, "Saved settings (bridge unreachable)");
  });
});

document.querySelectorAll('.pdf-grid input[type="file"]').forEach((input) => {
  input.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    const docKey = input.dataset.docKey;
    if (!file || !docKey) return;
    if (file.size > IAFProfile.MAX_PDF_BYTES) {
      setStatus(false, "PDF too large (max 8 MB)");
      e.target.value = "";
      return;
    }
    try {
      const buf = await file.arrayBuffer();
      if (!IAFProfile.isValidPdfBytes(buf)) {
        setStatus(false, "Invalid PDF file (missing %PDF- header)");
        return;
      }
      await IAFDb.putDoc(docKey, file.name, buf, "application/pdf");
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
