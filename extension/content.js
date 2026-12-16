(() => {
  if (window.__IAF_CONTENT_LOADED__) return;
  window.__IAF_CONTENT_LOADED__ = true;

  const { normalizeText, isSensitiveFieldText, isProtectedQaKey, OTHER_PERSON_SECTION_RE } = globalThis.IAFProfile;
  const { isExcludedControl, matchFileField, matchField, chooseBestOption } = globalThis.IAFMatcher;

  const IS_TOP = window === window.top;
  const FRAME_TOKEN = Math.random().toString(36).slice(2, 10);

  // Stable element identity: never re-indexed across rescans
  const elToId = new WeakMap();
  const fieldRegistry = new Map();
  let idCounter = 0;

  let activeRunId = 0;
  let isRunning = false;
  let queuedRun = null;
  let isProgrammaticChange = false;

  const SHADOW_HIGHLIGHT_CSS = `
    .iaf-filled { outline: 2px solid #16a34a !important; outline-offset: 1px !important; background-color: rgba(22, 163, 74, 0.06) !important; }
    .iaf-missing { outline: 2px dashed #dc2626 !important; outline-offset: 1px !important; background-color: rgba(220, 38, 38, 0.06) !important; }
    .iaf-suggested { outline: 2px dashed #d97706 !important; outline-offset: 1px !important; background-color: rgba(217, 119, 6, 0.06) !important; }
  `;

  function applyStyleSheet(shadowRoot, cssText) {
    try {
      if ("adoptedStyleSheets" in shadowRoot && typeof CSSStyleSheet === "function") {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(cssText);
        shadowRoot.adoptedStyleSheets = [...shadowRoot.adoptedStyleSheets, sheet];
        return;
      }
    } catch (_e) {}
    const style = document.createElement("style");
    style.textContent = cssText;
    shadowRoot.appendChild(style);
  }

  function cleanText(txt) {
    return (txt || "").replace(/\s+/g, " ").trim();
  }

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

  function querySelectorAllDeep(root, selector) {
    const out = [];
    const seen = new Set();
    function walk(node) {
      if (!node || !node.querySelectorAll) return;
      if (node instanceof ShadowRoot && node.host?.id !== "iaf-hud-host" && !node.__iafStyled) {
        node.__iafStyled = true;
        applyStyleSheet(node, SHADOW_HIGHLIGHT_CSS);
      }
      node.querySelectorAll(selector).forEach((el) => {
        if (!seen.has(el)) {
          seen.add(el);
          out.push(el);
        }
      });
      node.querySelectorAll("*").forEach((el) => {
        if (el.shadowRoot && el.id !== "iaf-hud-host") walk(el.shadowRoot);
      });
    }
    walk(root);
    return out;
  }

  const HONEYPOT_RE = /(^|[-_\s])(hp|honeypot|rct-hp|bot[-_]?trap)($|[-_\s])/i;

  function isElementDisplayed(el) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return false;
    const docLeft = rect.left + window.scrollX;
    const docTop = rect.top + window.scrollY;
    if (docLeft < -500 || docTop < -500) return false;
    return true;
  }

  function isHoneypot(el, ignoreVisualHiding = false) {
    if (!el) return true;
    if (!ignoreVisualHiding && el.closest('[aria-hidden="true"]')) return true;
    let cur = el;
    for (let depth = 0; cur && depth < 4; depth += 1, cur = cur.parentElement) {
      const sig = `${cur.id || ""} ${typeof cur.className === "string" ? cur.className : ""} ${cur.getAttribute?.("name") || ""}`;
      if (HONEYPOT_RE.test(sig)) return true;
      if (!ignoreVisualHiding && cur !== el) {
        const s = window.getComputedStyle(cur);
        const r = cur.getBoundingClientRect();
        if (s.overflow === "hidden" && (r.width <= 4 || r.height <= 4)) return true;
      }
    }
    return false;
  }

  function isVisible(el, type = "") {
    if (!el) return false;
    if (type === "file") {
      if (isHoneypot(el, true)) return false;
      if (isElementDisplayed(el)) return true;
      const container = el.closest("label, .field, .form-group, .form-field, .upload, .dropzone, div");
      return container ? isElementDisplayed(container) : false;
    }
    return isElementDisplayed(el) && !isHoneypot(el, false);
  }

  function getLabelText(el) {
    const rootNode = el.getRootNode();
    if (el.id && rootNode.querySelector) {
      const lbl = rootNode.querySelector(`label[for="${CSS.escape(el.id)}"]`) || document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (lbl) return cleanText(lbl.innerText);
    }
    const parentLabel = el.closest("label");
    if (parentLabel) {
      const clone = parentLabel.cloneNode(true);
      clone.querySelectorAll("input,select,textarea").forEach((n) => n.remove());
      const txt = cleanText(clone.innerText);
      if (txt) return txt;
    }
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const parts = labelledBy
        .split(/\s+/)
        .map((id) => cleanText((rootNode.getElementById ? rootNode.getElementById(id) : document.getElementById(id))?.innerText))
        .filter(Boolean);
      if (parts.length) return parts.join(" ");
    }
    // Only borrow a container-level label when the container wraps exactly ONE control
    const container = el.closest('.field, .form-group, .form-field, .input-group, .question, fieldset, tr, div[class*="field"], div[class*="question"]');
    if (container) {
      const controls = container.querySelectorAll("input:not([type='hidden']), select, textarea");
      if (controls.length === 1) {
        const lbl = container.querySelector("label, legend, .label, .question-title, th, h3, h4");
        if (lbl && !lbl.contains(el)) return cleanText(lbl.innerText);
        if (lbl && lbl.contains(el)) {
          const clone = lbl.cloneNode(true);
          clone.querySelectorAll("input,select,textarea").forEach((n) => n.remove());
          const txt = cleanText(clone.innerText);
          if (txt) return txt;
        }
      }
    }
    return cleanText(el.getAttribute("aria-label") || "");
  }

  function getGroupLabel(el) {
    const container = el.closest('fieldset, [role="radiogroup"], .radio-group, .form-group, .field, .question');
    if (container) {
      const legend = container.querySelector("legend, .question-title, .group-label, label:first-child");
      if (legend && !legend.querySelector("input")) {
        const txt = cleanText(legend.innerText);
        if (txt) return txt;
      }
    }
    return getLabelText(el);
  }

  function isHeadingElement(node) {
    if (!node || node.nodeType !== 1) return false;
    if (/^(H[1-6]|LEGEND)$/.test(node.tagName)) return true;
    if (node.getAttribute("role") === "heading") return true;
    const cls = typeof node.className === "string" ? node.className : "";
    return /\b(section[-_]?title|section[-_]?header|form[-_]?section[-_]?title|group[-_]?title)\b/i.test(cls);
  }

  function getSectionHeading(el) {
    const parts = [];
    const seen = new Set();

    let anc = el.parentElement;
    while (anc && anc !== document.body) {
      if (anc.tagName === "FIELDSET") {
        const leg = anc.querySelector(":scope > legend");
        if (leg && !leg.contains(el)) {
          const t = cleanText(leg.innerText);
          if (t && !seen.has(t)) { seen.add(t); parts.push(t); }
        }
      }
      anc = anc.parentElement;
    }

    let cur = el;
    let steps = 0;
    while (cur && steps < 250) {
      if (cur.previousElementSibling) {
        cur = cur.previousElementSibling;
        while (cur.lastElementChild && steps < 250) {
          cur = cur.lastElementChild;
          steps += 1;
        }
      } else {
        cur = cur.parentElement;
      }
      steps += 1;
      if (!cur || cur === document.body || cur === document.documentElement) break;
      if (isHeadingElement(cur) && !cur.contains(el) && isElementDisplayed(cur)) {
        const txt = cleanText(cur.innerText);
        if (txt && !seen.has(txt)) {
          seen.add(txt);
          parts.push(txt);
          break;
        }
      }
    }
    return parts.join(" ");
  }

  function getRepeatableBlockIndex(el) {
    const sectionHint = normalizeText(getSectionHeading(el));
    const isEdu = /\b(education|academic|degree|university|school)\b/.test(sectionHint);
    const isExp = /\b(experience|employment|work history|career)\b/.test(sectionHint);
    if (!isEdu && !isExp) return 0;

    let cur = el.parentElement;
    for (let depth = 0; cur && depth < 6 && cur !== document.body; depth += 1, cur = cur.parentElement) {
      const parent = cur.parentElement;
      if (!parent) break;
      if (cur.querySelectorAll("input, select, textarea").length < 2) continue;

      const siblings = Array.from(parent.children).filter((sib) => {
        if (sib.tagName !== cur.tagName) return false;
        if (sib.querySelectorAll("input, select, textarea").length < 2) return false;
        const txt = normalizeText(sib.innerText).slice(0, 300);
        return isEdu
          ? /\b(university|institution|degree|major|gpa|cgpa|graduation)\b/.test(txt)
          : /\b(company|employer|title|role|start date|end date)\b/.test(txt);
      });

      if (siblings.length >= 2) {
        const idx = siblings.indexOf(cur);
        if (idx >= 0) return idx;
      }
    }
    return 0;
  }

  function getHelperText(el) {
    const parts = [];
    const describedBy = el.getAttribute("aria-describedby");
    if (describedBy) {
      describedBy.split(/\s+/).forEach((id) => {
        const ref = document.getElementById(id);
        if (ref) parts.push(cleanText(ref.innerText));
      });
    }
    return cleanText(parts.join(" "));
  }

  function scanControls() {
    pruneDisconnectedRegistry();
    const results = [];
    const radioHandled = new Set();
    let anonRadioCounter = 0;

    querySelectorAllDeep(document, "input, textarea, select").forEach((el) => {
      if (el.closest?.("#iaf-hud-host")) return;
      const tag = el.tagName.toLowerCase();
      const type = (el.getAttribute("type") || (tag === "input" ? "text" : tag)).toLowerCase();
      if (!isVisible(el, type) || el.disabled || el.readOnly) return;

      if (type === "radio") {
        const gKey = el.name ? `name:${el.name}` : `anon:${++anonRadioCounter}`;
        if (radioHandled.has(gKey)) return;
        radioHandled.add(gKey);
        const radios = el.name
          ? querySelectorAllDeep(document, `input[type="radio"][name="${CSS.escape(el.name)}"]`).filter((r) => isVisible(r, "radio"))
          : [el];
        const elId = getStableId(el);
        const item = {
          elId,
          kind: "radio_group",
          el,
          tag: "input",
          type: "radio",
          role: el.getAttribute("role") || "",
          autocomplete: el.getAttribute("autocomplete") || "",
          name: el.name || "",
          id: el.id || "",
          placeholder: "",
          label: getGroupLabel(el),
          helper: getHelperText(el),
          sectionHeading: getSectionHeading(el),
          blockIndex: getRepeatableBlockIndex(el),
          inSearchContainer: Boolean(el.closest('[role="search"]')),
          required: radios.some((r) => r.required || r.getAttribute("aria-required") === "true"),
          options: radios.map((r) => ({ el: r, value: r.value, label: getLabelText(r) || r.value }))
        };
        if (isExcludedControl(item)) return;
        fieldRegistry.set(elId, item);
        results.push(item);
        return;
      }

      const isInputCombobox = tag === "input" && el.getAttribute("role") === "combobox";
      const elId = getStableId(el);
      const label = getLabelText(el);
      const item = {
        elId,
        kind: isInputCombobox
          ? "aria_combobox"
          : tag === "select"
            ? "select"
            : tag === "textarea"
              ? "textarea"
              : type === "file"
                ? "file"
                : type === "checkbox"
                  ? "checkbox"
                  : "text",
        el,
        tag,
        type,
        role: el.getAttribute("role") || "",
        autocomplete: el.getAttribute("autocomplete") || "",
        accept: el.getAttribute("accept") || "",
        name: el.name || "",
        id: el.id || "",
        placeholder: el.getAttribute("placeholder") || "",
        label,
        helper: getHelperText(el),
        sectionHeading: getSectionHeading(el),
        blockIndex: getRepeatableBlockIndex(el),
        inSearchContainer: Boolean(el.closest('[role="search"]')),
        required: Boolean(el.required || el.getAttribute("aria-required") === "true" || /\*/.test(label)),
        options: tag === "select" ? Array.from(el.options).map((o) => ({ value: o.value, label: cleanText(o.textContent) })) : []
      };
      if (isExcludedControl(item)) return;
      fieldRegistry.set(elId, item);
      results.push(item);
    });

    querySelectorAllDeep(document, '[role="combobox"]').forEach((el) => {
      if (el.closest?.("#iaf-hud-host")) return;
      const tag = el.tagName.toLowerCase();
      if (["input", "select", "textarea"].includes(tag)) return;
      if (!isVisible(el) || el.getAttribute("aria-disabled") === "true") return;
      const elId = getStableId(el);
      const label = getLabelText(el);
      const item = {
        elId,
        kind: "aria_combobox",
        el,
        tag,
        type: "combobox",
        role: "combobox",
        autocomplete: "",
        name: el.getAttribute("name") || "",
        id: el.id || "",
        placeholder: el.getAttribute("data-placeholder") || "",
        label,
        helper: getHelperText(el),
        sectionHeading: getSectionHeading(el),
        blockIndex: getRepeatableBlockIndex(el),
        inSearchContainer: Boolean(el.closest('[role="search"]')),
        required: el.getAttribute("aria-required") === "true" || /\*/.test(label),
        options: []
      };
      if (isExcludedControl(item)) return;
      fieldRegistry.set(elId, item);
      results.push(item);
    });

    querySelectorAllDeep(document, '[role="radiogroup"]').forEach((group) => {
      if (group.closest?.("#iaf-hud-host") || !isVisible(group) || group.querySelector('input[type="radio"]')) return;
      const radios = Array.from(group.querySelectorAll('[role="radio"]')).filter((r) => isVisible(r));
      if (!radios.length) return;
      const elId = getStableId(group);
      const item = {
        elId,
        kind: "aria_radiogroup",
        el: group,
        tag: "div",
        type: "aria-radio",
        role: "radiogroup",
        autocomplete: "",
        name: "",
        id: group.id || "",
        placeholder: "",
        label: getLabelText(group),
        helper: getHelperText(group),
        sectionHeading: getSectionHeading(group),
        blockIndex: getRepeatableBlockIndex(group),
        inSearchContainer: Boolean(group.closest('[role="search"]')),
        required: group.getAttribute("aria-required") === "true",
        options: radios.map((r) => ({
          el: r,
          value: cleanText(r.getAttribute("data-value") || r.innerText),
          label: cleanText(r.getAttribute("aria-label") || r.innerText)
        }))
      };
      if (isExcludedControl(item)) return;
      fieldRegistry.set(elId, item);
      results.push(item);
    });

    return results;
  }

  function setNativeValue(el, value) {
    try { el.focus({ preventScroll: true }); } catch (_e) {}
    el.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));

    const proto = el.tagName.toLowerCase() === "textarea"
      ? HTMLTextAreaElement.prototype
      : el.tagName.toLowerCase() === "select"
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
    el.dispatchEvent(new FocusEvent("blur", { bubbles: true, composed: true }));
    el.dispatchEvent(new FocusEvent("focusout", { bubbles: true, composed: true }));
  }

  function findScopedComboboxOptions(comboboxEl, preExistingSet) {
    const ids = `${comboboxEl.getAttribute("aria-controls") || ""} ${comboboxEl.getAttribute("aria-owns") || ""}`.trim();
    if (ids) {
      const scoped = [];
      for (const id of ids.split(/\s+/)) {
        const listbox = document.getElementById(id);
        if (listbox) {
          scoped.push(...Array.from(listbox.querySelectorAll('[role="option"], li')).filter((o) => isVisible(o)));
        }
      }
      if (scoped.length) return scoped;
    }
    return querySelectorAllDeep(document, '[role="option"], [role="listbox"] li')
      .filter((el) => isVisible(el) && !preExistingSet.has(el));
  }

  function waitForComboboxOptions(comboboxEl, preExistingSet, timeoutMs = 800) {
    return new Promise((resolve) => {
      const initial = findScopedComboboxOptions(comboboxEl, preExistingSet);
      if (initial.length) { resolve(initial); return; }
      const obs = new MutationObserver(() => {
        const found = findScopedComboboxOptions(comboboxEl, preExistingSet);
        if (found.length) {
          obs.disconnect();
          resolve(found);
        }
      });
      obs.observe(document.body || document.documentElement, { childList: true, subtree: true, attributes: true });
      setTimeout(() => {
        obs.disconnect();
        resolve(findScopedComboboxOptions(comboboxEl, preExistingSet));
      }, timeoutMs);
    });
  }

  async function applyValue(field, value) {
    const strVal = String(value);

    if (field.kind === "text" || field.kind === "textarea") {
      setNativeValue(field.el, strVal);
      if (field.type === "date" || field.type === "month") return field.el.value === strVal;
      if (field.type === "number") return field.el.value !== "" && Number(field.el.value) === Number(strVal);
      if (field.type === "tel") {
        const actualDigits = field.el.value.replace(/\D/g, "");
        const expectedDigits = strVal.replace(/\D/g, "");
        return actualDigits.length >= 7 && (expectedDigits.endsWith(actualDigits) || actualDigits.endsWith(expectedDigits));
      }
      return normalizeText(field.el.value) === normalizeText(strVal) || field.el.value.trim() === strVal.trim();
    }

    if (field.kind === "select") {
      const match = chooseBestOption(field.options, strVal);
      if (!match) return false;
      setNativeValue(field.el, match.value);
      return field.el.value === match.value;
    }

    if (field.kind === "checkbox") {
      const want = ["yes", "true", "1", "checked", "y"].includes(normalizeText(strVal));
      if (field.el.checked !== want) field.el.click();
      return field.el.checked === want;
    }

    if (field.kind === "radio_group") {
      const match = chooseBestOption(field.options, strVal);
      if (!match || !match.el) return false;
      match.el.click();
      return Boolean(match.el.checked);
    }

    if (field.kind === "aria_radiogroup") {
      const match = chooseBestOption(field.options, strVal);
      if (!match || !match.el) return false;
      match.el.click();
      return (
        match.el.getAttribute("aria-checked") === "true" ||
        match.el.getAttribute("data-checked") === "true" ||
        match.el.getAttribute("aria-selected") === "true"
      );
    }

    if (field.kind === "aria_combobox") {
      const isInput = field.el.tagName.toLowerCase() === "input";
      const prevVal = isInput ? field.el.value : null;
      const preExisting = new Set(querySelectorAllDeep(document, '[role="option"], [role="listbox"] li').filter((o) => isVisible(o)));

      field.el.click();
      if (isInput) setNativeValue(field.el, strVal);

      const optionEls = await waitForComboboxOptions(field.el, preExisting, 800);
      const opts = optionEls.map((el) => ({ el, value: el.innerText, label: cleanText(el.innerText) }));
      const match = chooseBestOption(opts, strVal);
      if (match) {
        match.el.click();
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
      if (field.type === "tel" && /^\+\d{1,4}[\s-]*$/.test(val)) return false;
      return true;
    }
    if (field.kind === "textarea") return Boolean((field.el.value || "").trim());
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
      const txt = normalizeText(field.el.innerText);
      const ph = normalizeText(field.placeholder || field.label);
      return Boolean(txt) && txt !== ph && !["select", "choose", "please select"].includes(txt);
    }
    if (field.kind === "file") return Boolean(field.el.files && field.el.files.length > 0);
    return false;
  }

  function base64ToFile(base64, filename) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new File([bytes], filename, { type: "application/pdf" });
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

  async function attachFile(field, docKey, runToken) {
    const res = await safeSendMessage({ type: "FETCH_DOC", docKey, runToken });
    if (!res || !res.ok) return { ok: false, error: res?.error || "Document unavailable" };
    const dt = new DataTransfer();
    dt.items.add(base64ToFile(res.base64, res.filename));
    field.el.files = dt.files;
    field.el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    return { ok: true, filename: res.filename };
  }

  function clearHighlights() {
    querySelectorAllDeep(document, ".iaf-filled, .iaf-missing, .iaf-suggested").forEach((el) => {
      el.classList.remove("iaf-filled", "iaf-missing", "iaf-suggested");
    });
  }

  function markField(field, cls) {
    field.el.classList.remove("iaf-filled", "iaf-missing", "iaf-suggested");
    field.el.classList.add(cls);
  }

  // Closed Shadow DOM HUD (top frame only)
  let hudHost = null;
  let hudShadow = null;
  let hudMinimized = false;
  const frameReports = new Map();

  const HUD_CSS = `
    .hud {
      position: fixed;
      right: 18px;
      bottom: 18px;
      z-index: 2147483647;
      width: 330px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 12.5px;
      color: #0f172a;
      background: #ffffff;
      border: 1px solid #cbd5e1;
      border-radius: 10px;
      box-shadow: 0 10px 30px rgba(15, 23, 42, 0.18);
      overflow: hidden;
    }
    .hud.minimized { width: auto; }
    .hud.minimized .hud-body, .hud.minimized .policy { display: none; }
    .hud-header {
      background: #0e4194;
      color: #ffffff;
      padding: 8px 11px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      font-weight: 700;
    }
    .hud-controls { display: flex; align-items: center; gap: 6px; }
    .hud-icon-btn {
      background: rgba(255, 255, 255, 0.16);
      border: none;
      border-radius: 4px;
      color: #ffffff;
      font-size: 13px;
      width: 22px;
      height: 22px;
      cursor: pointer;
      line-height: 1;
    }
    .hud-body { padding: 10px 11px; max-height: 360px; overflow-y: auto; }
    .hud-actions { display: flex; gap: 6px; margin-bottom: 8px; }
    .btn { border: none; border-radius: 6px; padding: 6px 10px; font-weight: 600; font-size: 12px; cursor: pointer; }
    .btn-fill { background: #16a34a; color: #fff; flex: 1; }
    .btn-clr { background: #e2e8f0; color: #334155; }
    .stats { font-size: 11.5px; color: #475569; margin-bottom: 6px; }
    .step-banner {
      display: none;
      background: #fef3c7;
      color: #92400e;
      border: 1px solid #fcd34d;
      border-radius: 6px;
      padding: 5px 8px;
      font-size: 11px;
      font-weight: 600;
      margin-bottom: 7px;
    }
    .step-banner.visible { display: block; }
    .qa-item { border-top: 1px solid #e2e8f0; padding-top: 7px; margin-top: 7px; }
    .qa-label { font-weight: 600; font-size: 11.5px; color: #b91c1c; margin-bottom: 4px; }
    .qa-label.suggest { color: #b45309; }
    .qa-preview {
      font-size: 11px;
      color: #334155;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 5px;
      padding: 5px 6px;
      margin-bottom: 5px;
      max-height: 70px;
      overflow-y: auto;
      white-space: pre-wrap;
    }
    .qa-input {
      width: 100%;
      box-sizing: border-box;
      border: 1px solid #cbd5e1;
      border-radius: 5px;
      padding: 5px 6px;
      font-size: 11.5px;
      margin-bottom: 4px;
      font-family: inherit;
    }
    .btn-save { background: #0e4194; color: #fff; font-size: 11px; padding: 4px 8px; margin-right: 4px; }
    .btn-insert { background: #d97706; color: #fff; font-size: 11px; padding: 4px 8px; }
    .policy {
      background: #ecfdf5;
      color: #065f46;
      font-size: 10.5px;
      font-weight: 600;
      padding: 5px 11px;
      border-top: 1px solid #a7f3d0;
    }
  `;

  function ensureHud() {
    if (!IS_TOP) return;
    if (hudHost && document.contains(hudHost)) return;
    document.getElementById("iaf-hud-host")?.remove();

    hudHost = document.createElement("div");
    hudHost.id = "iaf-hud-host";
    hudShadow = hudHost.attachShadow({ mode: "closed" });
    applyStyleSheet(hudShadow, HUD_CSS);

    const wrapper = document.createElement("div");
    wrapper.innerHTML = `
      <div class="hud" id="iaf-hud-box">
        <div class="hud-header">
          <span>ApplyPilot</span>
          <div class="hud-controls">
            <button class="hud-icon-btn" id="iaf-min" title="Minimize / Expand">&#8722;</button>
            <button class="hud-icon-btn" id="iaf-off" title="Close HUD">&times;</button>
          </div>
        </div>
        <div class="hud-body">
          <div class="hud-actions">
            <button class="btn btn-fill" id="iaf-run">Fill Step</button>
            <button class="btn btn-clr" id="iaf-clear">Clear</button>
          </div>
          <div class="step-banner" id="iaf-step-banner">New form fields detected — click "Fill Step" to fill.</div>
          <div class="stats" id="iaf-stats">Ready. Click "Fill Step" to autofill.</div>
          <div id="iaf-items"></div>
        </div>
        <div class="policy">Manual Submit Policy: always review fields before submitting.</div>
      </div>
    `;
    hudShadow.appendChild(wrapper.firstElementChild);
    document.documentElement.appendChild(hudHost);

    hudShadow.getElementById("iaf-min").addEventListener("click", (e) => {
      if (!e.isTrusted) return;
      hudMinimized = !hudMinimized;
      hudShadow.getElementById("iaf-hud-box").classList.toggle("minimized", hudMinimized);
      hudShadow.getElementById("iaf-min").textContent = hudMinimized ? "+" : "\u2212";
    });

    hudShadow.getElementById("iaf-run").addEventListener("click", (e) => {
      if (!e.isTrusted) return;
      if (!isContextValid()) {
        renderHudState("Extension reloaded — refresh this tab (F5) once.");
        return;
      }
      hudShadow.getElementById("iaf-step-banner").classList.remove("visible");
      renderHudState("Scanning active form...");
      safeSendMessage({ type: "START_AUTOFILL", injectFirst: true });
    });

    hudShadow.getElementById("iaf-clear").addEventListener("click", (e) => {
      if (!e.isTrusted) return;
      safeSendMessage({ type: "CLEAR_HIGHLIGHTS" });
      clearHighlights();
    });

    hudShadow.getElementById("iaf-off").addEventListener("click", (e) => {
      if (!e.isTrusted) return;
      removeHud();
    });

    startStepObserver();
  }

  function removeHud() {
    stopStepObserver();
    if (hudHost) {
      hudHost.remove();
      hudHost = null;
      hudShadow = null;
    }
  }

  function renderHudState(note = "") {
    if (!IS_TOP || !hudShadow) return;
    let totalFilled = 0;
    let totalScanned = 0;
    const allSuggestions = [];
    const allUnknowns = [];

    frameReports.forEach((rep, fToken) => {
      totalFilled += rep.filled;
      totalScanned += rep.scanned;
      (rep.suggestions || []).forEach((s) => allSuggestions.push({ ...s, frameToken: fToken }));
      (rep.unknowns || []).forEach((u) => allUnknowns.push({ ...u, frameToken: fToken }));
    });

    const statsEl = hudShadow.getElementById("iaf-stats");
    if (note) {
      statsEl.textContent = note;
    } else if (totalScanned === 0 && frameReports.size > 0) {
      statsEl.textContent = "No fillable inputs found in authorized frames.";
    } else {
      statsEl.textContent = `Filled: ${totalFilled} | Suggestions: ${allSuggestions.length} | Missing: ${allUnknowns.length}`;
    }

    const container = hudShadow.getElementById("iaf-items");
    container.innerHTML = "";

    // 1. Cached textarea/long-answer suggestions (never auto-filled)
    allSuggestions.forEach((item) => {
      const box = document.createElement("div");
      box.className = "qa-item";
      const lbl = document.createElement("div");
      lbl.className = "qa-label suggest";
      lbl.textContent = `[Suggestion] ${item.label}`;
      const prev = document.createElement("div");
      prev.className = "qa-preview";
      prev.textContent = item.suggestedValue;
      const btn = document.createElement("button");
      btn.className = "btn btn-insert";
      btn.textContent = "Insert Cached Answer";
      btn.addEventListener("click", (e) => {
        if (!e.isTrusted) return;
        safeSendMessage({
          type: "APPLY_QA_IN_FRAME",
          payload: { type: "APPLY_QA_IN_FRAME", frameToken: item.frameToken, elId: item.elId, answer: item.suggestedValue }
        });
        const rep = frameReports.get(item.frameToken);
        if (rep) {
          rep.filled += 1;
          rep.suggestions = (rep.suggestions || []).filter((s) => s.elId !== item.elId);
        }
        renderHudState();
      });
      box.append(lbl, prev, btn);
      container.appendChild(box);
    });

    // 2. Missing required/open fields
    allUnknowns.forEach((item) => {
      const box = document.createElement("div");
      box.className = "qa-item";
      const lbl = document.createElement("div");
      lbl.className = "qa-label";
      lbl.textContent = `${item.required ? "[Required] " : ""}${item.label}`;
      const input = document.createElement(item.tag === "textarea" ? "textarea" : "input");
      input.className = "qa-input";
      input.placeholder = item.tag === "textarea" ? "Type answer (saved as suggestion only)..." : "Type answer...";

      const fillOnlyBtn = document.createElement("button");
      fillOnlyBtn.className = "btn btn-clr";
      fillOnlyBtn.textContent = "Fill Only";
      fillOnlyBtn.style.fontSize = "11px";
      fillOnlyBtn.style.padding = "4px 8px";
      fillOnlyBtn.addEventListener("click", (e) => {
        if (!e.isTrusted) return;
        const val = input.value.trim();
        if (!val) return;
        safeSendMessage({
          type: "APPLY_QA_IN_FRAME",
          payload: { type: "APPLY_QA_IN_FRAME", frameToken: item.frameToken, elId: item.elId, answer: val }
        });
        const rep = frameReports.get(item.frameToken);
        if (rep) {
          rep.filled += 1;
          rep.unknowns = rep.unknowns.filter((q) => q.elId !== item.elId);
        }
        renderHudState();
      });

      box.append(lbl, input);

      if (item.canCache !== false) {
        const fillSaveBtn = document.createElement("button");
        fillSaveBtn.className = "btn btn-save";
        fillSaveBtn.textContent = item.tag === "textarea" ? "Fill & Save Suggestion" : "Fill & Cache";
        fillSaveBtn.addEventListener("click", (e) => {
          if (!e.isTrusted) return;
          const val = input.value.trim();
          if (!val) return;
          safeSendMessage({
            type: "APPLY_QA_IN_FRAME",
            payload: { type: "APPLY_QA_IN_FRAME", frameToken: item.frameToken, elId: item.elId, answer: val }
          });
          if (!isProtectedQaKey(item.label) && !isSensitiveFieldText(val)) {
            safeSendMessage({ type: "SAVE_QA", question: normalizeText(item.label), answer: val });
          }
          const rep = frameReports.get(item.frameToken);
          if (rep) {
            rep.filled += 1;
            rep.unknowns = rep.unknowns.filter((q) => q.elId !== item.elId);
          }
          renderHudState();
        });
        box.append(fillSaveBtn);
      }

      box.append(fillOnlyBtn);
      container.appendChild(box);
    });
  }

  // Lightweight MutationObserver: ONLY notifies HUD when new controls mount; NEVER auto-fills
  let stepObserver = null;
  let stepNotifyTimer = null;

  function nodeHasFormControl(node) {
    if (!node || node.nodeType !== 1) return false;
    if (node.id === "iaf-hud-host") return false;
    if (node.matches?.("input, select, textarea, iframe, [role='combobox'], [role='radiogroup']")) return true;
    return Boolean(node.querySelector?.("input, select, textarea, iframe, [role='combobox'], [role='radiogroup']"));
  }

  function startStepObserver() {
    if (!IS_TOP || stepObserver) return;
    stepObserver = new MutationObserver((mutations) => {
      if (!hudShadow) return;
      const addedControl = mutations.some((m) =>
        Array.from(m.addedNodes).some((n) => nodeHasFormControl(n))
      );
      if (!addedControl) return;
      clearTimeout(stepNotifyTimer);
      stepNotifyTimer = setTimeout(() => {
        hudShadow?.getElementById("iaf-step-banner")?.classList.add("visible");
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

  async function runAutofillInThisFrame(runId, runToken) {
    if (!isContextValid()) return;
    if (isRunning) {
      queuedRun = { runId, runToken };
      return;
    }
    isRunning = true;
    try {
      if (IS_TOP) ensureHud();

      const authRes = await safeSendMessage({ type: "GET_RUN_PROFILE", runToken });
      if (!authRes || !authRes.ok) {
        if (IS_TOP) renderHudState(authRes?.error || "Load a profile.json in the popup first.");
        return;
      }

      const { profile, resumeChoice, skipFilled } = authRes;
      const fields = scanControls();
      let filled = 0;
      const suggestions = [];
      const unknowns = [];

      for (const field of fields) {
        const label = field.label || field.placeholder || field.name || field.id || "Field";

        if (field.el.dataset.iafUserEdited === "1" || (skipFilled && isFieldAlreadyPopulated(field))) {
          markField(field, "iaf-filled");
          filled += 1;
          continue;
        }

        if (field.kind === "file") {
          const docKey = matchFileField(field, resumeChoice);
          if (docKey) {
            const res = await attachFile(field, docKey, runToken);
            if (res.ok) {
              markField(field, "iaf-filled");
              filled += 1;
              continue;
            }
          }
          if (field.required) markField(field, "iaf-missing");
          continue;
        }

        const decision = matchField(field, profile);

        if (decision.action === "skip") continue;

        if (decision.action === "suggest" && decision.value) {
          markField(field, "iaf-suggested");
          suggestions.push({ elId: field.elId, label, suggestedValue: decision.value });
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
            continue;
          }
        }

        if (field.required || field.tag === "textarea") {
          markField(field, "iaf-missing");
          if (field.kind !== "checkbox" && !isSensitiveFieldText(label)) {
            unknowns.push({
              elId: field.elId,
              label,
              tag: field.tag,
              required: field.required,
              canCache: !isProtectedQaKey(label)
            });
          }
        }
      }

      const report = { runId, frameToken: FRAME_TOKEN, scanned: fields.length, filled, suggestions, unknowns };
      if (IS_TOP) {
        frameReports.set(FRAME_TOKEN, report);
        renderHudState();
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
        ensureHud();
        renderHudState();
      }
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === "PREPARE_RUN" && IS_TOP) {
      ensureHud();
      activeRunId = msg.runId;
      frameReports.clear();
      renderHudState("Scanning active form...");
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
          suggestions: msg.suggestions || [],
          unknowns: msg.unknowns || []
        });
        renderHudState();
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
      renderHudState(`Cached: "${msg.rawLabel}"`);
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === "APPLY_QA_IN_FRAME" && msg.frameToken === FRAME_TOKEN) {
      const field = fieldRegistry.get(msg.elId);
      if (field && field.el?.isConnected) {
        isProgrammaticChange = true;
        applyValue(field, msg.answer)
          .then((applied) => {
            if (applied) {
              field.el.dataset.iafUserEdited = "1";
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

  // Passive learning: Shadow DOM aware via composedPath()[0], limited strictly to short non-sensitive .iaf-missing fields
  document.addEventListener("change", (e) => {
    if (isProgrammaticChange || !isContextValid()) return;
    const el = (typeof e.composedPath === "function" ? e.composedPath()[0] : null) || e.target;
    if (!el || !el.tagName || el.closest?.("#iaf-hud-host")) return;

    const tag = el.tagName.toLowerCase();
    if (!["input", "select", "textarea"].includes(tag)) return;
    const type = (el.getAttribute("type") || (tag === "input" ? "text" : tag)).toLowerCase();

    const wasFlaggedMissing = el.classList.contains("iaf-missing") ||
      Boolean(el.closest?.('[role="radiogroup"]')?.classList.contains("iaf-missing"));

    el.dataset.iafUserEdited = "1";
    if (wasFlaggedMissing) {
      el.classList.remove("iaf-missing");
      el.classList.add("iaf-filled");
    }

    if (!wasFlaggedMissing) return;
    if (tag === "textarea" || ["hidden", "password", "search", "file", "checkbox", "submit", "button", "reset", "image"].includes(type)) return;
    if (isHoneypot(el)) return;

    const rawLabel = type === "radio" ? getGroupLabel(el) : getLabelText(el);
    const normLabel = normalizeText(rawLabel);
    const sectionCtx = normalizeText(getSectionHeading(el));
    if (!normLabel || isProtectedQaKey(normLabel) || OTHER_PERSON_SECTION_RE.test(sectionCtx)) return;

    let val = "";
    if (tag === "select") {
      const opt = el.options[el.selectedIndex];
      val = el.value && opt ? cleanText(opt.textContent) : "";
    } else if (type === "radio") {
      if (!el.checked) return;
      val = cleanText(getLabelText(el) || el.value);
    } else {
      val = (el.value || "").trim();
    }

    if (!val || val.length > 120 || isSensitiveFieldText(val)) return;

    const elId = getStableId(el);
    safeSendMessage({ type: "SAVE_QA", question: normLabel, answer: val });
    if (IS_TOP) {
      const rep = frameReports.get(FRAME_TOKEN);
      if (rep) {
        const before = rep.unknowns.length;
        rep.unknowns = rep.unknowns.filter((q) => q.elId !== elId);
        if (rep.unknowns.length < before) rep.filled += 1;
      }
      renderHudState(`Cached: "${rawLabel}"`);
    } else {
      safeSendMessage({
        type: "SEND_TOP_FRAME",
        payload: { type: "FRAME_LEARNED", frameToken: FRAME_TOKEN, elId, rawLabel }
      });
    }
  }, true);
})();
