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
  fs.writeFileSync(validPdfPath, "%PDF-1.4\n%ApplyPilot E2E Resume\n");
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

  await new Promise((resolve) => formServer.listen(8765, "127.0.0.1", resolve));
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
    , null, { timeout: 5000 });
    await popupPage.fill("#bridge-url", "http://evil.example:8765");
    await popupPage.click("#btn-save-bridge");
    await popupPage.waitForFunction(() =>
      /127\.0\.0\.1 or localhost/i.test(document.getElementById("status-text")?.textContent || "")
    , null, { timeout: 5000 });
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
    }, null, { timeout: 5000 });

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
    assert.equal(cacheAfterSynthetic["how did you hear about us"], undefined);

    // 5. Real trusted user input (Playwright fill + Tab) MUST be cached
    await formPage.fill("#hear", "");
    await formPage.type("#hear", "Campus Job Board");
    await formPage.press("#hear", "Tab");
    await formPage.waitForTimeout(300);

    const cacheAfterTrusted = await sw.evaluate(async () => {
      const { profile } = await chrome.storage.local.get("profile");
      return profile.custom_qa_cache;
    });
    assert.equal(cacheAfterTrusted["how did you hear about us"], "Campus Job Board");
    assert.equal(cacheAfterTrusted["first name"], undefined);
    assert.equal(cacheAfterTrusted["pin code"], undefined);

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
    }, null, { timeout: 5000 });

    await formPage.close();
  } finally {
    if (context) await context.close();
    formServer.close();
    unpermittedServer.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(tmpFilesDir, { recursive: true, force: true });
  }
});
