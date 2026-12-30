import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
const Profile = require("../extension/lib/profile.js");

const readExt = (rel) => fs.readFileSync(fileURLToPath(new URL(`../extension/${rel}`, import.meta.url)), "utf8");
const exampleRaw = JSON.parse(fs.readFileSync(fileURLToPath(new URL("../extension/bundled/profile.example.json", import.meta.url)), "utf8"));

function makeProfile(overrides = {}) {
  return Profile.validateAndNormalizeProfile({
    ...exampleRaw,
    personal: { ...exampleRaw.personal, postal_code: "411001" },
    custom_qa_cache: {
      "why do you want this internship": "Because I love systems engineering."
    },
    ...overrides
  }).profile;
}

function boot(html, opts = {}) {
  const dom = new JSDOM(html, {
    runScripts: "outside-only",
    pretendToBeVisual: true,
    url: "https://jobs.example.com/apply"
  });
  const w = dom.window;
  w.__IAF_NO_LAYOUT__ = true;
  w.CSS = { escape: (s) => String(s).replace(/([^\w-])/g, "\\$1") };

  const activeProfile = makeProfile(opts.profileOverrides);
  const messages = [];
  let listener = null;

  w.chrome = {
    runtime: {
      id: "test-ext-id",
      lastError: null,
      sendMessage: (msg, cb) => {
        messages.push(msg);
        if (msg.type === "GET_RUN_PROFILE") {
          cb?.({
            ok: true,
            profile: activeProfile,
            resumeChoice: "primary",
            skipFilled: opts.skipFilled !== undefined ? opts.skipFilled : true,
            tickConsents: opts.tickConsents !== undefined ? opts.tickConsents : true
          });
          return;
        }
        if (msg.type === "FETCH_DOC") {
          cb?.(opts.docResponse || { ok: false, error: "Not uploaded" });
          return;
        }
        cb?.({ ok: true });
      },
      onMessage: {
        addListener: (fn) => {
          listener = fn;
        }
      }
    }
  };

  w.eval(readExt("lib/profile.js"));
  w.eval(readExt("lib/permissions.js"));
  w.eval(readExt("lib/ats_adapters.js"));
  w.eval(readExt("lib/matcher.js"));
  w.eval(readExt("lib/dom_context.js"));
  w.eval(readExt("lib/hud.js"));
  w.eval(readExt("content.js"));

  const run = async () => {
    await new Promise((res) => listener({ type: "PREPARE_RUN", runId: 1 }, {}, res));
    await new Promise((res) => listener({ type: "RUN_AUTOFILL_FRAME", runId: 1, runToken: "tok-1" }, {}, res));
  };

  return { w, run, messages };
}

const FORM = `<body><form>
  <h1>Apply</h1>
  <h2>Your Details</h2>
  <div class="field"><label for="fn">First name</label><input id="fn" name="first_name" value="AlreadyTyped"></div>
  <div class="field"><label for="em">Email</label><input id="em" type="email" name="email"></div>
  <div class="field"><label for="ph">Phone</label><input id="ph" type="tel" value="+91"></div>
  <div class="field"><label for="pin">PIN Code</label><input id="pin" name="pin_code"></div>
  <div class="field"><label for="upi">UPI PIN</label><input id="upi" name="upi_pin"></div>
  <div class="field"><label for="pw">Password</label><input id="pw" type="password"></div>
  <div class="field"><label for="q">Search jobs</label><input id="q" type="search"></div>
  <div class="field"><label for="st">State</label><input id="st" name="state"></div>
  <div class="field"><label for="why">State why you want this role</label><textarea id="why" name="state"></textarea></div>
  <div class="field"><label for="essay">Why do you want this internship?</label><textarea id="essay"></textarea></div>
  <div class="field"><label for="hear">How did you hear about us?</label><input id="hear" required></div>
  <fieldset><legend>Will you require visa sponsorship in the United States?</legend>
    <label><input type="radio" name="sp" value="y"> Yes</label>
    <label><input type="radio" name="sp" value="n"> No</label>
  </fieldset>
  <div class="field"><label for="deg">Degree</label>
    <select id="deg"><option value="">Select</option><option>Bachelor's</option><option>Master's</option></select>
  </div>
  <label><input type="checkbox" id="agree"> I agree to the terms</label>
  <h2>Referees</h2>
  <h3>Referee 1</h3>
  <div class="field"><label for="rn">Full name</label><input id="rn"></div>
  <div class="field"><label for="re">Email</label><input id="re" type="email"></div>
  <h2>Declaration</h2>
</form></body>`;

