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
    custom_qa_cache: {
      "why do you want this internship": "Because I love systems engineering."
    },
    ...overrides
  }).profile;
}

function boot(html, profileOverrides = {}) {
  const dom = new JSDOM(html, {
    runScripts: "outside-only",
    pretendToBeVisual: true,
    url: "https://jobs.example.com/apply"
  });
  const w = dom.window;
  w.__IAF_NO_LAYOUT__ = true;
  w.CSS = { escape: (s) => String(s).replace(/([^\w-])/g, "\\$1") };

  const activeProfile = makeProfile(profileOverrides);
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
  w.eval(readExt("lib/matcher.js"));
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
  <div class="field"><label for="fn">First name</label><input id="fn" name="first_name"></div>
  <div class="field"><label for="em">Email</label><input id="em" type="email" name="email"></div>
  <div class="field"><label for="ph">Phone</label><input id="ph" type="tel" value="+91"></div>
  <div class="field"><label for="pw">Password</label><input id="pw" type="password"></div>
  <div class="field"><label for="q">Search jobs</label><input id="q" type="search"></div>
  <div class="field"><label for="st">State</label><input id="st" name="state"></div>
  <div class="field"><label for="why">State why you want this role</label><textarea id="why" name="state"></textarea></div>
  <div class="field"><label for="essay">Why do you want this internship?</label><textarea id="essay"></textarea></div>
  <fieldset><legend>Will you require visa sponsorship?</legend>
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

test("fills own fields, ignores +91 tel prefix, skips sensitive/search/referee/checkbox, and keeps textareas as suggestions", async () => {
  const { w, run } = boot(FORM);
  await run();
  const v = (id) => w.document.getElementById(id).value;
  assert.equal(v("fn"), "Jane");
  assert.equal(v("em"), "jane.doe@example.edu");
  assert.equal(v("ph"), "+1 555-010-2030");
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
});

test("outlinePath reflects heading hierarchy and stops after current section", () => {
  const { w } = boot(FORM);
  const path = w.__IAF_TEST__.outlinePath(w.document.getElementById("re"));
  assert.match(path, /Referees/);
  assert.match(path, /Referee 1/);
  assert.doesNotMatch(path, /Declaration/);
});

test("repeatable education blocks pick respective entries while 2-field rows do not trigger block indexing", async () => {
  const blocks = [0, 1].map((i) => `
    <section class="edu">
      <h3>Education ${i + 1}</h3>
      <div><label for="u${i}">University</label><input id="u${i}"></div>
      <div><label for="d${i}">Degree</label><input id="d${i}"></div>
      <div><label for="g${i}">CGPA</label><input id="g${i}"></div>
    </section>
  `).join("");
  const { w, run } = boot(`<body><form><h2>Education</h2>${blocks}</form></body>`);
  await run();
  assert.equal(w.document.getElementById("u0").value, "Example Institute of Technology");
  assert.equal(w.document.getElementById("u1").value, "State University");
  assert.equal(w.document.getElementById("g1").value, "3.85");

  const { w: w2, run: run2 } = boot(`<body><form><h2>Education</h2>
    <div class="row"><label for="a">University</label><input id="a"></div>
    <div class="row"><label for="b">Major</label><input id="b"></div></form></body>`);
  await run2();
  assert.equal(w2.document.getElementById("a").value, "Example Institute of Technology");
  assert.equal(w2.document.getElementById("b").value, "Machine Learning");
});

test("passive learning works inside Shadow DOM for missing short questions", async () => {
  const { w, run, messages } = boot(`<body><div id="host"></div></body>`);
  const host = w.document.getElementById("host");
  const sr = host.attachShadow({ mode: "open" });
  sr.innerHTML = `<label for="hear">How did you hear about us?</label><input id="hear" required>`;
  await run();

  const input = sr.getElementById("hear");
  assert.ok(input.classList.contains("iaf-missing"));
  input.value = "Campus Career Fair";
  input.dispatchEvent(new w.Event("change", { bubbles: false }));

  const saveMsg = messages.find((m) => m.type === "SAVE_QA");
  assert.ok(saveMsg);
  assert.equal(saveMsg.question, "how did you hear about us");
  assert.equal(saveMsg.answer, "Campus Career Fair");
});
