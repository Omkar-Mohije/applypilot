import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const rootDir = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const extDir = path.join(rootDir, "extension");
const exampleProfilePath = path.join(extDir, "bundled", "profile.example.json");

async function closeServer(srv) {
  if (!srv) return;
  if (typeof srv.closeAllConnections === "function") srv.closeAllConnections();
  await new Promise((resolve) => srv.close(() => resolve()));
}

const FORM_HTML = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>ApplyPilot E2E Form</title></head>
<body>
  <form id="app-form">
    <h1>Internship Application</h1>
    <h2>Candidate Details</h2>
    <div class="field"><label for="fn">First name</label><input id="fn" name="first_name" /></div>
    <div class="field"><label for="em">Email</label><input id="em" type="email" name="email" /></div>
    <div class="field"><label for="react-city">City</label><input id="react-city" name="city" /></div>
    <div class="field"><label for="pin">PIN Code</label><input id="pin" name="pin_code" /></div>
    <div class="field"><label for="upi">UPI PIN</label><input id="upi" name="upi_pin" /></div>
    <div class="field"><label for="hear">How did you hear about us?</label><input id="hear" required /></div>
    <div class="field"><label for="cv">Resume / CV</label><input id="cv" type="file" accept=".pdf" required /></div>
    <fieldset>
      <legend>Are you legally authorized to work in India?</legend>
      <label><input type="radio" name="auth_in" value="Yes" /> Yes</label>
      <label><input type="radio" name="auth_in" value="No" /> No</label>
    </fieldset>
    <fieldset>
      <legend>Are you legally authorized to work?</legend>
      <label><input type="radio" name="auth_unclear" value="Yes" /> Yes</label>
      <label><input type="radio" name="auth_unclear" value="No" /> No</label>
    </fieldset>
    <label><input type="checkbox" id="terms" /> I agree to the terms</label>
    <div id="step2-container"></div>
    <button type="button" id="next-step">Next Step</button>
    <button type="submit" id="submit-btn">Submit Application</button>
  </form>
  <script>
    // Simulate a React-style controlled input that reverts the first synchronous change
    const cityEl = document.getElementById("react-city");
    let revertsLeft = 1;
    cityEl.addEventListener("input", () => {
      if (revertsLeft > 0) {
        revertsLeft -= 1;
        setTimeout(() => { cityEl.value = ""; }, 5);
      }
    });

    // Dynamic multi-step form mount
    document.getElementById("next-step").addEventListener("click", () => {
      document.getElementById("step2-container").innerHTML =
        '<div class="field"><label for="step2-country">Country</label><input id="step2-country" /></div>';
    });

    window.__submitted = false;
    document.getElementById("app-form").addEventListener("submit", (e) => {
      e.preventDefault();
      window.__submitted = true;
    });
  </script>