test("fills own fields, handles PIN Code vs UPI PIN, skips sensitive/referee/checkbox, and rejects synthetic change events", async () => {
  const { w, run, messages } = boot(FORM);
  await run();
  const v = (id) => w.document.getElementById(id).value;

  assert.equal(v("fn"), "AlreadyTyped");
  assert.equal(v("em"), "jane.doe@example.edu");
  assert.equal(v("ph"), "+1 555-010-2030");
  assert.equal(v("pin"), "411001");
  assert.equal(v("upi"), "");
  assert.equal(v("pw"), "");
  assert.equal(v("q"), "");
  assert.equal(v("st"), "Massachusetts");
  assert.equal(v("why"), "");
  assert.equal(v("essay"), "");
  assert.ok(w.document.getElementById("essay").classList.contains("iaf-suggested"));
  assert.equal(v("deg"), "Master's");
  assert.equal(w.document.querySelector('input[name="sp"]:checked').value, "n");
  assert.equal(w.document.getElementById("agree").checked, true);
  assert.equal(v("rn"), "");
  assert.equal(v("re"), "");

  // Register unanswered check
  const regMsg = messages.find((m) => m.type === "REGISTER_UNANSWERED");
  assert.ok(regMsg);
  assert.ok(regMsg.items.some((i) => i.question === "how did you hear about us"));

  // Synthetic change event (e.isTrusted === false in JS dispatchEvent) MUST NOT trigger SAVE_QA
  const hearEl = w.document.getElementById("hear");
  assert.ok(hearEl.classList.contains("iaf-missing"));
  hearEl.value = "Poisoned Synthetic Answer";
  hearEl.dispatchEvent(new w.Event("change", { bubbles: true }));
  assert.equal(messages.some((m) => m.type === "SAVE_QA"), false);

  // Programmatic autofill must not trigger SAVE_QA either
  assert.equal(messages.filter((m) => m.type === "SAVE_QA").length, 0);
});

test("IAFDom outlinePath and repeatable education block indexing work cleanly", async () => {
  const { w, run } = boot(`<body><form>
    <h2>Education</h2>
    ${[0, 1].map((i) => `
      <section class="edu">
        <h3>Education ${i + 1}</h3>
        <div><label for="u${i}">University</label><input id="u${i}"></div>
        <div><label for="d${i}">Degree</label><input id="d${i}"></div>
        <div><label for="g${i}">CGPA</label><input id="g${i}"></div>
      </section>
    `).join("")}
    <h2>Referees</h2><h3>Referee 1</h3><input id="ref-x" aria-label="Full name"><h2>End</h2>
  </form></body>`);
  await run();
  assert.equal(w.document.getElementById("u0").value, "Example Institute of Technology");
  assert.equal(w.document.getElementById("u1").value, "State University");
  assert.equal(w.document.getElementById("g1").value, "3.85");
  assert.equal(w.document.getElementById("ref-x").value, "");

  const path = w.IAFDom.outlinePath(w.document.getElementById("ref-x"), 1, w, w.document);
  assert.match(path, /Referees/);
  assert.match(path, /Referee 1/);
  assert.doesNotMatch(path, /End/);
});

