(function (root) {
  "use strict";
  if (typeof module === "undefined" && root.IAFDom) return;

  const ProfileLib = typeof require === "function" ? require("./profile.js") : root.IAFProfile;
  const MatcherLib = typeof require === "function" ? require("./matcher.js") : root.IAFMatcher;
  const PermsLib = typeof require === "function" ? require("./permissions.js") : root.IAFPermissions;
  const AdaptersLib = typeof require === "function" ? require("./ats_adapters.js") : root.IAFAdapters;
  const { normalizeText } = ProfileLib;
  const { isExcludedControl } = MatcherLib;

  const SHADOW_HIGHLIGHT_CSS = `
    .iaf-filled { outline: 2px solid #16a34a !important; outline-offset: 1px !important; background-color: rgba(22, 163, 74, 0.06) !important; }
    .iaf-missing { outline: 2px dashed #dc2626 !important; outline-offset: 1px !important; background-color: rgba(220, 38, 38, 0.06) !important; }
    .iaf-suggested { outline: 2px dashed #d97706 !important; outline-offset: 1px !important; background-color: rgba(217, 119, 6, 0.06) !important; }
    .iaf-failed { outline: 2px dashed #9333ea !important; outline-offset: 1px !important; background-color: rgba(147, 51, 234, 0.06) !important; }
  `;

  const HONEYPOT_RE = /(^|[-_\s])(hp|honeypot|rct-hp|bot[-_]?trap)($|[-_\s])/i;
  const HEAD_SEL = "h1,h2,h3,h4,h5,h6,legend,[role=heading],.section-title,.section-header,.form-section-title,.group-title,.card-title";
  const headingCache = new WeakMap();

  function cleanText(txt) {
    return (txt || "").replace(/\s+/g, " ").trim();
  }

  function applyStyleSheet(shadowRoot, cssText) {
    try {
      if ("adoptedStyleSheets" in shadowRoot && typeof root.CSSStyleSheet === "function") {
        const sheet = new root.CSSStyleSheet();
        sheet.replaceSync(cssText);
        shadowRoot.adoptedStyleSheets = [...shadowRoot.adoptedStyleSheets, sheet];
        return;
      }
    } catch (_e) {}
    const doc = shadowRoot.ownerDocument || root.document;
    const style = doc.createElement("style");
    style.textContent = cssText;
    shadowRoot.appendChild(style);
  }

  function querySelectorAllDeep(rootNode, selector, onShadowRoot) {
    const out = [];
    const seen = new Set();
    const ShadowRootCtor = root.ShadowRoot;
    function walk(node) {
      if (!node || !node.querySelectorAll) return;
      if (ShadowRootCtor && node instanceof ShadowRootCtor && node.host?.id !== "iaf-hud-host") {
        if (!node.__iafStyled) {
          node.__iafStyled = true;
          applyStyleSheet(node, SHADOW_HIGHLIGHT_CSS);
        }
        if (typeof onShadowRoot === "function") onShadowRoot(node);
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
    walk(rootNode);
    return out;
  }

  function isElementDisplayed(el, win = root.window || root) {
    if (!el || !el.isConnected) return false;
    const style = win.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity) === 0) return false;
    if (win.__IAF_NO_LAYOUT__) return true;
    const rect = el.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return false;
    const docLeft = rect.left + win.scrollX;
    const docTop = rect.top + win.scrollY;
    if (docLeft < -500 || docTop < -500) return false;
    return true;
  }

  function isHoneypot(el, ignoreVisualHiding = false, win = root.window || root) {
    if (!el) return true;
    if (AdaptersLib && AdaptersLib.isCaptchaControl(el)) return true;
    if (!ignoreVisualHiding && el.closest('[aria-hidden="true"]')) return true;
    let cur = el;
    for (let depth = 0; cur && depth < 4; depth += 1, cur = cur.parentElement) {
      const sig = `${cur.id || ""} ${typeof cur.className === "string" ? cur.className : ""} ${cur.getAttribute?.("name") || ""}`;
      if (HONEYPOT_RE.test(sig)) return true;
      if (!ignoreVisualHiding && cur !== el && !win.__IAF_NO_LAYOUT__) {
        const s = win.getComputedStyle(cur);
        const r = cur.getBoundingClientRect();
        if (s.overflow === "hidden" && (r.width <= 4 || r.height <= 4)) return true;
      }
    }
    return false;
  }

  function isVisible(el, type = "", win = root.window || root) {
    if (!el) return false;
    if (type === "file") {
      if (isHoneypot(el, true, win)) return false;
      if (isElementDisplayed(el, win)) return true;
      const container = el.closest("label, .field, .form-group, .form-field, .upload, .dropzone, .ashby-application-form-input-file, .field-wrapper, div");
      return container ? isElementDisplayed(container, win) : false;
    }
    return isElementDisplayed(el, win) && !isHoneypot(el, false, win);
  }

  function byIdIn(rootNode, id, doc = root.document) {
    return (rootNode && rootNode.getElementById ? rootNode.getElementById(id) : null) || doc.getElementById(id);
  }

  function getLabelText(el, win = root.window || root, doc = root.document) {
    const rootNode = el.getRootNode();
    const cssEscape = (win.CSS && win.CSS.escape) || ((s) => String(s).replace(/([^\w-])/g, "\\$1"));

    if (el.id && rootNode.querySelector) {
      const lbl = rootNode.querySelector(`label[for="${cssEscape(el.id)}"]`) || doc.querySelector(`label[for="${cssEscape(el.id)}"]`);
      if (lbl) {
        const txt = cleanText(lbl.innerText || lbl.textContent);
        if (txt && txt.toLowerCase() !== "attach") return txt;
      }
    }

    const parentLabel = el.closest("label");
    if (parentLabel) {
      const clone = parentLabel.cloneNode(true);
      clone.querySelectorAll("input,select,textarea").forEach((n) => n.remove());
      const txt = cleanText(clone.innerText || clone.textContent);
      if (txt && txt.toLowerCase() !== "attach") return txt;
    }

    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const parts = labelledBy
        .split(/\s+/)
        .map((id) => {
          const ref = byIdIn(rootNode, id, doc);
          return cleanText(ref?.innerText || ref?.textContent);
        })
        .filter(Boolean);
      if (parts.length) return parts.join(" ");
    }

    if (AdaptersLib) {
      const atsLbl = AdaptersLib.extractAtsLabel(el, cleanText);
      if (atsLbl) return atsLbl;
    }

    const container = AdaptersLib
      ? AdaptersLib.findAtsFieldContainer(el)
      : el.closest('.field, .form-group, .form-field, .input-group, .question, fieldset, tr, div[class*="field"], div[class*="question"]');
    if (container) {
      const realControls = Array.from(container.querySelectorAll("input:not([type='hidden']), select, textarea")).filter(
        (c) => !(AdaptersLib && AdaptersLib.shouldIgnoreAtsArtifact(c))
      );
      if (realControls.length <= 1) {
        const lbl = container.querySelector("label, legend, .label, .question-title, th, h3, h4");
        if (lbl && !lbl.contains(el)) return cleanText(lbl.innerText || lbl.textContent);
        if (lbl && lbl.contains(el)) {
          const clone = lbl.cloneNode(true);
          clone.querySelectorAll("input,select,textarea").forEach((n) => n.remove());
          const txt = cleanText(clone.innerText || clone.textContent);
          if (txt) return txt;
        }
      }
    }

    return cleanText(el.getAttribute("aria-label") || "");
  }

  function getGroupLabel(el, win = root.window || root, doc = root.document) {
    const grp = el.closest('fieldset, [role="radiogroup"]');
    if (grp) {
      const rootNode = el.getRootNode();
      const aria = grp.getAttribute("aria-label");
      if (aria) return cleanText(aria);
      const lb = grp.getAttribute("aria-labelledby");
      if (lb) {
        const t = lb
          .split(/\s+/)
          .map((id) => cleanText(byIdIn(rootNode, id, doc)?.innerText || byIdIn(rootNode, id, doc)?.textContent))
          .filter(Boolean)
          .join(" ");
        if (t) return t;
      }
      const legend = grp.querySelector("legend");
      if (legend && !legend.querySelector("input")) {
        const txt = cleanText(legend.innerText || legend.textContent);
        if (txt) return txt;
      }
    }
    const container = el.closest('.radio-group, .form-group, .field, .question, .ashby-application-form-field-entry, [class*="_fieldEntry_"], [data-automation-id^="formField-"]');
    if (container) {
      const legend = container.querySelector(".question-title, .group-label, [data-automation-id*='formLabel'], label:first-child");
      if (legend && !legend.querySelector("input")) {
        const txt = cleanText(legend.innerText || legend.textContent);
        if (txt) return txt;
      }
    }
    return getLabelText(el, win, doc);
  }

  function headingLevel(h) {
    const m = /^H([1-6])$/.exec(h.tagName);
    if (m) return Number(m[1]);
    if (h.tagName === "LEGEND") return 5;
    const al = Number(h.getAttribute("aria-level"));
    return al >= 1 && al <= 6 ? al : 4;
  }

  function headingsOf(rootNode, scanStamp) {
    let c = headingCache.get(rootNode);
    if (!c || c.stamp !== scanStamp) {
      c = { stamp: scanStamp, list: Array.from(rootNode.querySelectorAll(HEAD_SEL)) };
      headingCache.set(rootNode, c);
    }
    return c.list;
  }

  function outlinePath(el, scanStamp = 0, win = root.window || root, doc = root.document) {
    const rootNode = el.getRootNode();
    if (!rootNode || !rootNode.querySelectorAll) return "";
    const list = headingsOf(rootNode, scanStamp);
    const path = [];
    const seen = new Set();
    let level = 7;

    const NodeCtor = win.Node || root.Node;
    const DOC_FOLLOWING = NodeCtor ? NodeCtor.DOCUMENT_POSITION_FOLLOWING : 4;

    for (let i = list.length - 1; i >= 0 && path.length < 4; i -= 1) {
      const h = list[i];
      if (h.contains(el) || !isElementDisplayed(h, win)) continue;
      if (!(h.compareDocumentPosition(el) & DOC_FOLLOWING)) continue;
      const lv = headingLevel(h);
      if (lv < level) {
        const txt = cleanText(h.innerText || h.textContent).slice(0, 120);
        if (txt && !seen.has(txt)) {
          seen.add(txt);
          path.unshift(txt);
        }
        level = lv;
        if (lv <= 1) break;
      }
    }

    let anc = el.parentElement;
    while (anc && anc !== doc.body) {
      if (anc.tagName === "FIELDSET") {
        const leg = anc.querySelector(":scope > legend");
        if (leg && !leg.contains(el)) {
          const t = cleanText(leg.innerText || leg.textContent).slice(0, 120);
          if (t && !seen.has(t)) {
            seen.add(t);
            path.push(t);
          }
        }
      }
      anc = anc.parentElement;
    }

    return path.join(" > ");
  }

  function ancestorHints(el) {
    const parts = [];
    let cur = el;
    for (let d = 0; cur && d < 12; d += 1, cur = cur.parentElement) {
      parts.push(
        cur.id,
        cur.getAttribute?.("name"),
        cur.getAttribute?.("data-automation-id"),
        cur.getAttribute?.("data-testid"),
        cur.getAttribute?.("data-test"),
        cur.getAttribute?.("aria-label")
      );
    }
    return parts.filter(Boolean).join(" ");
  }

  function getRepeatableBlockIndex(el, sectionPath = "", scanStamp = 0, win = root.window || root, doc = root.document) {
    const sectionHint = normalizeText(sectionPath || outlinePath(el, scanStamp, win, doc));
    const isEdu = /\b(education|academic|degree|university|school)\b/.test(sectionHint);
    const isExp = /\b(experience|employment|work history|career)\b/.test(sectionHint);
    if (!isEdu && !isExp) return 0;

    let cur = el.parentElement;
    for (let depth = 0; cur && cur.parentElement && depth < 10; depth += 1, cur = cur.parentElement) {
      const parent = cur.parentElement;
      const sibs = Array.from(parent.children).filter(
        (c) => c.tagName === cur.tagName && c.className === cur.className
      );
      if (sibs.length < 2) continue;
      if (!sibs.every((s) => s.querySelectorAll("input, select, textarea, [role='combobox'], button[aria-haspopup='listbox']").length >= 3)) continue;

      const txt = normalizeText(`${outlinePath(cur, scanStamp, win, doc)} ${(cur.innerText || cur.textContent || "").slice(0, 300)}`);
      const matchesKind = isEdu
        ? /\b(university|institution|degree|major|gpa|cgpa|graduation)\b/.test(txt)
        : /\b(company|employer|title|role|start date|end date|work)\b/.test(txt);
      if (!matchesKind) continue;

      const idx = sibs.indexOf(cur);
      if (idx >= 0) return idx;
    }
    return 0;
  }

  function getHelperText(el, doc = root.document) {
    const parts = [];
    const rootNode = el.getRootNode();
    const describedBy = el.getAttribute("aria-describedby");
    if (describedBy) {
      describedBy.split(/\s+/).forEach((id) => {
        const ref = byIdIn(rootNode, id, doc);
        if (ref) parts.push(cleanText(ref.innerText || ref.textContent));
      });
    }
    const container = el.closest(".field, .form-group, .form-field, .input-group, .question, div");
    if (container) {
      container.querySelectorAll(".hint, .help-text, .helper-text, .description, small").forEach((h) => {
        if (!h.contains(el)) parts.push(cleanText(h.innerText || h.textContent));
      });
    }
    return cleanText(parts.join(" "));
  }

  function collectEmbeddedAtsOrigins(doc = root.document, baseUrl = root.location?.href) {
    if (!PermsLib || !baseUrl) return [];
    let topOrigin = "";
    try {
      topOrigin = new URL(baseUrl).origin;
    } catch (_e) {
      return [];
    }
    const origins = new Set();
    querySelectorAllDeep(doc, "iframe").forEach((iframe) => {
      const src = iframe.getAttribute("src") || "";
      if (!src || src === "about:blank") return;
      try {
        const abs = new URL(src, baseUrl).href;
        const pat = PermsLib.getAtsOriginPatternForFrameUrl(abs, topOrigin);
        if (pat) origins.add(pat);
      } catch (_e) {}
    });
    return Array.from(origins);
  }

  function scanControls(opts = {}) {
    const doc = opts.doc || root.document;
    const win = opts.win || root.window || root;
    const scanStamp = opts.scanStamp || Date.now();
    const getStableId = opts.getStableId || (() => `el-${Math.random().toString(36).slice(2, 8)}`);
    const fieldRegistry = opts.fieldRegistry || null;
    const onShadowRoot = opts.onShadowRoot || null;
    const cssEscape = (win.CSS && win.CSS.escape) || ((s) => String(s).replace(/([^\w-])/g, "\\$1"));
    const platform = AdaptersLib ? AdaptersLib.detectPlatform(win.location?.href || "") : "generic";

    const results = [];
    const seenControlEls = new Set();
    const radioHandled = new Set();

    querySelectorAllDeep(doc, "input, textarea, select", onShadowRoot).forEach((el) => {
      if (el.closest?.("#iaf-hud-host")) return;
      if (AdaptersLib && AdaptersLib.shouldIgnoreAtsArtifact(el)) return;
      const tag = el.tagName.toLowerCase();
      const type = (el.getAttribute("type") || (tag === "input" ? "text" : tag)).toLowerCase();
      if (!isVisible(el, type, win) || el.disabled || el.readOnly) return;

      if (type === "radio") {
        if (radioHandled.has(el)) return;
        const rootNode = el.getRootNode();
        let radios;
        if (el.name) {
          radios = Array.from((el.form || rootNode).querySelectorAll(`input[type="radio"][name="${cssEscape(el.name)}"]`));
        } else {
          const grp = el.closest('fieldset, [role="radiogroup"]');
          radios = grp ? Array.from(grp.querySelectorAll('input[type="radio"]')).filter((r) => !r.name) : [el];
        }
        radios = radios.filter((r) => isVisible(r, "radio", win));
        radios.forEach((r) => radioHandled.add(r));
        if (!radios.length) return;

        const elId = getStableId(el);
        const sectionHeading = outlinePath(el, scanStamp, win, doc);
        const item = {
          elId,
          platform,
          kind: "radio_group",
          el,
          tag: "input",
          type: "radio",
          role: el.getAttribute("role") || "",
          autocomplete: el.getAttribute("autocomplete") || "",
          inputMode: "",
          maxLength: 0,
          name: el.name || "",
          id: el.id || "",
          placeholder: "",
          ariaLabel: "",
          label: getGroupLabel(el, win, doc),
          helper: getHelperText(el, doc),
          sectionHeading,
          ancestorHints: ancestorHints(el),
          atsHints: AdaptersLib ? AdaptersLib.extractAtsHints(el) : "",
          blockIndex: getRepeatableBlockIndex(el, sectionHeading, scanStamp, win, doc),
          inSearchContainer: Boolean(el.closest('[role="search"], search')),
          required: radios.some((r) => r.required || r.getAttribute("aria-required") === "true"),
          options: radios.map((r) => ({ el: r, value: r.value, label: getLabelText(r, win, doc) || r.value }))
        };
        if (isExcludedControl(item)) return;
        seenControlEls.add(el);
        if (fieldRegistry) fieldRegistry.set(elId, item);
        results.push(item);
        return;
      }

      const isInputCombobox = tag === "input" && el.getAttribute("role") === "combobox";
      const elId = getStableId(el);
      const label = getLabelText(el, win, doc);
      const sectionHeading = outlinePath(el, scanStamp, win, doc);
      const item = {
        elId,
        platform,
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
        inputMode: el.getAttribute("inputmode") || "",
        maxLength: el.maxLength > 0 ? el.maxLength : 0,
        accept: el.getAttribute("accept") || "",
        name: el.name || "",
        id: el.id || "",
        placeholder: el.getAttribute("placeholder") || "",
        ariaLabel: el.getAttribute("aria-label") || "",
        label,
        helper: getHelperText(el, doc),
        sectionHeading,
        ancestorHints: ancestorHints(el),
        atsHints: AdaptersLib ? AdaptersLib.extractAtsHints(el) : "",
        hasDialCodeSibling: type === "tel" && AdaptersLib ? AdaptersLib.hasDialCodeSibling(el) : false,
        blockIndex: getRepeatableBlockIndex(el, sectionHeading, scanStamp, win, doc),
        inSearchContainer: Boolean(el.closest('[role="search"], search')),
        required: Boolean(el.required || el.getAttribute("aria-required") === "true" || /\*/.test(label)),
        options: tag === "select" ? Array.from(el.options).map((o) => ({ value: o.value, label: cleanText(o.textContent) })) : []
      };
      if (isExcludedControl(item)) return;
      seenControlEls.add(el);
      if (fieldRegistry) fieldRegistry.set(elId, item);
      results.push(item);
    });

    // Scan ARIA comboboxes and listbox buttons (Workday, Ashby, React-Select, HeadlessUI)
    querySelectorAllDeep(doc, '[role="combobox"], button[aria-haspopup="listbox"], [data-automation-id="select-button"]', onShadowRoot).forEach((el) => {
      if (seenControlEls.has(el) || el.closest?.("#iaf-hud-host")) return;
      if (AdaptersLib && AdaptersLib.shouldIgnoreAtsArtifact(el)) return;
      const tag = el.tagName.toLowerCase();
      if (["input", "select", "textarea"].includes(tag)) return;
      if (!isVisible(el, "", win) || el.getAttribute("aria-disabled") === "true") return;
      const elId = getStableId(el);
      const label = getLabelText(el, win, doc);
      const sectionHeading = outlinePath(el, scanStamp, win, doc);
      const item = {
        elId,
        platform,
        kind: "aria_combobox",
        el,
        tag,
        type: "combobox",
        role: el.getAttribute("role") || "combobox",
        autocomplete: "",
        inputMode: "",
        maxLength: 0,
        name: el.getAttribute("name") || "",
        id: el.id || "",
        placeholder: el.getAttribute("data-placeholder") || "",
        ariaLabel: el.getAttribute("aria-label") || "",
        label,
        helper: getHelperText(el, doc),
        sectionHeading,
        ancestorHints: ancestorHints(el),
        atsHints: AdaptersLib ? AdaptersLib.extractAtsHints(el) : "",
        blockIndex: getRepeatableBlockIndex(el, sectionHeading, scanStamp, win, doc),
        inSearchContainer: Boolean(el.closest('[role="search"], search')),
        required: el.getAttribute("aria-required") === "true" || /\*/.test(label),
        options: []
      };
      if (isExcludedControl(item)) return;
      seenControlEls.add(el);
      if (fieldRegistry) fieldRegistry.set(elId, item);
      results.push(item);
    });

    // Scan ARIA radiogroups
    querySelectorAllDeep(doc, '[role="radiogroup"]', onShadowRoot).forEach((group) => {
      if (group.closest?.("#iaf-hud-host") || !isVisible(group, "", win) || group.querySelector('input[type="radio"]')) return;
      const radios = Array.from(group.querySelectorAll('[role="radio"]')).filter((r) => isVisible(r, "", win));
      if (!radios.length) return;
      const elId = getStableId(group);
      const sectionHeading = outlinePath(group, scanStamp, win, doc);
      const item = {
        elId,
        platform,
        kind: "aria_radiogroup",
        el: group,
        tag: "div",
        type: "aria-radio",
        role: "radiogroup",
        autocomplete: "",
        inputMode: "",
        maxLength: 0,
        name: "",
        id: group.id || "",
        placeholder: "",
        ariaLabel: group.getAttribute("aria-label") || "",
        label: getGroupLabel(group, win, doc),
        helper: getHelperText(group, doc),
        sectionHeading,
        ancestorHints: ancestorHints(group),
        atsHints: AdaptersLib ? AdaptersLib.extractAtsHints(group) : "",
        blockIndex: getRepeatableBlockIndex(group, sectionHeading, scanStamp, win, doc),
        inSearchContainer: Boolean(group.closest('[role="search"], search')),
        required: group.getAttribute("aria-required") === "true",
        options: radios.map((r) => ({
          el: r,
          value: cleanText(r.getAttribute("data-value") || r.innerText || r.textContent),
          label: cleanText(r.getAttribute("aria-label") || r.innerText || r.textContent)
        }))
      };
      if (isExcludedControl(item)) return;
      seenControlEls.add(group);
      if (fieldRegistry) fieldRegistry.set(elId, item);
      results.push(item);
    });

    // Scan rich-text contenteditable editors (surfaced for manual/suggestion completion like textareas)
    querySelectorAllDeep(doc, '[contenteditable="true"], [role="textbox"]', onShadowRoot).forEach((el) => {
      if (seenControlEls.has(el) || el.closest?.("#iaf-hud-host")) return;
      const tag = el.tagName.toLowerCase();
      if (["input", "textarea", "select"].includes(tag)) return;
      if (el.getAttribute("role") === "combobox") return;
      if (!isVisible(el, "", win) || el.getAttribute("aria-disabled") === "true") return;
      const elId = getStableId(el);
      const label = getLabelText(el, win, doc);
      const sectionHeading = outlinePath(el, scanStamp, win, doc);
      const item = {
        elId,
        platform,
        kind: "richtext",
        el,
        tag: "textarea",
        type: "richtext",
        role: el.getAttribute("role") || "textbox",
        autocomplete: "",
        inputMode: "",
        maxLength: 0,
        name: el.getAttribute("name") || "",
        id: el.id || "",
        placeholder: el.getAttribute("data-placeholder") || el.getAttribute("aria-placeholder") || "",
        ariaLabel: el.getAttribute("aria-label") || "",
        label,
        helper: getHelperText(el, doc),
        sectionHeading,
        ancestorHints: ancestorHints(el),
        atsHints: AdaptersLib ? AdaptersLib.extractAtsHints(el) : "",
        blockIndex: getRepeatableBlockIndex(el, sectionHeading, scanStamp, win, doc),
        inSearchContainer: Boolean(el.closest('[role="search"], search')),
        required: el.getAttribute("aria-required") === "true" || /\*/.test(label),
        options: []
      };
      if (isExcludedControl(item)) return;
      seenControlEls.add(el);
      if (fieldRegistry) fieldRegistry.set(elId, item);
      results.push(item);
    });

    return results;
  }

  const api = {
    SHADOW_HIGHLIGHT_CSS,
    cleanText,
    applyStyleSheet,
    querySelectorAllDeep,
    isElementDisplayed,
    isHoneypot,
    isVisible,
    byIdIn,
    getLabelText,
    getGroupLabel,
    outlinePath,
    ancestorHints,
    getRepeatableBlockIndex,
    getHelperText,
    collectEmbeddedAtsOrigins,
    scanControls
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.IAFDom = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
