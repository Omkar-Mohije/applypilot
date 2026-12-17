(function (root) {
  "use strict";
  if (typeof module === "undefined" && root.IAFAdapters) return;

  const CAPTCHA_CONTROL_RE = /\b(g[-_]?recaptcha|h[-_]?captcha|cf[-_]?turnstile|recaptcha|captcha)\b/i;

  function detectPlatform(urlStr = "") {
    const u = String(urlStr || "").toLowerCase();
    if (u.includes("greenhouse.io")) return "greenhouse";
    if (u.includes("lever.co")) return "lever";
    if (u.includes("ashbyhq.com")) return "ashby";
    if (u.includes("myworkdayjobs.com") || u.includes("myworkdaysite.com")) return "workday";
    if (u.includes("smartrecruiters.com")) return "smartrecruiters";
    if (u.includes("icims.com")) return "icims";
    if (u.includes("successfactors.")) return "successfactors";
    if (u.includes("workable.com")) return "workable";
    return "generic";
  }

  function isCaptchaControl(el) {
    if (!el) return false;
    const sig = `${el.id || ""} ${el.getAttribute?.("name") || ""} ${typeof el.className === "string" ? el.className : ""}`;
    if (CAPTCHA_CONTROL_RE.test(sig)) return true;
    return Boolean(el.closest?.(".grecaptcha-badge, .g-recaptcha, .h-captcha, .cf-turnstile"));
  }

  function shouldIgnoreAtsArtifact(el) {
    if (!el) return true;
    if (isCaptchaControl(el)) return true;

    // React-Select (Greenhouse, Ashby) embeds a dummy state <input> next to the real role="combobox" input
    const selectShell = el.closest?.('.select-shell, [class*="select__control"], [class*="select__value-container"]');
    if (selectShell && el.getAttribute?.("role") !== "combobox") {
      if (selectShell.querySelector?.('[role="combobox"]')) {
        return true;
      }
    }

    // Ashby's top "Autofill from resume" parser dropzone should not be treated as the application resume field
    if (el.closest?.(".ashby-application-form-autofill-input-root")) {
      return true;
    }

    return false;
  }

  function findAtsFieldContainer(el) {
    return el.closest?.(
      '[data-automation-id^="formField-"], .ashby-application-form-field-entry, [class*="_fieldEntry_"], .application-question, .field-wrapper, .field, .form-group, .form-field, .input-group, .question, fieldset, tr, div[class*="field"], div[class*="Field"], div[class*="question"]'
    );
  }

  function extractAtsLabel(el, cleanTextFn) {
    const clean = cleanTextFn || ((s) => String(s || "").replace(/\s+/g, " ").trim());

    // 1. Workday formField-* containers
    const wdContainer = el.closest?.('[data-automation-id^="formField-"]');
    if (wdContainer) {
      const wdLbl = wdContainer.querySelector?.('[data-automation-id*="formLabel"], label, legend');
      if (wdLbl && !wdLbl.contains(el)) {
        const txt = clean(wdLbl.innerText || wdLbl.textContent);
        if (txt) return txt;
      }
    }

    // 2. Ashby field entries (including comboboxes without id/for)
    const ashbyContainer = el.closest?.('.ashby-application-form-field-entry, [class*="_fieldEntry_"]');
    if (ashbyContainer) {
      const ashbyLbl = ashbyContainer.querySelector?.('label, [class*="question-title"], legend');
      if (ashbyLbl && !ashbyLbl.contains(el)) {
        const txt = clean(ashbyLbl.innerText || ashbyLbl.textContent);
        if (txt) return txt;
      }
    }

    // 3. Lever application-question rows
    const leverRow = el.closest?.(".application-question");
    if (leverRow) {
      const leverLbl = leverRow.querySelector?.(".application-label, label");
      if (leverLbl && !leverLbl.contains(el)) {
        const txt = clean(leverLbl.innerText || leverLbl.textContent);
        if (txt) return txt;
      }
    }

    // 4. Greenhouse .field-wrapper with React-Select (where dummy <input> causes controls.length > 1)
    const ghWrapper = el.closest?.(".field-wrapper");
    if (ghWrapper) {
      const lbl = ghWrapper.querySelector?.("label, legend");
      if (lbl && !lbl.contains(el)) {
        const txt = clean(lbl.innerText || lbl.textContent);
        if (txt && txt.toLowerCase() !== "attach") return txt;
      }
      // On Greenhouse file fields where <label for="resume"> is "Attach", look for group heading/text
      const heading = ghWrapper.querySelector?.('[class*="label"]:not(label), .upload-label, span');
      if (heading && !heading.contains(el)) {
        const txt = clean(heading.innerText || heading.textContent);
        if (txt && txt.toLowerCase() !== "attach") return txt;
      }
    }

    return "";
  }

  function extractAtsHints(el) {
    const hints = [];
    let cur = el;
    for (let d = 0; cur && d < 8; d += 1, cur = cur.parentElement) {
      const daid = cur.getAttribute?.("data-automation-id");
      const dtest = cur.getAttribute?.("data-testid") || cur.getAttribute?.("data-test");
      const dqa = cur.getAttribute?.("data-qa");
      if (daid) hints.push(daid);
      if (dtest) hints.push(dtest);
      if (dqa) hints.push(dqa);
    }
    return hints.join(" ");
  }

  function hasDialCodeSibling(el) {
    const fallbackParent = el.parentElement && !el.parentElement.matches?.("form, fieldset, body, main") ? el.parentElement : null;
    const phoneContainer = el.closest?.(".phone-input, .iti, [data-automation-id*='phone'], .phone-wrap") || fallbackParent;
    if (!phoneContainer) return false;
    return Boolean(
      phoneContainer.querySelector?.(
        '[autocomplete*="tel-country-code"], select[name*="country"], select[id*="country"], [role="combobox"][id*="country"], [data-automation-id*="countryCode"], [data-automation-id*="phoneCode"]'
      )
    );
  }

  function findComboboxOptionElements(comboboxEl, doc, queryDeepFn) {
    const ids = `${comboboxEl.getAttribute("aria-controls") || ""} ${comboboxEl.getAttribute("aria-owns") || ""}`.trim();
    if (ids) {
      const rootNode = comboboxEl.getRootNode();
      const scoped = [];
      for (const id of ids.split(/\s+/)) {
        const lb = (rootNode && rootNode.getElementById ? rootNode.getElementById(id) : null) || doc.getElementById(id);
        if (lb) {
          scoped.push(...Array.from(lb.querySelectorAll('[role="option"], [data-automation-id="promptOption"], [class*="select__option"], li')));
        }
      }
      if (scoped.length) return scoped;
    }
    return queryDeepFn(
      doc,
      '[role="option"], [data-automation-id="promptOption"], [class*="select__menu"] [class*="select__option"], [role="listbox"] li'
    );
  }

  const api = {
    CAPTCHA_CONTROL_RE,
    detectPlatform,
    isCaptchaControl,
    shouldIgnoreAtsArtifact,
    findAtsFieldContainer,
    extractAtsLabel,
    extractAtsHints,
    hasDialCodeSibling,
    findComboboxOptionElements
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.IAFAdapters = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