test("PDF attachment validates signature and size and rejects invalid payloads", async () => {
  const validPdfB64 = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n").toString("base64");
  const { w: wOk, run: runOk } = boot(
    `<body><form><label for="cv">Resume / CV</label><input id="cv" type="file" required></form></body>`,
    { docResponse: { ok: true, filename: "resume.pdf", base64: validPdfB64 } }
  );
  if (!wOk.DataTransfer) {
    wOk.DataTransfer = class {
      constructor() { this._files = []; }
      get items() { return { add: (f) => { this._files.push(f); } }; }
      get files() { return this._files; }
    };
  }
  let assignedFiles = [];
  Object.defineProperty(wOk.document.getElementById("cv"), "files", {
    configurable: true,
    get: () => assignedFiles,
    set: (v) => { assignedFiles = v; }
  });
  await runOk();
  assert.equal(wOk.document.getElementById("cv").files.length, 1);
  assert.equal(wOk.document.getElementById("cv").files[0].name, "resume.pdf");
  assert.ok(wOk.document.getElementById("cv").classList.contains("iaf-filled"));

  const badPdfB64 = Buffer.from("NOT_A_PDF_BLOB_DATA").toString("base64");
  const { w: wBad, run: runBad } = boot(
    `<body><form><label for="cv">Resume / CV</label><input id="cv" type="file" required></form></body>`,
    { docResponse: { ok: true, filename: "evil.pdf", base64: badPdfB64 } }
  );
  await runBad();
  assert.equal(wBad.document.getElementById("cv").files.length, 0);
  assert.ok(wBad.document.getElementById("cv").classList.contains("iaf-failed"));

  const truncPdfB64 = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n").toString("base64");
  const { w: wTrunc, run: runTrunc } = boot(
    `<body><form><label for="cv">Resume / CV</label><input id="cv" type="file" required></form></body>`,
    { docResponse: { ok: true, filename: "trunc.pdf", base64: truncPdfB64 } }
  );
  await runTrunc();
  assert.equal(wTrunc.document.getElementById("cv").files.length, 0);
  assert.ok(wTrunc.document.getElementById("cv").classList.contains("iaf-failed"));
});

test("ATS adapter handling: Greenhouse React-Select/reCAPTCHA, Ashby dropzone/rich-text, Workday split dates, and split phone", async () => {
  const { w, run, messages } = boot(`<body><form>
    <div class="grecaptcha-badge">
      <textarea id="g-recaptcha-response-1" name="g-recaptcha-response" style="display:block"></textarea>
    </div>
    <div class="ashby-application-form-autofill-input-root">
      <label for="ashby-auto">Autofill from resume</label>
      <input id="ashby-auto" type="file" />
    </div>
    <div class="ashby-application-form-field-entry">
      <label class="_label_123">First name</label>
      <input id="ashby-fn" />
    </div>
    <div class="select-shell">
      <label for="gh-country">Country</label>
      <input id="gh-country" role="combobox" aria-autocomplete="list" />
      <input id="gh-dummy" tabindex="-1" />
    </div>
    <div data-automation-id="formField-gradMonth">
      <label for="wd-gm">Graduation Month</label>
      <input id="wd-gm" />
    </div>
    <div data-automation-id="formField-gradYear">
      <label for="wd-gy">Graduation Year</label>
      <input id="wd-gy" />
    </div>
    <div class="phone-wrap">
      <input id="ph-cc" autocomplete="tel-country-code" aria-label="Country calling code" />
      <input id="ph-num" autocomplete="tel-national" aria-label="Phone number" />
    </div>
    <div class="ashby-application-form-field-entry">
      <label>Why do you want this internship?</label>
      <div id="rt-essay" contenteditable="true" role="textbox"></div>
    </div>
    <div class="field"><label for="already">Last name</label><input id="already" value="KeepMe" /></div>
    <div class="field"><label for="fail-pin">UPI PIN</label><input id="fail-pin" /></div>
    <div class="field"><label for="hear">How did you hear about us?</label><input id="hear" /></div>
  </form></body>`);

  await run();

  // CAPTCHA textarea & dummy React-Select input must stay untouched and NOT registered as unanswered
  assert.equal(w.document.getElementById("g-recaptcha-response-1").value, "");
  assert.equal(w.document.getElementById("gh-dummy").value, "");
  const regMsg = messages.find((m) => m.type === "REGISTER_UNANSWERED");
  assert.ok(regMsg);
  assert.equal(regMsg.items.some((i) => /recaptcha/i.test(i.question)), false);
  assert.equal(regMsg.items.some((i) => /how did you hear/i.test(i.question)), true);

  // Ashby autofill dropzone skipped; actual field entry & rich-text suggestion handled
  assert.equal(w.document.getElementById("ashby-auto").classList.contains("iaf-filled"), false);
  assert.equal(w.document.getElementById("ashby-fn").value, "Jane");
  assert.ok(w.document.getElementById("rt-essay").classList.contains("iaf-suggested"));
  assert.equal(w.document.getElementById("rt-essay").textContent, "");

  // Split Graduation Month/Year & Split phone dial code vs national number
  assert.equal(w.document.getElementById("wd-gm").value, "05");
  assert.equal(w.document.getElementById("wd-gy").value, "2027");
  assert.equal(w.document.getElementById("ph-cc").value, "+1");
  assert.equal(w.document.getElementById("ph-num").value, "555-010-2030");

  // Already populated field is preserved; HUD renders detailed breakdown
  assert.equal(w.document.getElementById("already").value, "KeepMe");
  const hud = w.document.getElementById("iaf-hud-host");
  assert.ok(hud);
});

