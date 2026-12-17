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
          cb?.({ ok: true, profile: activeProfile, resumeChoice: "primary", skipFilled: true });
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
  assert.equal(w.document.getElementById("agree").checked, false);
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
  const validPdfB64 = Buffer.from("%PDF-1.4\n%valid\n").toString("base64");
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

  const badPdfB64 = Buffer.from("NOT_A_PDF").toString("base64");
  const { w: wBad, run: runBad } = boot(
    `<body><form><label for="cv">Resume / CV</label><input id="cv" type="file" required></form></body>`,
    { docResponse: { ok: true, filename: "evil.pdf", base64: badPdfB64 } }
  );
  await runBad();
  assert.equal(wBad.document.getElementById("cv").files.length, 0);
  assert.ok(wBad.document.getElementById("cv").classList.contains("iaf-failed"));
});
