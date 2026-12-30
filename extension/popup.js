const toggleEnabled = document.getElementById("toggle-enabled");
const btnOpenHud = document.getElementById("btn-open-hud");
const btnAutofill = document.getElementById("btn-autofill");
const cardEl = document.querySelector(".card");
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
const onboardingTip = document.getElementById("onboarding-tip");
const conflictBox = document.getElementById("migration-conflicts-box");
const bridgeUrlInput = document.getElementById("bridge-url");
const bridgeTokenInput = document.getElementById("bridge-token");
const toggleBridgeEnabled = document.getElementById("toggle-bridge-enabled");
const btnSyncBridge = document.getElementById("btn-sync-bridge");
const diagPreview = document.getElementById("diag-preview");
const btnClearAllData = document.getElementById("btn-clear-all-data");
const qaCacheDetails = document.getElementById("qa-cache-details");
const qaCacheCount = document.getElementById("qa-cache-count");
const qaCacheList = document.getElementById("qa-cache-list");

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

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return "";
  if (n < 1024) return `(${n} B)`;
  if (n < 1024 * 1024) return `(${Math.round(n / 1024)} KB)`;
  return `(${(n / (1024 * 1024)).toFixed(1)} MB)`;
}

async function refreshDocsMeta() {
  const metaMap = await IAFDb.listDocMeta();
  for (const key of IAFProfile.ALLOWED_DOC_KEYS) {
    const el = document.getElementById(`status-${key}`);
    const badge = document.getElementById(`meta-${key}`);
    const meta = metaMap[key];
    if (el) el.textContent = meta?.filename || "None";
    if (badge) {
      badge.textContent = meta?.size ? formatBytes(meta.size) : "";
      badge.title = meta?.sha256 ? `SHA-256: ${meta.sha256.slice(0, 16)}...` : "";
    }
  }
}