test("expected salary is not auto-filled during a full Autofill Current Page run", async () => {
  const { w, run, messages } = boot(
    `<body><form>
      <div class="field"><label for="sal-txt">Expected Salary</label><input id="sal-txt" type="text" /></div>
      <div class="field"><label for="sal-num">Desired Salary</label><input id="sal-num" type="number" /></div>
    </form></body>`,
    {
      profileOverrides: {
        work_authorization: {
          ...exampleRaw.work_authorization,
          salary_expectation: "120000"
        }
      }
    }
  );

  await run();

  assert.equal(w.document.getElementById("sal-txt").value, "");
  assert.equal(w.document.getElementById("sal-num").value, "");
  assert.ok(w.document.getElementById("sal-txt").classList.contains("iaf-suggested"));
  assert.ok(w.document.getElementById("sal-num").classList.contains("iaf-suggested"));
  assert.equal(messages.some((m) => m.type === "SAVE_QA"), false);
  assert.equal(messages.some((m) => m.type === "REGISTER_UNANSWERED"), false);
});

test("HUD suggestion label shows which profile country a generic work-auth suggestion is based on", async () => {
  const dom = new JSDOM(`<body><form>
    <fieldset>
      <legend>Are you legally authorized to work?</legend>
      <label><input type="radio" name="wa" value="Yes" /> Yes</label>
      <label><input type="radio" name="wa" value="No" /> No</label>
    </fieldset>
  </form></body>`, {
    runScripts: "outside-only",
    pretendToBeVisual: true,
    url: "https://jobs.example.com/apply"
  });
  const w = dom.window;
  w.__IAF_NO_LAYOUT__ = true;
  w.CSS = { escape: (s) => String(s).replace(/([^\w-])/g, "\\$1") };

  // Capture the closed shadow root inside test harness only so we can assert rendered HUD text
  let capturedShadow = null;
  const origAttach = w.HTMLElement.prototype.attachShadow;
  w.HTMLElement.prototype.attachShadow = function (init) {
    const sr = origAttach.call(this, init);
    if (this.id === "iaf-hud-host") capturedShadow = sr;
    return sr;
  };

  const inProf = Profile.validateAndNormalizeProfile({
    ...exampleRaw,
    personal: { ...exampleRaw.personal, country: "India", country_code: "IN" },
    work_authorization: {
      by_country: { IN: { authorized_to_work: true, requires_sponsorship: false } }
    }
  }).profile;

  let listener = null;
  w.chrome = {
    runtime: {
      id: "test-ext-id",
      lastError: null,
      sendMessage: (msg, cb) => {
        if (msg.type === "GET_RUN_PROFILE") {
          cb?.({ ok: true, profile: inProf, resumeChoice: "primary", skipFilled: true });
          return;
        }
        cb?.({ ok: true });
      },
      onMessage: { addListener: (fn) => { listener = fn; } }
    }
  };

  w.eval(readExt("lib/profile.js"));
  w.eval(readExt("lib/permissions.js"));
  w.eval(readExt("lib/ats_adapters.js"));
  w.eval(readExt("lib/matcher.js"));
  w.eval(readExt("lib/dom_context.js"));
  w.eval(readExt("lib/hud.js"));
  w.eval(readExt("content.js"));

  await new Promise((res) => listener({ type: "PREPARE_RUN", runId: 1 }, {}, res));
  await new Promise((res) => listener({ type: "RUN_AUTOFILL_FRAME", runId: 1, runToken: "tok-wa" }, {}, res));

  assert.ok(capturedShadow, "HUD shadow root should be mounted");
  const labelText = capturedShadow.querySelector(".qa-label.suggest")?.textContent || "";
  assert.match(labelText, /Based on profile country: IN/);
  assert.equal(w.document.querySelector('input[name="wa"]:checked'), null, "Generic work-auth must remain unchecked");
});