</body>
</html>`;

test("Real Chromium E2E: extension popup, activeTab restriction, trusted learning, PDF upload, React retry, and multi-step HUD", async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "applypilot-e2e-"));
  const tmpFilesDir = fs.mkdtempSync(path.join(os.tmpdir(), "applypilot-files-"));
  const profileJsonPath = path.join(tmpFilesDir, "profile.json");
  const validPdfPath = path.join(tmpFilesDir, "resume.pdf");
  const badPdfPath = path.join(tmpFilesDir, "bad.pdf");

  const baseProfile = JSON.parse(fs.readFileSync(exampleProfilePath, "utf8"));
  baseProfile.personal.postal_code = "411001";
  baseProfile.work_authorization = {
    by_country: {
      IN: { authorized_to_work: true, requires_sponsorship: false },
      US: { authorized_to_work: false, requires_sponsorship: true }
    }
  };
  fs.writeFileSync(profileJsonPath, JSON.stringify(baseProfile, null, 2));
  fs.writeFileSync(validPdfPath, "%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
  fs.writeFileSync(badPdfPath, "NOT_A_PDF");

  // Start test HTTP servers:
  // 1) 127.0.0.1:8765 (in manifest host_permissions for headless test injection without OS toolbar click)
  // 2) 127.0.0.1:0 (unpermitted origin to verify activeTab / host-permission enforcement)
  const formServer = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(FORM_HTML);
  });
  const unpermittedServer = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(FORM_HTML);
  });

  await new Promise((resolve) => formServer.listen(8765, resolve));
  await new Promise((resolve) => unpermittedServer.listen(0, "127.0.0.1", resolve));
  const unpermittedPort = unpermittedServer.address().port;

  let context;
  try {
    context = await chromium.launchPersistentContext(userDataDir, {
      channel: "chromium",
      headless: true,
      args: [
        `--disable-extensions-except=${extDir}`,
        `--load-extension=${extDir}`
      ]
    });

    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent("serviceworker");
    const extId = new URL(sw.url()).host;

    // 1. Verify activeTab / least-privilege restriction on unpermitted origin
    const unauthPage = await context.newPage();
    await unauthPage.goto(`http://127.0.0.1:${unpermittedPort}/form.html`);
    const injectBlocked = await sw.evaluate(async (targetUrl) => {
      const [tab] = await chrome.tabs.query({ url: targetUrl });
      try {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
        return false;
      } catch (_err) {
        return true;
      }
    }, `http://127.0.0.1:${unpermittedPort}/*`);
    assert.equal(injectBlocked, true, "Unpermitted origin must be blocked without activeTab gesture");
    await unauthPage.close();

    // 2. Open popup.html and import profile + PDF + verify invalid PDF rejection
    const popupPage = await context.newPage();
    popupPage.on("pageerror", (err) => console.error("[popup pageerror]", err));
    popupPage.on("console", (msg) => {
      if (msg.type() === "error") console.error("[popup console.error]", msg.text());
    });
    await popupPage.goto(`chrome-extension://${extId}/popup.html`);
    await popupPage.setInputFiles("#import-profile", profileJsonPath);
    await popupPage.waitForFunction(() => document.getElementById("profile-summary")?.textContent === "Jane Doe");

    // Open Documents collapsible before interacting with file inputs
    await popupPage.click("details.collapsible summary");
    // Reject invalid non-PDF
    await popupPage.setInputFiles('input[data-doc-key="resume_primary"]', badPdfPath);
    await popupPage.waitForFunction(() =>
      /Invalid PDF/i.test(document.getElementById("status-text")?.textContent || "")
    , null, { timeout: 8000 });

    // Accept valid PDF
    await popupPage.setInputFiles('input[data-doc-key="resume_primary"]', validPdfPath);
    await popupPage.waitForFunction(() =>
      document.getElementById("status-resume_primary")?.textContent === "resume.pdf"
    );

    // Reject remote / non-http bridge URLs in popup
    await popupPage.locator("summary", { hasText: "Optional Local Bridge Settings" }).click();
    await popupPage.fill("#bridge-url", "https://evil.example");
    await popupPage.click("#btn-save-bridge");
    await popupPage.waitForFunction(() =>
      /must use http:\/\//i.test(document.getElementById("status-text")?.textContent || "")
    , null, { timeout: 10000 });
    await popupPage.fill("#bridge-url", "http://evil.example:8765");
    await popupPage.click("#btn-save-bridge");
    await popupPage.waitForFunction(() =>
      /127\.0\.0\.1 or localhost/i.test(document.getElementById("status-text")?.textContent || "")
    , null, { timeout: 10000 });
    await popupPage.close();

    // 3. Open target application page and trigger gesture fill via popup -> real Chrome IPC -> service worker
    const formPage = await context.newPage();
    await formPage.goto("http://127.0.0.1:8765/form.html");

    const formTabId = await sw.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: "http://127.0.0.1:8765/*" });
      return tab.id;
    });

    const popupTrigger = await context.newPage();
    await popupTrigger.goto(`chrome-extension://${extId}/popup.html`);
    const startRes = await popupTrigger.evaluate((tabId) => {
      return new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: "START_AUTOFILL", tabId, injectFirst: true }, resolve);
      });
    }, formTabId);
    assert.equal(startRes.ok, true);
    await popupTrigger.close();
    await formPage.bringToFront();

    // Wait for React retry + PDF attachment + autofill completion
    await formPage.waitForFunction(() => {
      const el = document.getElementById("react-city");
      const cv = document.getElementById("cv");
      return el && el.value === "Boston" && cv && cv.files && cv.files.length === 1;
    }, null, { timeout: 10000 });

    assert.equal(await formPage.inputValue("#fn"), "Jane");
    assert.equal(await formPage.inputValue("#em"), "jane.doe@example.edu");
    assert.equal(await formPage.inputValue("#react-city"), "Boston");
    assert.equal(await formPage.inputValue("#pin"), "411001");
    assert.equal(await formPage.inputValue("#upi"), "");
    assert.equal(await formPage.isChecked('input[name="auth_in"][value="Yes"]'), true);
    assert.equal(await formPage.isChecked('input[name="auth_unclear"][value="Yes"]'), false);
    assert.equal(await formPage.isChecked('input[name="auth_unclear"][value="No"]'), false);
    assert.equal(await formPage.isChecked("#terms"), false);

    const attachedInfo = await formPage.evaluate(() => {
      const f = document.getElementById("cv").files[0];
      return { name: f?.name, size: f?.size, submitted: window.__submitted };
    });
    assert.equal(attachedInfo.name, "resume.pdf");
    assert.ok(attachedInfo.size > 5);
    assert.equal(attachedInfo.submitted, false, "Manual submit policy: form must never be auto-submitted");

    // 4. Synthetic change event MUST NOT poison Q&A cache
    await formPage.evaluate(() => {
      const h = document.getElementById("hear");
      h.value = "SyntheticPoisonValue";
      h.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await formPage.waitForTimeout(200);
    let cacheAfterSynthetic = await sw.evaluate(async () => {
      const { profile } = await chrome.storage.local.get("profile");
      return profile.custom_qa_cache;
    });
    assert.equal(cacheAfterSynthetic["127.0.0.1|form.html"]?.["how did you hear about us"], undefined);

    // 5. Real trusted user input (Playwright fill + Tab) MUST be cached under sender URL scope
    await formPage.fill("#hear", "");
    await formPage.type("#hear", "Campus Job Board");
    await formPage.press("#hear", "Tab");
    const cacheAfterTrusted = await sw.evaluate(async () => {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        const { profile } = await chrome.storage.local.get("profile");
        const cache = profile?.custom_qa_cache || {};
        if (cache["127.0.0.1|form.html"]?.["how did you hear about us"]?.answer === "Campus Job Board") {
          return cache;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      const { profile } = await chrome.storage.local.get("profile");
      return profile?.custom_qa_cache || {};
    });
    assert.equal(cacheAfterTrusted["127.0.0.1|form.html"]?.["how did you hear about us"]?.answer, "Campus Job Board");
    assert.equal(cacheAfterTrusted["127.0.0.1|form.html"]?.["first name"], undefined);
    assert.equal(cacheAfterTrusted["127.0.0.1|form.html"]?.["pin code"], undefined);

    // 6. Dynamic step mount must NOT auto-fill without user click on HUD Fill Step
    await formPage.click("#next-step");
    await formPage.waitForSelector("#step2-country");
    await formPage.waitForTimeout(500);
    assert.equal(await formPage.inputValue("#step2-country"), "");

    // Verify closed Shadow DOM HUD is rendered on screen via hit-testing (encapsulation prevents page JS from piercing)
    const hudBounds = await formPage.evaluate(() => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const testX = vw - 120;
      let topY = null;
      let bottomY = null;
      for (let y = vh - 20; y >= 0; y -= 4) {
        const hit = document.elementFromPoint(testX, y);
        if (hit && hit.id === "iaf-hud-host") {
          if (bottomY === null) bottomY = y;
          topY = y;
        } else if (bottomY !== null) {
          break;
        }
      }
      return {
        exists: Boolean(document.getElementById("iaf-hud-host")),
        topY,
        bottomY,
        btnX: vw - 18 - 340 + 80
      };
    });
    assert.equal(hudBounds.exists, true);
    assert.ok(hudBounds.topY !== null && hudBounds.bottomY - hudBounds.topY > 80);

    // Click "Fill Step" button inside closed Shadow DOM HUD via real mouse coordinates
    await formPage.mouse.click(hudBounds.btnX, hudBounds.topY + 56);
    await formPage.waitForFunction(() => {
      const el = document.getElementById("step2-country");
      return el && el.value === "United States";
    }, null, { timeout: 10000 });

    // Cross-host check: open http://localhost:8765/form.html -> answer learned on 127.0.0.1 must ONLY suggest, never auto-fill
    const crossHostPage = await context.newPage();
    await crossHostPage.goto("http://localhost:8765/form.html");
    const crossTabId = await sw.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: "http://localhost:8765/*" });
      return tab.id;
    });
    const crossTrig = await context.newPage();
    await crossTrig.goto(`chrome-extension://${extId}/popup.html`);
    const crossRes = await crossTrig.evaluate((tabId) =>
      new Promise((resolve) => chrome.runtime.sendMessage({ type: "START_AUTOFILL", tabId, injectFirst: true }, resolve))
    , crossTabId);
    assert.equal(crossRes.ok, true);
    await crossTrig.close();
    await crossHostPage.bringToFront();

    await crossHostPage.waitForFunction(() => document.getElementById("fn")?.value === "Jane", null, { timeout: 10000 });
    assert.equal(await crossHostPage.inputValue("#hear"), "", "Answer learned on 127.0.0.1 must not auto-fill on localhost");
    const crossHearSuggested = await crossHostPage.evaluate(() => document.getElementById("hear")?.classList.contains("iaf-suggested"));
    assert.equal(crossHearSuggested, true, "Cross-host Q&A hit should be flagged as suggestion-only");
    await crossHostPage.close();

    // Test Template download, redacted Diagnostics, and 2-step Clear Local Data in a fresh popup pass
    const diagPopup = await context.newPage();
    await diagPopup.goto(`chrome-extension://${extId}/popup.html`);
    const [dl] = await Promise.all([
      diagPopup.waitForEvent("download"),
      diagPopup.click("#btn-download-template")
    ]);
    assert.equal(dl.suggestedFilename(), "profile.example.json");

    await diagPopup.locator("summary", { hasText: "Troubleshooting & Data" }).click();
    await diagPopup.click("#btn-copy-diag");
    await diagPopup.waitForFunction(() => Boolean(document.getElementById("diag-preview")?.textContent?.trim()));
    const diagText = await diagPopup.textContent("#diag-preview");
    const diagObj = JSON.parse(diagText);
    assert.equal(diagObj.profileLoaded, true);
    assert.deepEqual(diagObj.profileSectionsPresent.workAuthCountries.sort(), ["IN", "US"]);
    assert.equal(diagObj.documents.resume_primary.present, true);
    assert.equal(diagText.includes("jane.doe@example.edu"), false, "Diagnostics must redact PII email");
    assert.equal(diagText.includes("411001"), false, "Diagnostics must redact PII postal code");

    // Seed an IndexedDB conflict in legacy "iaf" DB ("docs" store), clear migration checkpoint, and re-run migration
    await diagPopup.evaluate(async () => {
      await new Promise((resolve, reject) => {
        const req = indexedDB.open("iaf", 1);
        req.onupgradeneeded = () => {
          const ldb = req.result;
          if (!ldb.objectStoreNames.contains("docs")) ldb.createObjectStore("docs");
        };
        req.onsuccess = () => {
          const ldb = req.result;
          const legacyBytes = new TextEncoder().encode("%PDF-1.4\n1 0 obj\n<< /Legacy 1 >>\nendobj\n%%EOF\n").buffer;
          const tx = ldb.transaction("docs", "readwrite");
          tx.objectStore("docs").put({ filename: "legacy-alt.pdf", mimeType: "application/pdf", buffer: legacyBytes, updatedAt: 1000 }, "resume_alt");
          tx.oncomplete = () => { ldb.close(); resolve(); };
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      });
      const curBytes = new TextEncoder().encode("%PDF-1.4\n1 0 obj\n<< /Current 2 >>\nendobj\n%%EOF\n").buffer;
      await IAFDb.putDoc("resume_secondary", "current-sec.pdf", curBytes);
      await new Promise((resolve, reject) => {
        const req = indexedDB.open("IAFDocumentsDB", 3);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction("migration_state", "readwrite");
          tx.objectStore("migration_state").delete("legacy_iaf_v1");
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      });
      await IAFDb.migrateLegacyDocs();
    });
    await diagPopup.reload();
    await diagPopup.waitForFunction(() =>
      /Document Migration Conflicts/i.test(document.getElementById("migration-conflicts-box")?.textContent || "")
    );
    await diagPopup.locator('#migration-conflicts-box button', { hasText: "Restore Legacy" }).click();
    await diagPopup.waitForFunction(() =>
      document.getElementById("status-resume_secondary")?.textContent === "legacy-alt.pdf"
    );

    // Clear Local Data (2-step arm + confirm; reload closed the collapsible so re-open it)
    await diagPopup.locator("summary", { hasText: "Troubleshooting & Data" }).click();
    await diagPopup.click("#btn-clear-all-data");
    await diagPopup.waitForFunction(() => document.getElementById("btn-clear-all-data")?.classList.contains("armed"));
    await diagPopup.click("#btn-clear-all-data");
    await diagPopup.waitForFunction(() =>
      document.getElementById("profile-summary")?.textContent === "Not loaded" &&
      document.getElementById("status-resume_primary")?.textContent === "None"
    );
    await diagPopup.close();

    await formPage.close();
  } finally {
    if (context) await context.close();
    await closeServer(formServer);
    await closeServer(unpermittedServer);
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(tmpFilesDir, { recursive: true, force: true });
  }
});