async function refreshMigrationUi() {
  if (!conflictBox) return;
  conflictBox.textContent = "";
  const conflicts = await IAFDb.listConflicts();
  const migState = await IAFDb.getMigrationState();

  const hasPendingCleanup = migState && migState.status === "cleanup_pending";
  const hasCorruptNotes = Array.isArray(migState?.invalidLegacyKeys) && migState.invalidLegacyKeys.length > 0;
  if (!conflicts.length && !hasPendingCleanup && !hasCorruptNotes) {
    conflictBox.style.display = "none";
    return;
  }

  conflictBox.style.display = "block";
  const heading = document.createElement("strong");
  heading.textContent = conflicts.length
    ? `Document Migration Conflicts (${conflicts.length}) — choose which PDF to keep:`
    : "Document Migration Notices:";
  conflictBox.appendChild(heading);

  if (hasPendingCleanup) {
    const note = document.createElement("div");
    note.textContent = "Legacy DB cleanup paused safely while another tab held a connection.";
    conflictBox.appendChild(note);
  }
  if (hasCorruptNotes) {
    const note = document.createElement("div");
    note.textContent = `Skipped invalid legacy entries: ${migState.invalidLegacyKeys.map((x) => `${x.legacyKey}(${x.reason})`).join(", ")}`;
    conflictBox.appendChild(note);
  }

  for (const c of conflicts) {
    const item = document.createElement("div");
    item.className = "conflict-item";

    const desc = document.createElement("div");
    desc.textContent = `${c.docKey}: current "${c.existingFilename}" ${formatBytes(c.existingSize)} vs legacy "${c.legacyFilename}" ${formatBytes(c.legacySize)}`;
    item.appendChild(desc);

    const actions = document.createElement("div");
    actions.className = "conflict-actions";

    const btnKeep = document.createElement("button");
    btnKeep.type = "button";
    btnKeep.className = "btn-small";
    btnKeep.textContent = "Keep Current";
    btnKeep.addEventListener("click", async () => {
      await IAFDb.resolveConflict(c.docKey, "keep_current");
      await refreshDocsMeta();
      await refreshMigrationUi();
      setStatus(true, `Kept current PDF for ${c.docKey}`);
    });

    const btnLegacy = document.createElement("button");
    btnLegacy.type = "button";
    btnLegacy.className = "btn-small";
    btnLegacy.textContent = "Restore Legacy";
    btnLegacy.addEventListener("click", async () => {
      await IAFDb.resolveConflict(c.docKey, "use_legacy");
      await refreshDocsMeta();
      await refreshMigrationUi();
      setStatus(true, `Restored legacy PDF for ${c.docKey}`);
    });

    actions.appendChild(btnKeep);
    actions.appendChild(btnLegacy);
    item.appendChild(actions);
    conflictBox.appendChild(item);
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

function applyEnabledUi(isEnabled) {
  if (toggleEnabled) toggleEnabled.checked = isEnabled;
  if (cardEl) cardEl.classList.toggle("paused", !isEnabled);
  if (btnOpenHud) btnOpenHud.disabled = !isEnabled;
  if (btnAutofill) btnAutofill.disabled = !isEnabled;
}

function applyBridgeEnabledUi(isBridgeEnabled) {
  if (toggleBridgeEnabled) toggleBridgeEnabled.checked = isBridgeEnabled;
  if (btnSyncBridge) {
    btnSyncBridge.disabled = !isBridgeEnabled;
    btnSyncBridge.style.opacity = isBridgeEnabled ? "" : "0.55";
    btnSyncBridge.style.cursor = isBridgeEnabled ? "" : "not-allowed";
    btnSyncBridge.title = isBridgeEnabled
      ? "Pull profile from authenticated local bridge"
      : "Turn on Local Bridge under Local Bridge Settings";
  }
}

function truncateAnswer(text, maxLen = 80) {
  const s = String(text || "");
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}\u2026` : s;
}

function renderQaCache(cache) {
  if (!qaCacheList || !qaCacheCount) return;
  qaCacheList.textContent = "";
  const scopes = Object.keys(cache || {}).sort((a, b) => {
    if (a === IAFProfile.LEGACY_QA_SCOPE) return 1;
    if (b === IAFProfile.LEGACY_QA_SCOPE) return -1;
    return a.localeCompare(b);
  });
  const total = IAFProfile.countQaEntries(cache);
  qaCacheCount.textContent = String(total);

  if (scopes.length === 0) {
    const empty = document.createElement("div");
    empty.className = "qa-empty";
    empty.textContent = "No learned answers saved yet.";
    qaCacheList.appendChild(empty);
    return;
  }

  for (const scopeKey of scopes) {
    const bucket = cache[scopeKey] || {};
    const questions = Object.keys(bucket).sort();
    if (!questions.length) continue;

    const group = document.createElement("div");
    group.className = "qa-scope-group";
    group.dataset.scopeKey = scopeKey;

    const header = document.createElement("div");
    header.className = "qa-scope-header";

    const name = document.createElement("span");
    name.className = scopeKey === IAFProfile.LEGACY_QA_SCOPE ? "qa-scope-name legacy" : "qa-scope-name";
    name.textContent = scopeKey === IAFProfile.LEGACY_QA_SCOPE
      ? `${scopeKey} (suggest-only)`
      : scopeKey;

    const delScopeBtn = document.createElement("button");
    delScopeBtn.type = "button";
    delScopeBtn.className = "btn-link";
    delScopeBtn.dataset.delScope = scopeKey;
    delScopeBtn.textContent = "Delete";
    delScopeBtn.title = `Delete all learned answers for ${scopeKey}`;
    delScopeBtn.addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "DELETE_QA_SCOPE", scopeKey }, (res) => {
        if (res?.ok) {
          renderQaCache(res.cache || {});
          setStatus(true, `Deleted learned answers for ${scopeKey}`);
        } else {
          setStatus(false, res?.error || "Could not delete scope");
        }
      });
    });

    header.append(name, delScopeBtn);
    group.appendChild(header);

    for (const q of questions) {
      const entry = bucket[q];
      const answerText = typeof entry === "string" ? entry : (entry?.answer || "");

      const row = document.createElement("div");
      row.className = "qa-entry-row";
      row.dataset.question = q;

      const textWrap = document.createElement("div");
      textWrap.className = "qa-entry-text";

      const qEl = document.createElement("span");
      qEl.className = "qa-entry-q";
      qEl.textContent = q;

      const aEl = document.createElement("span");
      aEl.className = "qa-entry-a";
      aEl.textContent = truncateAnswer(answerText);
      if (answerText.length > 80) aEl.title = answerText;

      textWrap.append(qEl, aEl);

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn-link";
      delBtn.dataset.delEntry = q;
      delBtn.textContent = "Delete";
      delBtn.title = "Delete this learned answer";
      delBtn.addEventListener("click", () => {
        chrome.runtime.sendMessage({ type: "DELETE_QA_ENTRY", scopeKey, question: q }, (res) => {
          if (res?.ok) {
            renderQaCache(res.cache || {});
            setStatus(true, "Deleted learned answer");
          } else {
            setStatus(false, res?.error || "Could not delete entry");
          }
        });
      });

      row.append(textWrap, delBtn);
      group.appendChild(row);
    }

    qaCacheList.appendChild(group);
  }
}

async function refreshQaCache() {
  if (!qaCacheList) return;
  const res = await new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: "GET_QA_CACHE" }, (r) => {
      if (chrome.runtime.lastError) resolve(null);
      else resolve(r);
    });
  });
  if (res?.ok) renderQaCache(res.cache || {});
}

async function refreshState() {
  const data = await chrome.storage.local.get(["enabled", "bridgeEnabled", "resumeChoice", "skipFilled", "profile", "bridgeUrl", "bridgeToken"]);
  const isEnabled = data.enabled !== false;
  const savedToken = (data.bridgeToken || "").trim();
  const isBridgeEnabled = data.bridgeEnabled !== undefined ? Boolean(data.bridgeEnabled) : Boolean(savedToken);
  applyEnabledUi(isEnabled);
  applyBridgeEnabledUi(isBridgeEnabled);
  resumeSelect.value = data.resumeChoice || "primary";
  toggleSkipFilled.checked = data.skipFilled !== undefined ? Boolean(data.skipFilled) : true;
  bridgeUrlInput.value = data.bridgeUrl || "http://127.0.0.1:8765";
  bridgeTokenInput.value = data.bridgeToken || "";

  applyDocumentLabels(data.profile);

  const tab = await getActiveHttpTab();
  await refreshPermissionsUi(tab);

  if (data.profile?.personal) {
    profileSummary.textContent = data.profile.personal.full_name || data.profile.personal.email || "Loaded";
    if (onboardingTip) onboardingTip.style.display = "none";
    if (isEnabled) setStatus(true, "Ready (Click Autofill or Open HUD)");
    else setStatus(false, "Paused — toggle On to use ApplyPilot");
  } else {
    profileSummary.textContent = "Not loaded";
    if (onboardingTip) onboardingTip.style.display = "block";
    if (isEnabled) setStatus(false, "Load a profile.json to begin");
    else setStatus(false, "Paused — toggle On to use ApplyPilot");
  }

  await refreshDocsMeta();
  await refreshMigrationUi();
  await refreshQaCache();

  if (isEnabled && isBridgeEnabled && savedToken) {
    chrome.runtime.sendMessage({ type: "BRIDGE_HEALTH" }, (res) => {
      if (res?.online) setStatus(true, "Ready · Local Bridge Connected");
      else if (res && res.reason === "bad_token") setStatus(false, "Ready · Bridge token rejected");
      else if (res && res.reason === "invalid_url") setStatus(false, "Invalid Bridge URL configured");
    });
  }
}

toggleBridgeEnabled?.addEventListener("change", () => {
  const enabled = toggleBridgeEnabled.checked;
  applyBridgeEnabledUi(enabled);
  chrome.runtime.sendMessage({ type: "SET_BRIDGE_ENABLED", enabled }, (res) => {
    if (!res?.ok) {
      applyBridgeEnabledUi(!enabled);
      setStatus(false, res?.error || "Could not update bridge state");
      return;
    }
    if (!enabled) {
      setStatus(true, "Local Bridge turned off (saved token kept)");
      return;
    }
    chrome.runtime.sendMessage({ type: "BRIDGE_HEALTH" }, (health) => {
      if (health?.online) setStatus(true, "Local Bridge turned on · Connected");
      else if (health?.reason === "not_configured") setStatus(false, "Bridge enabled — paste token & click Save");
      else if (health?.reason === "bad_token") setStatus(false, "Bridge enabled — token rejected");
      else if (health?.reason === "invalid_url") setStatus(false, "Invalid Bridge URL configured");
      else setStatus(false, "Bridge enabled — server unreachable");
    });
  });
});

toggleEnabled?.addEventListener("change", () => {
  const enabled = toggleEnabled.checked;
  applyEnabledUi(enabled);
  chrome.runtime.sendMessage({ type: "SET_ENABLED", enabled }, async (res) => {
    if (!res?.ok) {
      applyEnabledUi(!enabled);
      setStatus(false, res?.error || "Could not update extension state");
      return;
    }
    if (!enabled) {
      setStatus(false, "Paused — toggle On to use ApplyPilot");
    } else {
      await refreshState();
    }
  });
});

qaCacheDetails?.addEventListener("toggle", () => {
  if (qaCacheDetails.open) refreshQaCache();
});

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
  if (!toggleEnabled?.checked) { setStatus(false, "Paused — toggle On to use ApplyPilot"); return; }
  const tab = await getActiveHttpTab();
  if (!tab) { setStatus(false, "Open an http/https form page first."); return; }
  chrome.runtime.sendMessage({ type: "OPEN_HUD", tabId: tab.id }, (res) => {
    if (!res?.ok) setStatus(false, res?.error || "Could not open HUD on this page");
  });
});

document.getElementById("btn-autofill").addEventListener("click", async () => {
  if (!toggleEnabled?.checked) { setStatus(false, "Paused — toggle On to use ApplyPilot"); return; }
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
        if (onboardingTip) onboardingTip.style.display = "none";
        applyDocumentLabels(res.profile);
        showWarnings(res.warnings);
        refreshQaCache();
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

document.getElementById("btn-download-template")?.addEventListener("click", async () => {
  try {
    const url = chrome.runtime.getURL("bundled/profile.example.json");
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const text = await resp.text();
    const blob = new Blob([text], { type: "application/json" });
    const dlUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = dlUrl;
    a.download = "profile.example.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(dlUrl), 1000);
    setStatus(true, "Downloaded starter profile.example.json");
  } catch (err) {
    setStatus(false, `Template download failed: ${err.message}`);
  }
});

document.getElementById("btn-export-profile").addEventListener("click", async () => {
  const { profile } = await chrome.storage.local.get("profile");
  if (!profile) { setStatus(false, "No profile to export"); return; }
  const normalized = IAFProfile.validateAndNormalizeProfile(profile).profile;
  const blob = new Blob([JSON.stringify(normalized, null, 2) + "\n"], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "profile.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

document.getElementById("btn-sync-bridge").addEventListener("click", () => {
  if (toggleBridgeEnabled && !toggleBridgeEnabled.checked) {
    setStatus(false, "Local bridge is turned off. Enable it under Local Bridge Settings.");
    return;
  }
  chrome.runtime.sendMessage({ type: "SYNC_BRIDGE_PROFILE" }, (res) => {
    if (res?.ok) {
      profileSummary.textContent = res.profile.personal.full_name || res.profile.personal.email || "Synced";
      applyDocumentLabels(res.profile);
      showWarnings(res.warnings);
      refreshQaCache();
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

  const trimmedToken = bridgeTokenInput.value.trim();
  const bridgeEnabled = toggleBridgeEnabled ? toggleBridgeEnabled.checked || Boolean(trimmedToken) : Boolean(trimmedToken);
  applyBridgeEnabledUi(bridgeEnabled);
  await chrome.storage.local.set({
    bridgeEnabled,
    bridgeUrl: check.url,
    bridgeToken: trimmedToken
  });

  const tab = await getActiveHttpTab();
  await refreshPermissionsUi(tab);

  chrome.runtime.sendMessage({ type: "BRIDGE_HEALTH" }, (res) => {
    if (res?.online) setStatus(true, "Bridge connected & authenticated");
    else if (res?.reason === "disabled") setStatus(true, "Saved settings (Local Bridge is turned off)");
    else if (res?.reason === "not_configured") setStatus(false, "Saved URL (paste token to connect)");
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
    await refreshMigrationUi();
  });
});

document.getElementById("btn-copy-diag")?.addEventListener("click", async () => {
  const store = await chrome.storage.local.get(["enabled", "bridgeEnabled", "profile", "bridgeUrl", "bridgeToken", "resumeChoice", "skipFilled"]);
  const manifest = chrome.runtime.getManifest();
  const perms = await chrome.permissions.getAll();
  const docsMeta = await IAFDb.listDocMeta();
  const conflicts = await IAFDb.listConflicts();
  const migState = await IAFDb.getMigrationState();

  const docsSummary = {};
  for (const key of IAFProfile.ALLOWED_DOC_KEYS) {
    const m = docsMeta[key];
    docsSummary[key] = m
      ? { present: true, filename: m.filename, size: m.size, sha256Prefix: m.sha256 ? m.sha256.slice(0, 12) : null }
      : { present: false };
  }

  const p = store.profile;
  const diag = {
    extensionVersion: manifest.version,
    manifestVersion: manifest.manifest_version,
    grantedOrigins: perms.origins || [],
    profileLoaded: Boolean(p),
    profileSectionsPresent: p ? {
      personal: Boolean(p.personal?.full_name || p.personal?.email),
      educationCount: Array.isArray(p.education) ? p.education.length : 0,
      experienceCount: Array.isArray(p.experience) ? p.experience.length : 0,
      workAuthCountries: Object.keys(p.work_authorization?.by_country || {}),
      customAnswersCount: Array.isArray(p.custom_answers) ? p.custom_answers.length : 0
    } : null,
    qaCacheScopes: Object.keys(p?.custom_qa_cache || {}).length,
    qaCacheEntries: IAFProfile.countQaEntries(p?.custom_qa_cache),
    settings: {
      resumeChoice: store.resumeChoice || "primary",
      skipFilled: store.skipFilled !== undefined ? Boolean(store.skipFilled) : true,
      bridgeEnabled: store.bridgeEnabled !== undefined ? Boolean(store.bridgeEnabled) : Boolean((store.bridgeToken || "").trim()),
      bridgeUrl: store.bridgeUrl || "http://127.0.0.1:8765",
      bridgeTokenConfigured: Boolean(store.bridgeToken)
    },
    documents: docsSummary,
    migration: {
      status: migState?.status || "none",
      version: migState?.version || null,
      conflictCount: conflicts.length,
      recoveredKeys: migState?.recoveredKeys || [],
      invalidLegacyKeysCount: Array.isArray(migState?.invalidLegacyKeys) ? migState.invalidLegacyKeys.length : 0
    }
  };

  const json = JSON.stringify(diag, null, 2);
  if (diagPreview) {
    diagPreview.textContent = json;
    diagPreview.style.display = "block";
  }
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(json);
      setStatus(true, "Copied redacted diagnostics to clipboard");
      return;
    }
  } catch {
    // Headless or restricted clipboard focus: preview is already displayed above.
  }
  setStatus(true, "Generated redacted diagnostics below");
});

let clearArmTimer = null;
btnClearAllData?.addEventListener("click", async () => {
  if (btnClearAllData.dataset.armed !== "1") {
    btnClearAllData.dataset.armed = "1";
    btnClearAllData.classList.add("armed");
    btnClearAllData.textContent = "Click Again to Erase";
    if (clearArmTimer) clearTimeout(clearArmTimer);
    clearArmTimer = setTimeout(() => {
      btnClearAllData.dataset.armed = "";
      btnClearAllData.classList.remove("armed");
      btnClearAllData.textContent = "Clear Local Data";
    }, 5000);
    return;
  }

  if (clearArmTimer) clearTimeout(clearArmTimer);
  btnClearAllData.dataset.armed = "";
  btnClearAllData.classList.remove("armed");
  btnClearAllData.textContent = "Clear Local Data";

  chrome.runtime.sendMessage({ type: "CLEAR_ALL_DATA" }, async (res) => {
    if (res?.ok) {
      if (diagPreview) {
        diagPreview.textContent = "";
        diagPreview.style.display = "none";
      }
      showWarnings([]);
      await refreshState();
      setStatus(true, "Erased all local profile, cache, and PDF data");
    } else {
      setStatus(false, res?.error || "Failed to erase local data");
    }
  });
});

refreshState();