test("HUD displays local DataTransfer notice warning user to verify the site shows the attached PDF", async () => {
  const validPdfB64 = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n").toString("base64");
  const dom = new JSDOM(`<body><form><label for="cv">Resume / CV</label><input id="cv" type="file" required></form></body>`, {
    runScripts: "outside-only",
    pretendToBeVisual: true,
    url: "https://jobs.example.com/apply"
  });
  const w = dom.window;
  w.__IAF_NO_LAYOUT__ = true;
  w.CSS = { escape: (s) => String(s).replace(/([^\w-])/g, "\\$1") };

  let capturedShadow = null;
  const origAttach = w.HTMLElement.prototype.attachShadow;
  w.HTMLElement.prototype.attachShadow = function (init) {
    const sr = origAttach.call(this, init);
    if (this.id === "iaf-hud-host") capturedShadow = sr;
    return sr;
  };
  if (!w.DataTransfer) {
    w.DataTransfer = class {
      constructor() { this._files = []; }
      get items() { return { add: (f) => { this._files.push(f); } }; }
      get files() { return this._files; }
    };
  }
  let assignedFiles = [];
  Object.defineProperty(w.document.getElementById("cv"), "files", {
    configurable: true,
    get: () => assignedFiles,
    set: (v) => { assignedFiles = v; }
  });

  const activeProfile = makeProfile();
  let listener = null;
  w.chrome = {
    runtime: {
      id: "test-ext-id",
      lastError: null,
      sendMessage: (msg, cb) => {
        if (msg.type === "GET_RUN_PROFILE") {
          cb?.({
            ok: true,
            profile: activeProfile,
            resumeChoice: "primary",
            skipFilled: true,
            tickConsents: true
          });
          return;
        }
        if (msg.type === "FETCH_DOC") {
          cb?.({ ok: true, filename: "resume.pdf", base64: validPdfB64 });
          return;
        }
        cb?.({ ok: true });
      },
      onMessage: { addListener: (fn) => { listener = fn; } }
    }
  };

  w.eval(readExt("lib/profile.js"));
  w.eval(readExt("lib/permissions.js"));
  w.eval(readExt("lib/ats_adapters.js"));
  w.eval(readExt("lib/matcher.js"));
  w.eval(readExt("lib/dom_context.js"));
  w.eval(readExt("lib/hud.js"));
  w.eval(readExt("content.js"));

  await new Promise((res) => listener({ type: "PREPARE_RUN", runId: 1 }, {}, res));
  await new Promise((res) => listener({ type: "RUN_AUTOFILL_FRAME", runId: 1, runToken: "tok-pdf" }, {}, res));

  const noteEl = capturedShadow?.getElementById("iaf-attach-note");
  assert.ok(noteEl?.classList.contains("visible"), "Attach note should be visible after DataTransfer attach");
  assert.match(noteEl.textContent, /does not prove upload/i);
  assert.match(noteEl.textContent, /check that the site actually shows the file/i);
});