test("Real Chromium E2E: ATS adapters (Greenhouse/Ashby/Workday controls) and cross-origin iframe isolation", async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "applypilot-e2e-ats-"));
  const tmpFilesDir = fs.mkdtempSync(path.join(os.tmpdir(), "applypilot-files-ats-"));
  const profileJsonPath = path.join(tmpFilesDir, "profile.json");
  const validPdfPath = path.join(tmpFilesDir, "resume.pdf");

  const baseProfile = JSON.parse(fs.readFileSync(exampleProfilePath, "utf8"));
  baseProfile.personal.postal_code = "411001";
  baseProfile.custom_qa_cache = { "why do you want this internship": "I love building reliable tools." };
  fs.writeFileSync(profileJsonPath, JSON.stringify(baseProfile, null, 2));
  fs.writeFileSync(validPdfPath, "%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n");

  const ATS_FIXTURE_HTML = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body>
    <form id="ats-form">
      <div class="grecaptcha-badge">
        <textarea id="gh-captcha" name="g-recaptcha-response"></textarea>
      </div>
      <div class="ashby-application-form-autofill-input-root">
        <label for="ashby-drop">Autofill from resume</label>
        <input id="ashby-drop" type="file" />
      </div>
      <div class="field-wrapper">
        <span class="upload-label">Resume/CV</span>
        <label for="gh-resume">Attach</label>
        <input id="gh-resume" type="file" accept=".pdf" />
      </div>
      <div class="ashby-application-form-field-entry">
        <label class="_label_1">First name</label>
        <input id="ashby-fn" />
      </div>
      <div class="field-wrapper select-shell">
        <label for="rs-country">Country</label>
        <input id="rs-country" role="combobox" aria-autocomplete="list" aria-controls="rs-listbox" />
        <input id="rs-dummy" tabindex="-1" />
        <div id="rs-listbox" role="listbox" style="display:none">
          <div role="option" class="select__option">Canada</div>
          <div role="option" class="select__option">United States</div>
        </div>
      </div>
      <div class="phone-input">
        <select name="country_dial"><option value="+1">+1</option><option value="+91">+91</option></select>
        <input id="gh-phone" autocomplete="tel-national" />
      </div>
      <div data-automation-id="formField-gradMonth">
        <label for="wd-mo">Graduation Month</label>
        <input id="wd-mo" />
      </div>
      <div data-automation-id="formField-gradYear">
        <label for="wd-yr">Graduation Year</label>
        <input id="wd-yr" />
      </div>
      <div class="ashby-application-form-field-entry">
        <label>Why do you want this internship?</label>
        <div id="ashby-rt" contenteditable="true" role="textbox"></div>
      </div>
      <button type="button" data-automation-id="select-button" aria-haspopup="listbox" aria-controls="wd-deg-list" id="wd-deg-btn" aria-label="Degree">Select One</button>
      <ul id="wd-deg-list" role="listbox" style="display:none">
        <li role="option" data-automation-id="promptOption">Bachelor's</li>
        <li role="option" data-automation-id="promptOption">Master's</li>
      </ul>
    </form>
    <script>
      // React-Select behavior: blur immediately closes menu unless combobox keeps focus!
      const rsInput = document.getElementById("rs-country");
      const rsList = document.getElementById("rs-listbox");
      rsInput.addEventListener("focus", () => { rsList.style.display = "block"; });
      rsInput.addEventListener("blur", () => { rsList.style.display = "none"; });
      rsList.querySelectorAll('[role="option"]').forEach((opt) => {
        opt.addEventListener("click", () => {
          rsInput.value = opt.textContent;
          rsList.style.display = "none";
        });
      });

      const wdBtn = document.getElementById("wd-deg-btn");
      const wdList = document.getElementById("wd-deg-list");
      wdBtn.addEventListener("click", () => { wdList.style.display = "block"; });
      wdList.querySelectorAll('[role="option"]').forEach((opt) => {
        opt.addEventListener("click", () => {
          wdBtn.textContent = opt.textContent;
          wdList.style.display = "none";
        });
      });
    </script>
  </body></html>`;

  const IFRAME_CHILD_HTML = `<!DOCTYPE html><html><body><form>
    <label for="if-fn">First name</label><input id="if-fn" name="first_name" />
  </form></body></html>`;

  let blockedPort = 0;
  const blockedServer = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(IFRAME_CHILD_HTML);
  });

  await new Promise((resolve) => blockedServer.listen(0, "localhost", resolve));
  blockedPort = blockedServer.address().port;
  const dualServer = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    if (req.url === "/ats.html") { res.end(ATS_FIXTURE_HTML); return; }
    if (req.url === "/iframe-form.html") { res.end(IFRAME_CHILD_HTML); return; }
    if (req.url === "/embed.html") {
      res.end(`<!DOCTYPE html><html><body>
        <h1>Company Careers Portal</h1>
        <iframe src="https://boards.greenhouse.io/acme/jobs/123"></iframe>
        <iframe src="https://jobs.lever.co/acme/456"></iframe>
        <iframe src="https://tracker.ads.example/pixel"></iframe>
        <iframe id="same-origin-frame" src="http://127.0.0.1:8765/iframe-form.html"></iframe>
        <iframe id="non-ats-cross-frame" src="http://localhost:8765/iframe-form.html"></iframe>
        <iframe id="blocked-frame" src="http://localhost:${blockedPort}/iframe-form.html"></iframe>
      </body></html>`);
      return;
    }
    res.end("<html><body>Plain Page</body></html>");
  });
  await new Promise((resolve) => dualServer.listen(8765, resolve));

  let context;
  try {
    context = await chromium.launchPersistentContext(userDataDir, {
      channel: "chromium",
      headless: true,
      args: [
        `--disable-extensions-except=${extDir}`,
        `--load-extension=${extDir}`
      ]
    });
    // Prevent any real outbound network traffic for mocked ATS iframe srcs
    await context.route(/^https:\/\/(boards\.greenhouse\.io|jobs\.lever\.co|tracker\.ads\.example)\//, (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: "<html><body></body></html>" })
    );

    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent("serviceworker");
    const extId = new URL(sw.url()).host;

    const setupPopup = await context.newPage();
    await setupPopup.goto(`chrome-extension://${extId}/popup.html`);
    await setupPopup.setInputFiles("#import-profile", profileJsonPath);
    await setupPopup.waitForFunction(() => document.getElementById("profile-summary")?.textContent === "Jane Doe");
    await setupPopup.click("details.collapsible summary");
    await setupPopup.setInputFiles('input[data-doc-key="resume_primary"]', validPdfPath);
    await setupPopup.waitForFunction(() =>
      document.getElementById("status-resume_primary")?.textContent === "resume.pdf"
    );
    await setupPopup.close();

    // Part A: Realistic ATS DOM & controls
    const atsPage = await context.newPage();
    await atsPage.goto("http://127.0.0.1:8765/ats.html");
    const atsTabId = await sw.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: "http://127.0.0.1:8765/ats.html" });
      return tab.id;
    });
    const trig = await context.newPage();
    await trig.goto(`chrome-extension://${extId}/popup.html`);
    const resAts = await trig.evaluate((tabId) =>
      new Promise((resolve) => chrome.runtime.sendMessage({ type: "START_AUTOFILL", tabId, injectFirst: true }, resolve))
    , atsTabId);
    assert.equal(resAts.ok, true);
    await trig.close();
    await atsPage.bringToFront();

    await atsPage.waitForFunction(() => {
      const resume = document.getElementById("gh-resume");
      return document.getElementById("rs-country")?.value === "United States" &&
        document.getElementById("wd-deg-btn")?.textContent === "Master's" &&
        resume && resume.files && resume.files.length === 1;
    }, null, { timeout: 10000 });

    assert.equal(await atsPage.inputValue("#gh-captcha"), "");
    assert.equal(await atsPage.inputValue("#rs-dummy"), "");
    assert.equal(await atsPage.inputValue("#ashby-fn"), "Jane");
    assert.equal(await atsPage.inputValue("#gh-phone"), "555-010-2030");
    assert.equal(await atsPage.inputValue("#wd-mo"), "05");
    assert.equal(await atsPage.inputValue("#wd-yr"), "2027");
    const ashbyDropFiles = await atsPage.evaluate(() => document.getElementById("ashby-drop").files.length);
    assert.equal(ashbyDropFiles, 0, "Ashby resume parser dropzone must not be auto-populated");
    const rtSuggested = await atsPage.evaluate(() => document.getElementById("ashby-rt").classList.contains("iaf-suggested"));
    assert.equal(rtSuggested, true, "Rich-text contenteditable must receive suggestion highlight only");
    await atsPage.close();

    // Part B: Cross-origin ATS iframe detection, native permission gating, and frame isolation
    const plainPage = await context.newPage();
    await plainPage.goto("http://127.0.0.1:8765/plain.html");
    const plainTabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: "http://127.0.0.1:8765/plain.html" }))[0].id);

    const permPopup = await context.newPage();
    await permPopup.goto(`chrome-extension://${extId}/popup.html`);
    const plainDet = await permPopup.evaluate((tabId) =>
      new Promise((resolve) => chrome.runtime.sendMessage({ type: "DETECT_TAB_ATS", tabId }, resolve))
    , plainTabId);
    assert.deepEqual(plainDet.origins, []);
    await plainPage.close();

    const embedPage = await context.newPage();
    await embedPage.goto("http://127.0.0.1:8765/embed.html");
    const embedTabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: "http://127.0.0.1:8765/embed.html" }))[0].id);

    const embedDet = await permPopup.evaluate((tabId) =>
      new Promise((resolve) => chrome.runtime.sendMessage({ type: "DETECT_TAB_ATS", tabId }, resolve))
    , embedTabId);
    assert.deepEqual(embedDet.origins.sort(), ["https://boards.greenhouse.io/*", "https://jobs.lever.co/*"]);

    // Verify optional ATS origins are NOT granted upfront and native prompt cannot auto-approve without user gesture
    const permCheck = await permPopup.evaluate(async () => {
      const before = await chrome.permissions.contains({ origins: ["https://boards.greenhouse.io/*"] });
      const race = await Promise.race([
        chrome.permissions.request({ origins: ["https://boards.greenhouse.io/*"] }).then((v) => ({ resolved: v })),
        new Promise((r) => setTimeout(() => r({ pendingNativeDialog: true }), 400))
      ]);
      const after = await chrome.permissions.contains({ origins: ["https://boards.greenhouse.io/*"] });
      return { before, race, after };
    });
    assert.equal(permCheck.before, false);
    assert.equal(permCheck.race.pendingNativeDialog || permCheck.race.resolved === false, true);
    assert.equal(permCheck.after, false);

    // Verify same-origin iframe fills while cross-origin non-ATS and unpermitted frames remain isolated
    const embedStart = await permPopup.evaluate((tabId) =>
      new Promise((resolve) => chrome.runtime.sendMessage({ type: "START_AUTOFILL", tabId, injectFirst: true }, resolve))
    , embedTabId);
    assert.equal(embedStart.ok, true);
    await permPopup.close();

    const sameOriginFrame = embedPage.frame({ url: "http://127.0.0.1:8765/iframe-form.html" });
    const nonAtsCrossFrame = embedPage.frame({ url: "http://localhost:8765/iframe-form.html" });
    const blockedFrame = embedPage.frame({ url: `http://localhost:${blockedPort}/iframe-form.html` });
    await sameOriginFrame.waitForFunction(() => document.getElementById("if-fn")?.value === "Jane", null, { timeout: 10000 });
    await embedPage.waitForTimeout(300);
    assert.equal(await nonAtsCrossFrame.inputValue("#if-fn"), "", "Non-ATS cross-origin frame (even on localhost:8765) must be denied GET_RUN_PROFILE");
    assert.equal(await blockedFrame.inputValue("#if-fn"), "", "Unpermitted cross-origin iframe must not be injected or filled");

    await embedPage.close();
  } finally {
    if (context) await context.close();
    await closeServer(blockedServer);
    await closeServer(dualServer);
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(tmpFilesDir, { recursive: true, force: true });
  }
});

