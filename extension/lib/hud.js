(function (root) {
  "use strict";
  if (typeof module === "undefined" && root.IAFHud) return;

  const DomLib = typeof require === "function" ? require("./dom_context.js") : root.IAFDom;
  const { applyStyleSheet } = DomLib;

  const HUD_CSS = `
    .hud {
      position: fixed;
      right: 18px;
      bottom: 18px;
      z-index: 2147483647;
      width: 345px;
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
    .hud-body { padding: 10px 11px; max-height: 380px; overflow-y: auto; }
    .hud-actions { display: flex; gap: 6px; margin-bottom: 8px; }
    .btn { border: none; border-radius: 6px; padding: 6px 10px; font-weight: 600; font-size: 12px; cursor: pointer; }
    .btn-fill { background: #16a34a; color: #fff; flex: 1; }
    .btn-clr { background: #e2e8f0; color: #334155; }
    .stats { font-size: 11px; color: #334155; margin-bottom: 6px; line-height: 1.4; }
    .attach-note {
      display: none;
      background: #eff6ff;
      color: #1e40af;
      border: 1px solid #bfdbfe;
      border-radius: 6px;
      padding: 5px 8px;
      font-size: 11px;
      margin-bottom: 6px;
    }
    .attach-note.visible { display: block; }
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
    .diag-details { margin-bottom: 6px; font-size: 11px; color: #475569; }
    .diag-details summary { cursor: pointer; font-weight: 600; color: #0e4194; }
    .diag-list { margin-top: 5px; max-height: 120px; overflow-y: auto; border: 1px solid #e2e8f0; border-radius: 5px; padding: 5px; background: #f8fafc; }
    .diag-row { padding: 3px 2px; border-bottom: 1px solid #f1f5f9; display: flex; justify-content: space-between; gap: 6px; }
    .diag-row:last-child { border-bottom: none; }
    .diag-kind { font-weight: 600; flex-shrink: 0; }
    .diag-kind.failed { color: #7e22ce; }
    .diag-kind.skipped { color: #64748b; }
    .diag-kind.manual { color: #b91c1c; }
    .consent-box {
      display: none;
      background: #f0fdf4;
      color: #166534;
      border: 1px solid #bbf7d0;
      border-radius: 6px;
      padding: 5px 8px;
      font-size: 11px;
      margin-bottom: 6px;
    }
    .consent-box.visible { display: block; }
    .consent-box strong { display: block; margin-bottom: 3px; }
    .consent-link {
      display: block;
      width: 100%;
      text-align: left;
      background: transparent;
      border: none;
      padding: 2px 0;
      color: #166534;
      font-size: 11px;
      cursor: pointer;
      text-decoration: underline;
    }
    .qa-item { border-top: 1px solid #e2e8f0; padding-top: 7px; margin-top: 7px; }
    .qa-label { font-weight: 600; font-size: 11.5px; color: #b91c1c; margin-bottom: 4px; cursor: pointer; }
    .qa-label:hover { text-decoration: underline; }
    .qa-label.suggest { color: #b45309; }
    .qa-reason { font-size: 10.5px; color: #64748b; margin-bottom: 4px; }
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

  function createHudController(handlers = {}) {
    let hudHost = null;
    let hudShadow = null;
    let hudMinimized = false;

    function ensureHud() {
      const doc = root.document;
      if (hudHost && doc.contains(hudHost)) return;
      doc.getElementById("iaf-hud-host")?.remove();

      hudHost = doc.createElement("div");
      hudHost.id = "iaf-hud-host";
      hudShadow = hudHost.attachShadow({ mode: "closed" });
      applyStyleSheet(hudShadow, HUD_CSS);

      const wrapper = doc.createElement("div");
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
            <div class="attach-note" id="iaf-attach-note"></div>
            <div class="consent-box" id="iaf-consents"></div>
            <div class="stats" id="iaf-stats">Ready. Click "Fill Step" to autofill.</div>
            <details class="diag-details" id="iaf-diag" style="display:none;">
              <summary id="iaf-diag-summary">Field details</summary>
              <div class="diag-list" id="iaf-diag-list"></div>
            </details>
            <div id="iaf-items"></div>
          </div>
          <div class="policy">Manual Submit Policy: always review fields before submitting.</div>
        </div>
      `;
      hudShadow.appendChild(wrapper.firstElementChild);
      doc.documentElement.appendChild(hudHost);

      hudShadow.getElementById("iaf-min").addEventListener("click", (e) => {
        if (!e.isTrusted) return;
        hudMinimized = !hudMinimized;
        hudShadow.getElementById("iaf-hud-box").classList.toggle("minimized", hudMinimized);
        hudShadow.getElementById("iaf-min").textContent = hudMinimized ? "+" : "\u2212";
      });

      hudShadow.getElementById("iaf-run").addEventListener("click", (e) => {
        if (!e.isTrusted) return;
        setStepBannerVisible(false);
        handlers.onFillStep?.();
      });

      hudShadow.getElementById("iaf-clear").addEventListener("click", (e) => {
        if (!e.isTrusted) return;
        handlers.onClear?.();
      });

      hudShadow.getElementById("iaf-off").addEventListener("click", (e) => {
        if (!e.isTrusted) return;
        removeHud();
        handlers.onClose?.();
      });
    }

    function removeHud() {
      if (hudHost) {
        hudHost.remove();
        hudHost = null;
        hudShadow = null;
      }
    }

    function isOpen() {
      return Boolean(hudShadow);
    }

    function setStepBannerVisible(visible) {
      hudShadow?.getElementById("iaf-step-banner")?.classList.toggle("visible", Boolean(visible));
    }

    function render(frameReports, note = "") {
      if (!hudShadow) return;
      const doc = root.document;

      let totalFilled = 0;
      let totalExisting = 0;
      let totalSkipped = 0;
      let totalFailed = 0;
      let totalAttached = 0;
      let totalScanned = 0;
      const allSuggestions = [];
      const allUnknowns = [];
      const allNotes = [];
      const allTickedConsents = [];

      frameReports.forEach((rep, fToken) => {
        totalFilled += rep.filled || 0;
        totalExisting += rep.alreadyPopulated || 0;
        totalSkipped += rep.skippedSafety || 0;
        totalFailed += rep.failed || 0;
        totalAttached += rep.attachedDocs || 0;
        totalScanned += rep.scanned || 0;
        (rep.suggestions || []).forEach((s) => allSuggestions.push({ ...s, frameToken: fToken }));
        (rep.unknowns || []).forEach((u) => allUnknowns.push({ ...u, frameToken: fToken }));
        (rep.fieldNotes || []).forEach((n) => allNotes.push({ ...n, frameToken: fToken }));
        (rep.tickedConsents || []).forEach((c) => allTickedConsents.push({ ...c, frameToken: fToken }));
      });

      const statsEl = hudShadow.getElementById("iaf-stats");
      if (note) {
        statsEl.textContent = note;
      } else if (totalScanned === 0 && frameReports.size > 0) {
        statsEl.textContent = "No fillable inputs found in authorized frames.";
      } else {
        const parts = [
          `Filled: ${totalFilled}`,
          `Existing: ${totalExisting}`,
          `Suggestions: ${allSuggestions.length}`,
          `Missing: ${allUnknowns.length}`,
          `Skipped: ${totalSkipped}`
        ];
        if (totalFailed > 0) parts.push(`Failed: ${totalFailed}`);
        statsEl.textContent = parts.join(" | ");
      }

      const attachNote = hudShadow.getElementById("iaf-attach-note");
      if (totalAttached > 0) {
        attachNote.textContent = `${totalAttached} PDF(s) attached locally via DataTransfer (does not prove upload) — check that the site actually shows the file before submitting.`;
        attachNote.classList.add("visible");
      } else {
        attachNote.textContent = "";
        attachNote.classList.remove("visible");
      }

      const consentBox = hudShadow.getElementById("iaf-consents");
      consentBox.innerHTML = "";
      if (allTickedConsents.length > 0) {
        const title = doc.createElement("strong");
        title.textContent = `Consent boxes ticked (${allTickedConsents.length}) — click to review:`;
        consentBox.appendChild(title);
        allTickedConsents.forEach((item) => {
          const btn = doc.createElement("button");
          btn.type = "button";
          btn.className = "consent-link";
          btn.textContent = `\u2713 ${item.label}`;
          btn.addEventListener("click", (e) => {
            if (!e.isTrusted) return;
            handlers.onFocusField?.(item);
          });
          consentBox.appendChild(btn);
        });
        consentBox.classList.add("visible");
      } else {
        consentBox.classList.remove("visible");
      }

      const diagWrap = hudShadow.getElementById("iaf-diag");
      const diagSummary = hudShadow.getElementById("iaf-diag-summary");
      const diagList = hudShadow.getElementById("iaf-diag-list");
      diagList.innerHTML = "";
      if (allNotes.length > 0) {
        diagWrap.style.display = "block";
        diagSummary.textContent = `Field details (${allNotes.length} skipped / manual / failed)`;
        allNotes.slice(0, 40).forEach((entry) => {
          const row = doc.createElement("div");
          row.className = "diag-row";
          const tag = doc.createElement("span");
          tag.className = `diag-kind ${entry.kind}`;
          tag.textContent = `[${entry.kind}]`;
          const desc = doc.createElement("span");
          desc.textContent = `${entry.label} — ${entry.reason}`;
          row.append(tag, desc);
          diagList.appendChild(row);
        });
      } else {
        diagWrap.style.display = "none";
      }

      const container = hudShadow.getElementById("iaf-items");
      container.innerHTML = "";

      allSuggestions.forEach((item) => {
        const box = doc.createElement("div");
        box.className = "qa-item";
        const lbl = doc.createElement("div");
        lbl.className = "qa-label suggest";
        lbl.textContent = item.reason
          ? `[Suggestion] ${item.label} — ${item.reason}`
          : `[Suggestion] ${item.label}`;
        lbl.title = "Click to scroll to this field";
        lbl.addEventListener("click", (e) => {
          if (!e.isTrusted) return;
          handlers.onFocusField?.(item);
        });
        const prev = doc.createElement("div");
        prev.className = "qa-preview";
        prev.textContent = item.suggestedValue;
        const btn = doc.createElement("button");
        btn.className = "btn btn-insert";
        btn.textContent = "Insert Cached Answer";
        btn.addEventListener("click", (e) => {
          if (!e.isTrusted) return;
          handlers.onInsertSuggestion?.(item);
        });
        box.append(lbl, prev, btn);
        container.appendChild(box);
      });

      allUnknowns.forEach((item) => {
        const box = doc.createElement("div");
        box.className = "qa-item";
        const lbl = doc.createElement("div");
        lbl.className = "qa-label";
        lbl.textContent = `${item.required ? "[Required] " : ""}${item.label}`;
        lbl.title = "Click to scroll to this field";
        lbl.addEventListener("click", (e) => {
          if (!e.isTrusted) return;
          handlers.onFocusField?.(item);
        });
        box.appendChild(lbl);

        if (item.reason) {
          const rsn = doc.createElement("div");
          rsn.className = "qa-reason";
          rsn.textContent = item.reason;
          box.appendChild(rsn);
        }

        if (item.tag === "file") {
          container.appendChild(box);
          return;
        }

        const input = doc.createElement(item.tag === "textarea" ? "textarea" : "input");
        input.className = "qa-input";
        input.placeholder = item.tag === "textarea" ? "Type answer (saved as suggestion only)..." : "Type answer...";

        const fillOnlyBtn = doc.createElement("button");
        fillOnlyBtn.className = "btn btn-clr";
        fillOnlyBtn.textContent = "Fill Only";
        fillOnlyBtn.style.fontSize = "11px";
        fillOnlyBtn.style.padding = "4px 8px";
        fillOnlyBtn.addEventListener("click", (e) => {
          if (!e.isTrusted) return;
          const val = input.value.trim();
          if (!val) return;
          handlers.onFillOnly?.(item, val);
        });

        box.appendChild(input);

        if (item.canCache !== false) {
          const fillSaveBtn = doc.createElement("button");
          fillSaveBtn.className = "btn btn-save";
          fillSaveBtn.textContent = item.tag === "textarea" ? "Fill & Save Suggestion" : "Fill & Cache";
          fillSaveBtn.addEventListener("click", (e) => {
            if (!e.isTrusted) return;
            const val = input.value.trim();
            if (!val) return;
            handlers.onFillAndCache?.(item, val);
          });
          box.append(fillSaveBtn);
        }

        box.append(fillOnlyBtn);
        container.appendChild(box);
      });
    }

    return { ensureHud, removeHud, isOpen, setStepBannerVisible, render };
  }

  const api = { HUD_CSS, createHudController };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.IAFHud = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