test("routine consent checkboxes: ticks allowed only, lists in HUD, respects toggle off, never unticks or re-ticks user-unticked", async () => {
  const html = `<body><form>
    <label><input type="checkbox" id="c-priv"> I acknowledge the Privacy Policy</label>
    <label><input type="checkbox" id="c-terms"> I accept the Terms and Conditions</label>
    <label><input type="checkbox" id="c-acc"> I certify that the information I provided is true and accurate</label>
    <label><input type="checkbox" id="c-mkt"> I agree to receive marketing emails</label>
    <label><input type="checkbox" id="c-bg"> I authorize a background check</label>
    <label><input type="checkbox" id="c-bundle"> I accept the Privacy Policy and agree to receive marketing emails</label>
    <label><input type="checkbox" id="c-pre" checked> Already checked opt-in</label>
  </form></body>`;

  const dom = new JSDOM(html, { runScripts: "outside-only", pretendToBeVisual: true, url: "https://jobs.example.com/apply" });
  const w = dom.window;
  w.__IAF_NO_LAYOUT__ = true;
  w.CSS = { escape: (s) => String(s).replace(/([^\w-])/g, "\\$1") };

  let capturedShadow = null;
  const origAttach = w.HTMLElement.prototype.attachShadow;
  w.HTMLElement.prototype.attachShadow = function (init) {
    const sr = origAttach.call(this, init);
    if (this.id === "iaf-hud-host") capturedShadow = sr;
    return sr;
  };

  let listener = null;
  const activeProfile = makeProfile();
  w.chrome = {
    runtime: {
      id: "test-ext-id",
      lastError: null,
      sendMessage: (msg, cb) => {
        if (msg.type === "GET_RUN_PROFILE") {
          cb?.({ ok: true, profile: activeProfile, resumeChoice: "primary", skipFilled: false, tickConsents: true });
          return;
        }
        cb?.({ ok: true });
      },
      onMessage: { addListener: (fn) => { listener = fn; } }
    }
  };

  w.eval(readExt("lib/profile.js"));
  w.eval(readExt("lib/permissions.js"));
  w.eval(readExt("lib/ats_adapters.js"));
  w.eval(readExt("lib/matcher.js"));
  w.eval(readExt("lib/dom_context.js"));
  w.eval(readExt("lib/hud.js"));
  w.eval(readExt("content.js"));

  const runOnce = async (id) => {
    await new Promise((res) => listener({ type: "PREPARE_RUN", runId: id }, {}, res));
    await new Promise((res) => listener({ type: "RUN_AUTOFILL_FRAME", runId: id, runToken: `tok-${id}` }, {}, res));
  };

  await runOnce(1);
  assert.equal(w.document.getElementById("c-priv").checked, true);
  assert.equal(w.document.getElementById("c-terms").checked, true);
  assert.equal(w.document.getElementById("c-acc").checked, true);
  assert.equal(w.document.getElementById("c-mkt").checked, false);
  assert.equal(w.document.getElementById("c-bg").checked, false);
  assert.equal(w.document.getElementById("c-bundle").checked, false);
  assert.equal(w.document.getElementById("c-pre").checked, true, "Already-checked box must never be unticked");

  const consentText = capturedShadow?.getElementById("iaf-consents")?.textContent || "";
  assert.match(consentText, /Consent boxes ticked \(3\)/);
  assert.match(consentText, /Privacy Policy/);
  assert.match(consentText, /Terms and Conditions/);
  assert.match(consentText, /true and accurate/);

  // User manually unticks a box -> next run MUST NOT re-tick it
  const priv = w.document.getElementById("c-priv");
  priv.checked = false;
  priv.dataset.iafUserEdited = "1";
  await runOnce(2);
  assert.equal(priv.checked, false, "User-unticked consent box must never be re-ticked");

  // Dynamically added consent checkbox must NOT be auto-ticked by MutationObserver without user gesture
  const dynLabel = w.document.createElement("label");
  dynLabel.innerHTML = '<input type="checkbox" id="c-dyn"> I accept the Terms and Conditions';
  w.document.querySelector("form").appendChild(dynLabel);
  await new Promise((r) => setTimeout(r, 380));
  assert.equal(w.document.getElementById("c-dyn").checked, false, "Auto-watch must never tick checkboxes");

  // Toggle OFF ticks nothing on a fresh run
  const { w: wOff, run: runOff } = boot(html, { tickConsents: false });
  await runOff();
  assert.equal(wOff.document.getElementById("c-priv").checked, false);
  assert.equal(wOff.document.getElementById("c-terms").checked, false);
  assert.equal(wOff.document.getElementById("c-acc").checked, false);
  assert.equal(wOff.document.getElementById("c-pre").checked, true);
});