test("Real Chromium E2E: Learned answers popup viewer displays learned entry, deletes it, and stops suggesting/filling", async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "applypilot-e2e-qa-"));
  const tmpFilesDir = fs.mkdtempSync(path.join(os.tmpdir(), "applypilot-files-qa-"));
  const profileJsonPath = path.join(tmpFilesDir, "profile.json");

  const baseProfile = JSON.parse(fs.readFileSync(exampleProfilePath, "utf8"));
  baseProfile.custom_qa_cache = { "legacy referral source": "Old Alum Event" };
  fs.writeFileSync(profileJsonPath, JSON.stringify(baseProfile, null, 2));

  const qaFormHtml = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body>
    <form id="qa-form">
      <div class="field"><label for="fn">First name</label><input id="fn" name="first_name" /></div>
      <div class="field"><label for="hear">How did you hear about us?</label><input id="hear" required /></div>
    </form>
  </body></html>`;

  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(qaFormHtml);
  });
  await new Promise((resolve) => server.listen(8765, resolve));

  let context;
  try {
    context = await chromium.launchPersistentContext(userDataDir, {
      channel: "chromium",
      headless: true,
      args: [
        `--disable-extensions-except=${extDir}`,
        `--load-extension=${extDir}`
      ]
    });

    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent("serviceworker");
    const extId = new URL(sw.url()).host;

    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extId}/popup.html`);
    await popup.setInputFiles("#import-profile", profileJsonPath);
    await popup.waitForFunction(() => document.getElementById("profile-summary")?.textContent === "Jane Doe");

    // Verify __legacy__ appears in Learned answers section and no edit/add controls exist
    await popup.locator("#qa-cache-details summary").click();
    await popup.waitForFunction(() =>
      document.getElementById("qa-cache-list")?.textContent?.includes("__legacy__") &&
      document.getElementById("qa-cache-list")?.textContent?.includes("Old Alum Event")
    );
    const hasEditOrAdd = await popup.evaluate(() => {
      const box = document.getElementById("qa-cache-list");
      return Boolean(box?.querySelector("input, textarea, select"));
    });
    assert.equal(hasEditOrAdd, false, "Learned answers viewer must be delete-only (no edit/add inputs)");

    // Open fixture and learn a scoped answer via trusted typing
    const formPage = await context.newPage();
    await formPage.goto("http://127.0.0.1:8765/qa-fixture.html");
    const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: "http://127.0.0.1:8765/*" }))[0].id);

    await popup.evaluate((id) =>
      new Promise((resolve) => chrome.runtime.sendMessage({ type: "START_AUTOFILL", tabId: id, injectFirst: true }, resolve))
    , tabId);
    await formPage.bringToFront();
    await formPage.waitForFunction(() => document.getElementById("fn")?.value === "Jane", null, { timeout: 10000 });
    await formPage.type("#hear", "Department Seminar");
    await formPage.press("#hear", "Tab");
    await sw.evaluate(async () => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const { profile } = await chrome.storage.local.get("profile");
        if (profile?.custom_qa_cache?.["127.0.0.1|qa-fixture.html"]?.["how did you hear about us"]?.answer === "Department Seminar") {
          return;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error("Timed out waiting for trusted answer to be cached");
    });

    // Confirm popup shows the learned answer under its scope and delete it
    await popup.bringToFront();
    await popup.reload();
    await popup.locator("#qa-cache-details summary").click();
    await popup.waitForFunction(() => {
      const text = document.getElementById("qa-cache-list")?.textContent || "";
      return text.includes("127.0.0.1|qa-fixture.html") && text.includes("Department Seminar");
    });

    await popup.locator('.qa-entry-row[data-question="how did you hear about us"] button', { hasText: "Delete" }).click();
    await popup.waitForFunction(() =>
      !(document.getElementById("qa-cache-list")?.textContent || "").includes("Department Seminar")
    );

    // Confirm diagnostics stay redacted (counts only)
    await popup.locator("summary", { hasText: "Troubleshooting & Data" }).click();
    await popup.click("#btn-copy-diag");
    await popup.waitForFunction(() => Boolean(document.getElementById("diag-preview")?.textContent?.trim()));
    const diagText = await popup.textContent("#diag-preview");
    assert.equal(diagText.includes("Old Alum Event"), false, "Diagnostics must not expose Q&A answers");
    assert.equal(diagText.includes("legacy referral source"), false, "Diagnostics must not expose Q&A questions");

    // Re-run autofill on a fresh load of the same fixture: deleted answer must neither fill nor suggest
    await formPage.goto("http://127.0.0.1:8765/qa-fixture.html");
    const tabId2 = await sw.evaluate(async () => (await chrome.tabs.query({ url: "http://127.0.0.1:8765/*" }))[0].id);
    await popup.evaluate((id) =>
      new Promise((resolve) => chrome.runtime.sendMessage({ type: "START_AUTOFILL", tabId: id, injectFirst: true }, resolve))
    , tabId2);
    await formPage.bringToFront();
    await formPage.waitForFunction(() => document.getElementById("fn")?.value === "Jane", null, { timeout: 10000 });
    assert.equal(await formPage.inputValue("#hear"), "", "Deleted answer must not fill");
    const isSuggested = await formPage.evaluate(() => document.getElementById("hear")?.classList.contains("iaf-suggested"));
    assert.equal(isSuggested, false, "Deleted answer must not suggest");

    await formPage.close();
    await popup.close();
  } finally {
    if (context) await context.close();
    await closeServer(server);
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(tmpFilesDir, { recursive: true, force: true });
  }
});

