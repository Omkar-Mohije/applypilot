(() => {
  if (window.__IAF_CONTENT_LOADED__) return;
  window.__IAF_CONTENT_LOADED__ = true;

  const {
    MAX_PDF_BYTES,
    normalizeText,
    isSensitiveFieldText,
    isProtectedQaKey,
    isValidPdfBytes,
    CONSENT_FIELD_RE,
    OTHER_PERSON_SECTION_RE
  } = globalThis.IAFProfile;
  const { QUESTION_HINT_RE, matchFileField, matchField, chooseBestOption } = globalThis.IAFMatcher;
  const {
    cleanText,
    querySelectorAllDeep,
    isHoneypot,
    getLabelText,
    getGroupLabel,
    outlinePath,
    ancestorHints,
    scanControls
  } = globalThis.IAFDom;
  const Adapters = globalThis.IAFAdapters;
  const { createHudController } = globalThis.IAFHud;

  const IS_TOP = window === window.top;
  const FRAME_TOKEN = Math.random().toString(36).slice(2, 10);

  const elToId = new WeakMap();
  const fieldRegistry = new Map();
  let idCounter = 0;
  let scanStamp = 0;

  let activeRunId = 0;
  let activeRunToken = "";
  let unansweredEls = new WeakSet();
  let elToQaMeta = new WeakMap();

  let isRunning = false;
  let queuedRun = null;
  let isProgrammaticChange = false;

  const frameReports = new Map();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function getStableId(el) {
    let id = elToId.get(el);
    if (!id) {
      id = `el-${++idCounter}`;
      elToId.set(el, id);
    }
    return id;
  }

  function pruneDisconnectedRegistry() {
    for (const [id, entry] of fieldRegistry.entries()) {
      if (!entry.el || !entry.el.isConnected) {
        fieldRegistry.delete(id);
      }
    }
  }

  function isContextValid() {
    try {
      return typeof chrome !== "undefined" && Boolean(chrome.runtime && chrome.runtime.id);
    } catch (_e) {
      return false;
    }
  }

  function safeSendMessage(payload) {
    return new Promise((resolve) => {
      if (!isContextValid()) { resolve(null); return; }
      try {
        chrome.runtime.sendMessage(payload, (res) => {
          if (chrome.runtime.lastError) { resolve(null); return; }
          resolve(res);
        });
      } catch (_e) {
        resolve(null);
      }
    });
  }

  function prepareShadowRoot(sr) {
    if (sr.__iafChangeBound) return;
    sr.__iafChangeBound = true;
    // "change" does not cross shadow boundaries, so attach per shadow root for trusted passive learning
    sr.addEventListener("change", onUserChange, true);
  }

  function setInputValueCore(el, value, dispatchBlur) {
    try { el.focus({ preventScroll: true }); } catch (_e) {}
    el.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));

    const tag = el.tagName.toLowerCase();
    if (tag === "div" && el.getAttribute("contenteditable") === "true") {
      el.textContent = String(value);
      el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    } else {
      const proto = tag === "textarea"
        ? HTMLTextAreaElement.prototype
        : tag === "select"
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(el, value);
      else el.value = value;

      try {
        el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, data: String(value), inputType: "insertText" }));
      } catch (_e) {
        el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      }
      el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    }

    if (dispatchBlur) {
      el.dispatchEvent(new FocusEvent("blur", { bubbles: true, composed: true }));
      el.dispatchEvent(new FocusEvent("focusout", { bubbles: true, composed: true }));
    }
  }

  function setNativeValue(el, value) {
    setInputValueCore(el, value, true);
  }

  function setSearchValueWithoutBlur(el, value) {
    // React-Select, Workday, and Ashby comboboxes close their popup list on blur/focusout.
    setInputValueCore(el, value, false);
  }

  function realClick(el) {
    ["mousedown", "mouseup", "click"].forEach((t) => {
      el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, composed: true }));
    });
  }

  function sameValue(actual, expected, type) {
    if (type === "date" || type === "month") return actual === expected;
    if (type === "number") return actual !== "" && Number(actual) === Number(expected);
    if (type === "tel") {
      const actualDigits = actual.replace(/\D/g, "");
      const expectedDigits = expected.replace(/\D/g, "");
      return actualDigits.length >= 7 && (expectedDigits.endsWith(actualDigits) || actualDigits.endsWith(expectedDigits));
    }
    return normalizeText(actual) === normalizeText(expected) || actual.trim() === expected.trim();
  }

  async function setAndVerify(el, value, type) {
    setNativeValue(el, value);
    await sleep(40);
    if (sameValue(el.value, value, type)) return true;
    setNativeValue(el, value);
    await sleep(120);
    return sameValue(el.value, value, type);
  }

  function visibleComboboxOptions(comboboxEl) {
    const els = Adapters
      ? Adapters.findComboboxOptionElements(comboboxEl, document, (d, sel) => querySelectorAllDeep(d, sel, prepareShadowRoot))
      : querySelectorAllDeep(document, '[role="option"], [role="listbox"] li', prepareShadowRoot);
    return els.filter((o) => globalThis.IAFDom.isVisible(o));
  }

  async function waitForComboboxOptions(comboboxEl, preExistingSet, timeoutMs = 1500) {
    const started = Date.now();
    let lastCount = -1;
    let stable = 0;
    let found = [];

    const hasControls = Boolean(comboboxEl.getAttribute("aria-controls") || comboboxEl.getAttribute("aria-owns"));
    while (Date.now() - started < timeoutMs) {
      const all = visibleComboboxOptions(comboboxEl);
      found = hasControls ? all : all.filter((o) => !preExistingSet.has(o));
      if (found.length && found.length === lastCount) {
        stable += 1;
        if (stable >= 2) return found;
      } else {
        stable = 0;
      }
      lastCount = found.length;
      await sleep(100);
    }
    return found;
  }

  async function applyValue(field, value) {
    const strVal = String(value);

    if (field.kind === "text" || field.kind === "textarea") {
      return setAndVerify(field.el, strVal, field.type);
    }

    if (field.kind === "richtext") {
      setInputValueCore(field.el, strVal, true);
      await sleep(30);
      return normalizeText(field.el.textContent) === normalizeText(strVal);
    }

    if (field.kind === "select") {
      const match = chooseBestOption(field.options, strVal);
      if (!match) return false;
      setNativeValue(field.el, match.value);
      await sleep(30);
      return field.el.value === match.value;
    }

    if (field.kind === "checkbox") {
      // Never untick anything; only tick when explicitly decided as routine consent.
      if (value !== true) return false;
      if (field.el.checked) return true;
      field.el.click();
      await sleep(30);
      return Boolean(field.el.checked);
    }

    if (field.kind === "radio_group") {
      const match = chooseBestOption(field.options, strVal);
      if (!match || !match.el) return false;
      match.el.click();
      await sleep(30);
      return Boolean(match.el.checked);
    }

    if (field.kind === "aria_radiogroup") {
      const match = chooseBestOption(field.options, strVal);
      if (!match || !match.el) return false;
      realClick(match.el);
      await sleep(30);
      return (
        match.el.getAttribute("aria-checked") === "true" ||
        match.el.getAttribute("data-checked") === "true" ||
        match.el.getAttribute("aria-selected") === "true"
      );
    }

    if (field.kind === "aria_combobox") {
      const isInput = field.el.tagName.toLowerCase() === "input";
      const prevVal = isInput ? field.el.value : null;
      const preExisting = new Set(visibleComboboxOptions(field.el));

      try { field.el.focus({ preventScroll: true }); } catch (_e) {}
      if (field.el.ownerDocument.activeElement !== field.el) {
        field.el.dispatchEvent(new FocusEvent("focus", { bubbles: false, composed: true }));
      }
      realClick(field.el);
      if (isInput) {
        setSearchValueWithoutBlur(field.el, strVal);
      } else {
        field.el.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      }

      let optionEls = await waitForComboboxOptions(field.el, preExisting, 1500);
      if (!optionEls.length && isInput) {
        field.el.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
        optionEls = await waitForComboboxOptions(field.el, preExisting, 600);
      }

      const opts = optionEls.map((el) => ({
        el,
        value: cleanText(el.innerText || el.textContent),
        label: cleanText(el.innerText || el.textContent)
      }));
      const match = chooseBestOption(opts, strVal);
      if (match) {
        realClick(match.el);
        await sleep(50);
        return true;
      }

      if (isInput && prevVal !== null) setNativeValue(field.el, prevVal);
      field.el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      return false;
    }
    return false;
  }

  function isFieldAlreadyPopulated(field) {
    if (field.kind === "text") {
      const val = (field.el.value || "").trim();
      if (!val) return false;
      if (field.type === "tel") return val.replace(/\D/g, "").length >= 7;
      return true;
    }
    if (field.kind === "textarea") return Boolean((field.el.value || "").trim());
    if (field.kind === "richtext") return Boolean((field.el.textContent || "").trim());
    if (field.kind === "select") {
      const val = (field.el.value || "").trim();
      if (!val) return false;
      const opt = field.el.options[field.el.selectedIndex];
      const lbl = normalizeText(opt ? opt.textContent : "");
      return !["", "select", "choose", "please select", "select an option", "select one"].includes(lbl);
    }
    if (field.kind === "checkbox") return Boolean(field.el.checked);
    if (field.kind === "radio_group") return field.options.some((o) => o.el.checked);
    if (field.kind === "aria_radiogroup") return field.options.some((o) => o.el.getAttribute("aria-checked") === "true");
    if (field.kind === "aria_combobox") {
      if (field.el.tagName.toLowerCase() === "input") return Boolean((field.el.value || "").trim());
      const txt = normalizeText(field.el.innerText || field.el.textContent);
      const ph = normalizeText(field.placeholder || field.label);
      return Boolean(txt) && txt !== ph && !["select", "choose", "please select", "select an option", "select one", "select"].includes(txt);
    }
    if (field.kind === "file") return Boolean(field.el.files && field.el.files.length > 0);
    return false;
  }

  function decodeBase64ToBytes(base64) {
    const str = String(base64 || "");
    const estimatedBytes = Math.floor((str.length * 3) / 4);
    if (estimatedBytes < 12 || estimatedBytes > MAX_PDF_BYTES + 16) {
      throw new Error("PDF exceeds size bounds");
    }
    const binary = atob(str);
    if (binary.length > MAX_PDF_BYTES) {
      throw new Error("PDF exceeds 8 MB limit");
    }
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    if (!isValidPdfBytes(bytes)) {
      throw new Error("Invalid or truncated PDF signature");
    }
    return bytes;
  }

  async function attachFile(field, docKey, runToken) {
    const res = await safeSendMessage({ type: "FETCH_DOC", docKey, runToken });
    if (!res || !res.ok || !res.base64) {
      return { ok: false, missingDoc: true, error: res?.error || "Document unavailable" };
    }

    let bytes;
    try {
      bytes = decodeBase64ToBytes(res.base64);
    } catch (err) {
      return { ok: false, missingDoc: false, error: err.message };
    }

    const filename = String(res.filename || `${docKey}.pdf`);
    const file = new File([bytes], filename, { type: "application/pdf" });

    try {
      const dt = new DataTransfer();
      dt.items.add(file);
      field.el.files = dt.files;
      field.el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      field.el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    } catch (_err) {
      return { ok: false, missingDoc: false, error: "DataTransfer assignment rejected" };
    }

    await sleep(50);
    const attached =
      field.el.files &&
      field.el.files.length === 1 &&
      field.el.files[0].name === filename &&
      field.el.files[0].size === bytes.byteLength;

    return attached
      ? { ok: true, filename }
      : { ok: false, missingDoc: false, error: "File input did not retain attachment" };
  }

  function clearHighlights() {
    querySelectorAllDeep(document, ".iaf-filled, .iaf-missing, .iaf-suggested, .iaf-failed", prepareShadowRoot).forEach((el) => {
      el.classList.remove("iaf-filled", "iaf-missing", "iaf-suggested", "iaf-failed");
    });
  }

  function markField(field, cls) {
    field.el.classList.remove("iaf-filled", "iaf-missing", "iaf-suggested", "iaf-failed");
    field.el.classList.add(cls);
  }

  function registerUnansweredElement(field, label) {
    const meta = { elId: field.elId, label };
    unansweredEls.add(field.el);
    elToQaMeta.set(field.el, meta);
    if (field.kind === "radio_group" && Array.isArray(field.options)) {
      field.options.forEach((opt) => {
        if (opt.el) {
          unansweredEls.add(opt.el);
          elToQaMeta.set(opt.el, meta);
        }
      });
    }
  }

  function skipReasonText(source) {
    switch (source) {
      case "consent_guard": return "consent/legal/declaration checkbox (manual only)";
      case "checkbox_guard": return "checkbox (unclassified, manual only)";
      case "other_person_guard": return "referee/emergency contact section";
      case "demographic_guard": return "demographic field without explicit profile value";
      case "excluded": return "sensitive credential or search control";
      default: return "safety guard";
    }
  }

  let stepObserver = null;
  let stepNotifyTimer = null;

  function nodeHasFormControl(node) {
    if (!node || node.nodeType !== 1) return false;
    if (node.id === "iaf-hud-host") return false;
    if (node.matches?.("input, select, textarea, iframe, [role='combobox'], [role='radiogroup'], button[aria-haspopup='listbox'], [contenteditable='true']")) return true;
    return Boolean(node.querySelector?.("input, select, textarea, iframe, [role='combobox'], [role='radiogroup'], button[aria-haspopup='listbox'], [contenteditable='true']"));
  }

  function startStepObserver() {
    if (!IS_TOP || stepObserver) return;
    stepObserver = new MutationObserver((mutations) => {
      if (!hud.isOpen()) return;
      const addedControl = mutations.some((m) => Array.from(m.addedNodes).some((n) => nodeHasFormControl(n)));
      if (!addedControl) return;
      clearTimeout(stepNotifyTimer);
      stepNotifyTimer = setTimeout(() => {
        hud.setStepBannerVisible(true);
      }, 300);
    });
    stepObserver.observe(document.body || document.documentElement, { childList: true, subtree: true });
  }

  function stopStepObserver() {
    if (stepObserver) {
      stepObserver.disconnect();
      stepObserver = null;
    }
    clearTimeout(stepNotifyTimer);
  }

  const hud = createHudController({
    onFillStep: () => {
      if (!isContextValid()) {
        hud.render(frameReports, "Extension reloaded — refresh this tab (F5) once.");
        return;
      }
      hud.render(frameReports, "Scanning active form...");
      safeSendMessage({ type: "START_AUTOFILL", injectFirst: true });
    },
    onClear: () => {
      safeSendMessage({ type: "CLEAR_HIGHLIGHTS" });
      clearHighlights();
    },
    onClose: () => {
      stopStepObserver();
    },
    onFocusField: (item) => {
      safeSendMessage({
        type: "FOCUS_FIELD",
        payload: { type: "FOCUS_FIELD", frameToken: item.frameToken, elId: item.elId }
      });
    },
    onInsertSuggestion: async (item) => {
      const res = await safeSendMessage({
        type: "APPLY_QA_IN_FRAME",
        frameToken: item.frameToken,
        payload: { type: "APPLY_QA_IN_FRAME", frameToken: item.frameToken, elId: item.elId, answer: item.suggestedValue }
      });
      const rep = frameReports.get(item.frameToken);
      if (rep && res?.ok !== false) {
        rep.filled += 1;
        rep.suggestions = (rep.suggestions || []).filter((s) => s.elId !== item.elId);
      }
      hud.render(frameReports);
    },
    onFillOnly: async (item, val) => {
      const res = await safeSendMessage({
        type: "APPLY_QA_IN_FRAME",
        frameToken: item.frameToken,
        payload: { type: "APPLY_QA_IN_FRAME", frameToken: item.frameToken, elId: item.elId, answer: val }
      });
      const rep = frameReports.get(item.frameToken);
      if (rep && res?.ok !== false) {
        rep.filled += 1;
        rep.unknowns = rep.unknowns.filter((q) => q.elId !== item.elId);
      }
      hud.render(frameReports);
    },
    onFillAndCache: async (item, val) => {
      const res = await safeSendMessage({
        type: "APPLY_QA_IN_FRAME",
        frameToken: item.frameToken,
        payload: { type: "APPLY_QA_IN_FRAME", frameToken: item.frameToken, elId: item.elId, answer: val }
      });
      const normQ = normalizeText(item.label);
      if (activeRunToken && !isProtectedQaKey(normQ) && !isSensitiveFieldText(val) && !CONSENT_FIELD_RE.test(val)) {
        safeSendMessage({
          type: "SAVE_QA",
          runToken: activeRunToken,
          frameToken: item.frameToken,
          elId: item.elId,
          question: normQ,
          answer: val
        });
      }
      const rep = frameReports.get(item.frameToken);
      if (rep && res?.ok !== false) {
        rep.filled += 1;
        rep.unknowns = rep.unknowns.filter((q) => q.elId !== item.elId);
      }
      hud.render(frameReports);
    }
  });

  function openTopHud() {
    if (!IS_TOP) return;
    hud.ensureHud();
    startStepObserver();
  }

  async function runAutofillInThisFrame(runId, runToken) {
    if (!isContextValid()) return;
    if (isRunning) {
      queuedRun = { runId, runToken };
      return;
    }
    isRunning = true;
    try {
      if (IS_TOP) openTopHud();

      const authRes = await safeSendMessage({ type: "GET_RUN_PROFILE", runToken });
      if (!authRes || !authRes.ok) {
        activeRunToken = "";
        if (IS_TOP) hud.render(frameReports, authRes?.error || "Load a profile.json in the popup first.");
        return;
      }

      activeRunToken = runToken;
      unansweredEls = new WeakSet();
      elToQaMeta = new WeakMap();

      const { profile, resumeChoice, skipFilled, tickConsents } = authRes;
      scanStamp += 1;
      pruneDisconnectedRegistry();
      const fields = scanControls({
        doc: document,
        win: window,
        scanStamp,
        getStableId,
        fieldRegistry,
        onShadowRoot: prepareShadowRoot
      });

      let filled = 0;
      let alreadyPopulated = 0;
      let skippedSafety = 0;
      let failed = 0;
      let attachedDocs = 0;
      const suggestions = [];
      const unknowns = [];
      const fieldNotes = [];
      const tickedConsents = [];
      const cacheableItems = [];

      for (const field of fields) {
        const label = field.label || field.ariaLabel || field.placeholder || field.name || field.id || "Field";

        if (
          field.el.dataset?.iafUserEdited === "1" ||
          (field.kind === "checkbox" && isFieldAlreadyPopulated(field)) ||
          (skipFilled && isFieldAlreadyPopulated(field))
        ) {
          markField(field, "iaf-filled");
          alreadyPopulated += 1;
          continue;
        }

        const ctx = {
          sectionHeading: field.sectionHeading,
          ancestorHints: field.ancestorHints,
          eduIdx: field.blockIndex,
          expIdx: field.blockIndex,
          pageUrl: globalThis.location?.href || "",
          tickConsents: tickConsents !== false
        };

        if (field.kind === "file") {
          const docKey = matchFileField(field, resumeChoice, ctx);
          if (!docKey) {
            skippedSafety += 1;
            fieldNotes.push({ kind: "skipped", label, reason: "unrelated file input" });
            continue;
          }
          const res = await attachFile(field, docKey, runToken);
          if (res.ok) {
            markField(field, "iaf-filled");
            filled += 1;
            attachedDocs += 1;
            continue;
          }
          if (res.missingDoc) {
            if (field.required) {
              markField(field, "iaf-missing");
              unknowns.push({
                elId: field.elId,
                label,
                tag: "file",
                required: true,
                canCache: false,
                reason: `Upload '${docKey}' PDF in the popup`
              });
              fieldNotes.push({ kind: "manual", label, reason: `document '${docKey}' not uploaded` });
            }
          } else {
            markField(field, "iaf-failed");
            failed += 1;
            fieldNotes.push({ kind: "failed", label, reason: res.error });
          }
          continue;
        }

        const decision = matchField(field, profile, ctx);

        if (decision.action === "skip") {
          skippedSafety += 1;
          fieldNotes.push({ kind: "skipped", label, reason: skipReasonText(decision.source) });
          continue;
        }

        if (decision.action === "suggest" && decision.value) {
          markField(field, "iaf-suggested");
          const suggestion = { elId: field.elId, label, suggestedValue: decision.value };
          if (decision.reason) suggestion.reason = decision.reason;
          suggestions.push(suggestion);
          continue;
        }

        if (decision.action === "fill" && decision.value !== null) {
          let applied = false;
          isProgrammaticChange = true;
          try {
            applied = await applyValue(field, decision.value);
          } finally {
            isProgrammaticChange = false;
          }
          if (applied) {
            markField(field, "iaf-filled");
            filled += 1;
            if (decision.source === "routine_consent") {
              tickedConsents.push({ elId: field.elId, label });
            }
            continue;
          }
          markField(field, "iaf-failed");
          failed += 1;
          fieldNotes.push({ kind: "failed", label, reason: "control rejected or had no matching option" });
          continue;
        }

        const isOpenQuestion = field.tag === "textarea" || field.kind === "richtext" || QUESTION_HINT_RE.test(label);
        if (field.required || isOpenQuestion) {
          markField(field, "iaf-missing");
          const normQ = normalizeText(label);
          const canCache =
            field.kind !== "checkbox" &&
            field.kind !== "richtext" &&
            !isProtectedQaKey(normQ) &&
            !isSensitiveFieldText(label);
          const reason = isProtectedQaKey(normQ)
            ? "Manual only (sensitive/legal/jurisdiction or profile field)"
            : "";
          unknowns.push({
            elId: field.elId,
            label,
            tag: field.tag,
            required: field.required,
            canCache,
            reason
          });
          fieldNotes.push({ kind: "manual", label, reason: reason || "no matching profile entry" });
          if (canCache) {
            registerUnansweredElement(field, label);
            cacheableItems.push({ elId: field.elId, question: normQ });
          }
        }
      }

      if (cacheableItems.length > 0) {
        await safeSendMessage({
          type: "REGISTER_UNANSWERED",
          runToken,
          frameToken: FRAME_TOKEN,
          items: cacheableItems
        });
      }

      const report = {
        runId,
        frameToken: FRAME_TOKEN,
        scanned: fields.length,
        filled,
        alreadyPopulated,
        skippedSafety,
        failed,
        attachedDocs,
        suggestions,
        unknowns,
        fieldNotes,
        tickedConsents
      };

      if (IS_TOP) {
        frameReports.set(FRAME_TOKEN, report);
        hud.render(frameReports);
      } else if (fields.length > 0) {
        safeSendMessage({
          type: "SEND_TOP_FRAME",
          payload: { type: "FRAME_REPORT", ...report }
        });
      }
    } finally {
      isRunning = false;
      if (queuedRun) {
        const next = queuedRun;
        queuedRun = null;
        runAutofillInThisFrame(next.runId, next.runToken);
      }
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === "SHOW_HUD") {
      if (IS_TOP) {
        openTopHud();
        hud.render(frameReports);
      }
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === "PREPARE_RUN" && IS_TOP) {
      openTopHud();
      activeRunId = msg.runId;
      frameReports.clear();
      hud.render(frameReports, "Scanning active form...");
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === "RUN_AUTOFILL_FRAME") {
      runAutofillInThisFrame(msg.runId, msg.runToken).then(() => sendResponse({ ok: true }));
      return true;
    }
    if (msg.type === "FRAME_REPORT" && IS_TOP) {
      if (!msg.runId || msg.runId === activeRunId) {
        frameReports.set(msg.frameToken, {
          scanned: msg.scanned,
          filled: msg.filled,
          alreadyPopulated: msg.alreadyPopulated || 0,
          skippedSafety: msg.skippedSafety || 0,
          failed: msg.failed || 0,
          attachedDocs: msg.attachedDocs || 0,
          suggestions: msg.suggestions || [],
          unknowns: msg.unknowns || [],
          fieldNotes: msg.fieldNotes || [],
          tickedConsents: msg.tickedConsents || []
        });
        hud.render(frameReports);
      }
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === "FRAME_LEARNED" && IS_TOP) {
      const rep = frameReports.get(msg.frameToken);
      if (rep) {
        const before = rep.unknowns.length;
        rep.unknowns = rep.unknowns.filter((q) => q.elId !== msg.elId);
        if (rep.unknowns.length < before) rep.filled += 1;
      }
      hud.render(frameReports, `Cached: "${msg.rawLabel}"`);
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === "FOCUS_FIELD" && msg.frameToken === FRAME_TOKEN) {
      const field = fieldRegistry.get(msg.elId);
      if (field && field.el?.isConnected) {
        try {
          field.el.scrollIntoView({ behavior: "smooth", block: "center" });
          field.el.focus({ preventScroll: true });
        } catch (_e) {}
        sendResponse({ ok: true });
      } else {
        sendResponse({ ok: false });
      }
      return;
    }
    if (msg.type === "APPLY_QA_IN_FRAME" && msg.frameToken === FRAME_TOKEN) {
      const field = fieldRegistry.get(msg.elId);
      if (field && field.el?.isConnected) {
        isProgrammaticChange = true;
        applyValue(field, msg.answer)
          .then((applied) => {
            if (applied) {
              if (field.el.dataset) field.el.dataset.iafUserEdited = "1";
              markField(field, "iaf-filled");
            }
            sendResponse({ ok: applied });
          })
          .finally(() => { isProgrammaticChange = false; });
        return true;
      }
      sendResponse({ ok: false });
      return;
    }
    if (msg.type === "CLEAR_HIGHLIGHTS") {
      clearHighlights();
      sendResponse({ ok: true });
    }
  });

  // Trusted passive learning: strictly requires e.isTrusted === true, activeRunToken, and prior unanswered registration.
  function onUserChange(e) {
    if (!e || e.isTrusted !== true) return;
    if (isProgrammaticChange || !isContextValid() || !activeRunToken) return;

    const el = (typeof e.composedPath === "function" ? e.composedPath()[0] : null) || e.target;
    if (!el || !el.tagName || el.closest?.("#iaf-hud-host")) return;

    const tag = el.tagName.toLowerCase();
    if (!["input", "select", "textarea"].includes(tag)) return;
    const type = (el.getAttribute("type") || (tag === "input" ? "text" : tag)).toLowerCase();

    const wasFlaggedMissing =
      el.classList.contains("iaf-missing") ||
      Boolean(el.closest?.('[role="radiogroup"], fieldset')?.classList.contains("iaf-missing"));

    if (el.dataset) el.dataset.iafUserEdited = "1";
    if (wasFlaggedMissing) {
      el.classList.remove("iaf-missing");
      el.classList.add("iaf-filled");
    }

    if (!wasFlaggedMissing || !unansweredEls.has(el)) return;
    unansweredEls.delete(el);

    if (tag === "textarea" || ["hidden", "password", "search", "file", "checkbox", "submit", "button", "reset", "image"].includes(type)) {
      return;
    }
    if (isHoneypot(el)) return;

    const qaMeta = elToQaMeta.get(el);
    const rawLabel = qaMeta?.label || (type === "radio" ? getGroupLabel(el) : getLabelText(el));
    const normLabel = normalizeText(rawLabel);
    const sectionCtx = normalizeText(outlinePath(el, scanStamp));
    const hintsCtx = normalizeText(ancestorHints(el));

    if (
      !qaMeta?.elId ||
      !normLabel ||
      isProtectedQaKey(normLabel) ||
      OTHER_PERSON_SECTION_RE.test(sectionCtx) ||
      OTHER_PERSON_SECTION_RE.test(hintsCtx)
    ) {
      return;
    }

    let val;
    if (tag === "select") {
      const opt = el.options[el.selectedIndex];
      val = el.value && opt ? cleanText(opt.textContent) : "";
    } else if (type === "radio") {
      if (!el.checked) return;
      val = cleanText(getLabelText(el) || el.value);
    } else {
      val = (el.value || "").trim();
    }

    if (!val || val.length > 120 || isSensitiveFieldText(val) || CONSENT_FIELD_RE.test(val)) return;

    safeSendMessage({
      type: "SAVE_QA",
      runToken: activeRunToken,
      frameToken: FRAME_TOKEN,
      elId: qaMeta.elId,
      question: normLabel,
      answer: val
    });

    if (IS_TOP) {
      const rep = frameReports.get(FRAME_TOKEN);
      if (rep) {
        const before = rep.unknowns.length;
        rep.unknowns = rep.unknowns.filter((q) => q.elId !== qaMeta.elId);
        if (rep.unknowns.length < before) rep.filled += 1;
      }
      hud.render(frameReports, `Cached: "${rawLabel}"`);
    } else {
      safeSendMessage({
        type: "SEND_TOP_FRAME",
        payload: { type: "FRAME_LEARNED", frameToken: FRAME_TOKEN, elId: qaMeta.elId, rawLabel }
      });
    }
  }

  document.addEventListener("change", onUserChange, true);
})();