test("Real Chromium E2E: #toggle-enabled pauses autofill and #toggle-bridge-enabled keeps saved token", async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "applypilot-e2e-toggles-"));
  const tmpFilesDir = fs.mkdtempSync(path.join(os.tmpdir(), "applypilot-files-toggles-"));
  const profileJsonPath = path.join(tmpFilesDir, "profile.json");

  const baseProfile = JSON.parse(fs.readFileSync(exampleProfilePath, "utf8"));
  fs.writeFileSync(profileJsonPath, JSON.stringify(baseProfile, null, 2));

  const toggleFormHtml = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body>
    <form><label for="fn">First name</label><input id="fn" name="first_name" /></form>
  </body></html>`;

  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(toggleFormHtml);
  });
  await new Promise((resolve) => server.listen(8765, resolve));

  let context;
  try {
    context = await chromium.launchPersistentContext(userDataDir, {
      channel: "chromium",
      headless: true,
      args: [
        `--disable-extensions-except=${extDir}`,
        `--load-extension=${extDir}`
      ]
    });

    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent("serviceworker");
    const extId = new URL(sw.url()).host;

    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extId}/popup.html`);
    await popup.setInputFiles("#import-profile", profileJsonPath);
    await popup.waitForFunction(() => document.getElementById("profile-summary")?.textContent === "Jane Doe");

    // Save a bridge token and enable bridge
    await popup.locator("summary", { hasText: "Optional Local Bridge Settings" }).click();
    await popup.fill("#bridge-token", "persisted-test-token-123");
    await popup.click("#btn-save-bridge");
    await popup.waitForFunction(() => document.getElementById("toggle-bridge-enabled")?.checked === true);

    // Turn bridge OFF via real checkbox click (power-switch label) -> token stays saved, Sync button disabled
    await popup.locator("label.power-switch", { has: popup.locator("#toggle-bridge-enabled") }).click();
    await popup.waitForFunction(() => document.getElementById("toggle-bridge-enabled")?.checked === false);
    const afterBridgeOff = await sw.evaluate(async () =>
      chrome.storage.local.get(["bridgeEnabled", "bridgeToken"])
    );
    assert.equal(afterBridgeOff.bridgeEnabled, false);
    assert.equal(afterBridgeOff.bridgeToken, "persisted-test-token-123", "Saved token must persist when bridge is turned off");
    assert.equal(await popup.isDisabled("#btn-sync-bridge"), true);

    // Open target page, turn ApplyPilot OFF -> #btn-autofill disabled and START_AUTOFILL does nothing
    const formPage = await context.newPage();
    await formPage.goto("http://127.0.0.1:8765/toggle-form.html");
    const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: "http://127.0.0.1:8765/*" }))[0].id);

    await popup.bringToFront();
    await popup.locator("label.power-switch", { has: popup.locator("#toggle-enabled") }).click();
    await popup.waitForFunction(() => document.getElementById("toggle-enabled")?.checked === false);
    assert.equal(await popup.isDisabled("#btn-autofill"), true);
    assert.equal(await popup.isDisabled("#btn-open-hud"), true);

    const pausedAttempt = await popup.evaluate((id) =>
      new Promise((resolve) => chrome.runtime.sendMessage({ type: "START_AUTOFILL", tabId: id, injectFirst: true }, resolve))
    , tabId);
    assert.equal(pausedAttempt.ok, false);
    await formPage.waitForTimeout(300);
    assert.equal(await formPage.inputValue("#fn"), "", "Autofill must do nothing while extension is Off");

    // Turn ApplyPilot back ON -> Autofill works
    await popup.locator("label.power-switch", { has: popup.locator("#toggle-enabled") }).click();
    await popup.waitForFunction(() => document.getElementById("toggle-enabled")?.checked === true);
    assert.equal(await popup.isDisabled("#btn-autofill"), false);

    const resumedAttempt = await popup.evaluate((id) =>
      new Promise((resolve) => chrome.runtime.sendMessage({ type: "START_AUTOFILL", tabId: id, injectFirst: true }, resolve))
    , tabId);
    assert.equal(resumedAttempt.ok, true);
    await formPage.bringToFront();
    await formPage.waitForFunction(() => document.getElementById("fn")?.value === "Jane", null, { timeout: 10000 });
    assert.equal(await formPage.inputValue("#fn"), "Jane");

    await formPage.close();
    await popup.close();
  } finally {
    if (context) await context.close();
    await closeServer(server);
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(tmpFilesDir, { recursive: true, force: true });
  }
});
