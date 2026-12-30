import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const readExt = (rel) => fs.readFileSync(fileURLToPath(new URL(`../extension/${rel}`, import.meta.url)), "utf8");
const exampleRaw = JSON.parse(fs.readFileSync(fileURLToPath(new URL("../extension/bundled/profile.example.json", import.meta.url)), "utf8"));

function createBgHarness() {
  const storage = {
    profile: { ...exampleRaw, custom_qa_cache: {} },
    resumeChoice: "primary",
    skipFilled: true
  };
  let onMessageFn = null;
  const sentToTab = [];
  const execCalls = [];
  let clearDocsCalled = false;

  const context = {
    console,
    URL,
    Headers,
    AbortSignal: { timeout: () => undefined },
    TextEncoder,
    TextDecoder,
    crypto: globalThis.crypto,
    setTimeout,
    clearTimeout,
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    fetch: async () => { throw new Error("network disabled in unit test"); },
    importScripts: (...files) => {
      for (const f of files) {
        if (f === "lib/db.js") continue;
        vm.runInContext(readExt(f), context);
      }
    },
    IAFDb: {
      migrateLegacyDocs: async () => ({ status: "completed" }),
      getDoc: async () => null,
      clearAllDocs: async () => { clearDocsCalled = true; }
    },
    chrome: {
      runtime: {
        id: "ext-test-id",
        getURL: (p) => `chrome-extension://ext-test-id/${p}`,
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} },
        onMessage: { addListener: (fn) => { onMessageFn = fn; } }
      },
      tabs: {
        onRemoved: { addListener: () => {} },
        onUpdated: { addListener: () => {} },
        sendMessage: async (tabId, msg, opts) => {
          sentToTab.push({ tabId, msg, opts });
          return { ok: true };
        }
      },
      scripting: {
        insertCSS: async () => {},
        executeScript: async (args) => {
          execCalls.push(args);
          if (typeof args?.func === "function") return [{ frameId: 0, result: ["https://boards.greenhouse.io/*"] }];
          return [];
        }
      },
      permissions: {
        contains: async ({ origins }) => Array.isArray(origins) && origins.includes("https://company.example/*")
      },
      storage: {
        local: {
          get: async (keys) => {
            if (typeof keys === "string") return { [keys]: storage[keys] };
            const out = {};
            for (const k of keys) if (k in storage) out[k] = storage[k];
            return out;
          },
          set: async (obj) => Object.assign(storage, obj),
          clear: async () => { for (const k of Object.keys(storage)) delete storage[k]; }
        }
      }
    }
  };
  context.globalThis = context;
  context.self = context;
  vm.createContext(context);
  vm.runInContext(readExt("background.js"), context);

  const call = (msg, sender) =>
    new Promise((resolve) => {
      const ret = onMessageFn(msg, sender, resolve);
      if (ret === false) resolve({ rejectedByListener: true });
    });

  return { call, storage, sentToTab, execCalls, setFetch: (fn) => { context.fetch = fn; }, isClearDocsCalled: () => clearDocsCalled };
}

test("background rejects unauthorized frames, expired/invalid runTokens, unrelated fields, and replays", async () => {
  const { call, storage, sentToTab } = createBgHarness();

  // Start autofill from top frame of tab 42
  const topSender = { id: "ext-test-id", tab: { id: 42, url: "https://company.example/apply" }, frameId: 0, origin: "https://company.example" };
  const startRes = await call({ type: "START_AUTOFILL", tabId: 42, injectFirst: false }, topSender);
  assert.equal(startRes.ok, true);

  const runMsg = sentToTab.find((m) => m.msg.type === "RUN_AUTOFILL_FRAME")?.msg;
  assert.ok(runMsg?.runToken);

  // 1. Unauthorized third-party ad/tracker iframe must be rejected
  const evilSender = { id: "ext-test-id", tab: { id: 42, url: "https://company.example/apply" }, frameId: 5, origin: "https://ads.evil.example" };
  const evilProf = await call({ type: "GET_RUN_PROFILE", runToken: runMsg.runToken }, evilSender);
  assert.equal(evilProf.ok, false);

  // 2. Different extension ID must be rejected
  const foreignRes = await call({ type: "GET_RUN_PROFILE", runToken: runMsg.runToken }, { ...topSender, id: "other-ext" });
  assert.equal(foreignRes.rejectedByListener, true);

  // 3. Invalid or wrong-tab runToken must be rejected
  const wrongTok = await call({ type: "GET_RUN_PROFILE", runToken: "bad-token" }, topSender);
  assert.equal(wrongTok.ok, false);
  const wrongTab = await call({ type: "GET_RUN_PROFILE", runToken: runMsg.runToken }, { ...topSender, tab: { id: 99, url: "https://company.example/apply" } });
  assert.equal(wrongTab.ok, false);

  // 4. Register legitimate unanswered field during active run
  const regRes = await call({
    type: "REGISTER_UNANSWERED",
    runToken: runMsg.runToken,
    frameToken: "ft-top",
    items: [
      { elId: "el-1", question: "how did you hear about us" },
      { elId: "el-2", question: "upi pin" }
    ]
  }, topSender);
  assert.equal(regRes.ok, true);
  assert.equal(regRes.count, 1); // "upi pin" filtered out!

  // 5. Unrelated SAVE_QA (not registered) is rejected
  const unrelatedSave = await call({
    type: "SAVE_QA",
    runToken: runMsg.runToken,
    frameToken: "ft-top",
    elId: "el-999",
    question: "arbitrary question",
    answer: "poison"
  }, topSender);
  assert.equal(unrelatedSave.ok, false);

  // 6. SAVE_QA from unauthorized frame is rejected even with valid runToken
  const evilSave = await call({
    type: "SAVE_QA",
    runToken: runMsg.runToken,
    frameToken: "ft-top",
    elId: "el-1",
    question: "how did you hear about us",
    answer: "poison"
  }, evilSender);
  assert.equal(evilSave.ok, false);

  // 7. Legitimate SAVE_QA succeeds once under sender-derived scope
  const okSave = await call({
    type: "SAVE_QA",
    runToken: runMsg.runToken,
    frameToken: "ft-top",
    elId: "el-1",
    question: "how did you hear about us",
    answer: "University Board"
  }, topSender);
  assert.equal(okSave.ok, true);
  assert.equal(storage.profile.custom_qa_cache["company.example|apply"]["how did you hear about us"].answer, "University Board");

  // 8. Replayed SAVE_QA for the same elId is rejected
  const replaySave = await call({
    type: "SAVE_QA",
    runToken: runMsg.runToken,
    frameToken: "ft-top",
    elId: "el-1",
    question: "how did you hear about us",
    answer: "Poisoned Replay"
  }, topSender);
  assert.equal(replaySave.ok, false);
  assert.equal(storage.profile.custom_qa_cache["company.example|apply"]["how did you hear about us"].answer, "University Board");

  // 9. Remote bridgeUrl in storage is rejected by BRIDGE_HEALTH (and content script cannot call BRIDGE_HEALTH)
  storage.bridgeUrl = "https://attacker.example";
  storage.bridgeToken = "tok";
  const webBridgeCheck = await call({ type: "BRIDGE_HEALTH" }, topSender);
  assert.equal(webBridgeCheck.ok, false);
  const popupBridgeSender = { id: "ext-test-id", url: "chrome-extension://ext-test-id/popup.html" };
  const bridgeCheck = await call({ type: "BRIDGE_HEALTH" }, popupBridgeSender);
  assert.equal(bridgeCheck.online, false);
  assert.equal(bridgeCheck.reason, "invalid_url");

  // 10. Webpage content scripts cannot invoke privileged popup-only handlers (IMPORT_PROFILE, OPEN_HUD)
  const webImport = await call({ type: "IMPORT_PROFILE", rawProfile: {} }, { ...topSender, url: "https://company.example/apply" });
  assert.equal(webImport.ok, false);
  const popupImport = await call({ type: "IMPORT_PROFILE", rawProfile: { personal: { full_name: "Ada" } } }, {
    id: "ext-test-id",
    url: "chrome-extension://ext-test-id/popup.html"
  });
  assert.equal(popupImport.ok, true);
});

test("background DETECT_TAB_ATS uses frame 0 only, guards oversized PDF/non-object bridge responses, and clears data", async () => {
  const harness = createBgHarness();
  const popupSender = { id: "ext-test-id", url: "chrome-extension://ext-test-id/popup.html" };

  // DETECT_TAB_ATS inspects top frame only (never allFrames) without injecting content.js
  const det = await harness.call({ type: "DETECT_TAB_ATS", tabId: 42 }, popupSender);
  assert.equal(det.ok, true);
  assert.deepEqual(det.origins, ["https://boards.greenhouse.io/*"]);
  assert.equal(harness.execCalls.length > 0, true);
  assert.equal(
    harness.execCalls.every((c) => c.target?.frameIds?.length === 1 && c.target.frameIds[0] === 0 && !c.files?.includes("content.js")),
    true
  );

  // Oversized Content-Length bridge document fetch is rejected before arrayBuffer buffering
  harness.storage.bridgeUrl = "http://127.0.0.1:8765";
  harness.storage.bridgeToken = "tok";
  let arrayBufferCalled = false;
  harness.setFetch(async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ "content-length": String(9 * 1024 * 1024) }),
    arrayBuffer: async () => { arrayBufferCalled = true; return new ArrayBuffer(0); }
  }));

  const topSender = { id: "ext-test-id", tab: { id: 42, url: "https://company.example/apply" }, frameId: 0, origin: "https://company.example" };
  const startRes = await harness.call({ type: "START_AUTOFILL", tabId: 42, injectFirst: false }, topSender);
  assert.equal(startRes.ok, true);
  const runToken = harness.sentToTab.find((m) => m.msg.type === "RUN_AUTOFILL_FRAME").msg.runToken;
  const docRes = await harness.call({ type: "FETCH_DOC", docKey: "resume_primary", runToken }, topSender);
  assert.equal(docRes.ok, false);
  assert.match(docRes.error, /8 MB/);
  assert.equal(arrayBufferCalled, false);

  // SYNC_BRIDGE_PROFILE rejects array JSON from bridge
  harness.setFetch(async () => ({ ok: true, status: 200, json: async () => ["not", "an", "object"] }));
  const syncRes = await harness.call({ type: "SYNC_BRIDGE_PROFILE" }, popupSender);
  assert.equal(syncRes.ok, false);

  // Web page cannot invoke CLEAR_ALL_DATA; extension page can
  const webClear = await harness.call({ type: "CLEAR_ALL_DATA" }, topSender);
  assert.equal(webClear.ok, false);
  assert.equal(harness.isClearDocsCalled(), false);
  const popupClear = await harness.call({ type: "CLEAR_ALL_DATA" }, popupSender);
  assert.equal(popupClear.ok, true);
  assert.equal(harness.isClearDocsCalled(), true);
});

test("background SAVE_QA derives scopeKey from sender URL, ignores spoofed payload scope, and CLEAR_ALL_DATA wipes cache", async () => {
  const harness = createBgHarness();
  const topSender = {
    id: "ext-test-id",
    tab: { id: 77, url: "https://boards.greenhouse.io/Anthropic/jobs/555" },
    frameId: 0,
    origin: "https://boards.greenhouse.io",
    url: "https://boards.greenhouse.io/Anthropic/jobs/555"
  };

  await harness.call({ type: "START_AUTOFILL", tabId: 77, injectFirst: false }, topSender);
  const runToken = harness.sentToTab.find((m) => m.tabId === 77 && m.msg.type === "RUN_AUTOFILL_FRAME").msg.runToken;

  await harness.call({
    type: "REGISTER_UNANSWERED",
    runToken,
    frameToken: "ft-scope",
    items: [{ elId: "q-1", question: "how did you hear about us" }]
  }, topSender);

  // Spoofed scopeKey / pageScope / url in message payload must be ignored
  const saveRes = await harness.call({
    type: "SAVE_QA",
    runToken,
    frameToken: "ft-scope",
    elId: "q-1",
    question: "how did you hear about us",
    answer: "Engineering blog",
    scopeKey: "attacker.example|spoofed",
    pageScope: "other.example|fake",
    url: "https://other.example/fake"
  }, topSender);

  assert.equal(saveRes.ok, true);
  const cache = harness.storage.profile.custom_qa_cache;
  assert.equal(cache["attacker.example|spoofed"], undefined);
  assert.equal(cache["other.example|fake"], undefined);
  assert.equal(cache["boards.greenhouse.io|anthropic"]["how did you hear about us"].answer, "Engineering blog");
  assert.equal(typeof cache["boards.greenhouse.io|anthropic"]["how did you hear about us"].savedAt, "number");

  const popupSender = { id: "ext-test-id", url: "chrome-extension://ext-test-id/popup.html" };
  const clearRes = await harness.call({ type: "CLEAR_ALL_DATA" }, popupSender);
  assert.equal(clearRes.ok, true);
  assert.equal(harness.storage.profile, undefined);
});

test("background sub-frame scopeKey comes solely from sub-frame sender.url at registration/save and ignores spoofed fields", async () => {
  const harness = createBgHarness();
  const topSender = {
    id: "ext-test-id",
    tab: { id: 105, url: "https://company.example/careers/engineer" },
    frameId: 0,
    origin: "https://company.example",
    url: "https://company.example/careers/engineer"
  };
  const subSender = {
    id: "ext-test-id",
    tab: { id: 105, url: "https://company.example/careers/engineer" },
    frameId: 7,
    origin: "https://boards.greenhouse.io",
    url: "https://boards.greenhouse.io/embed/job_app?for=Acme&gh_jid=42&token=secret"
  };

  await harness.call({ type: "START_AUTOFILL", tabId: 105, injectFirst: false }, topSender);
  const runToken = harness.sentToTab.find((m) => m.tabId === 105 && m.msg.type === "RUN_AUTOFILL_FRAME").msg.runToken;

  // Sub-frame registration includes spoofed scope fields — all must be ignored
  const regRes = await harness.call({
    type: "REGISTER_UNANSWERED",
    runToken,
    frameToken: "ft-sub",
    scopeKey: "attacker.example|spoof-reg",
    pageScope: "attacker.example|spoof-reg",
    url: "https://attacker.example/spoof-reg",
    items: [
      { elId: "sub-1", question: "how did you hear about us", scopeKey: "attacker.example|spoof-item" },
      { elId: "sub-2", question: "favorite open source tool", scopeKey: "attacker.example|spoof-item" }
    ]
  }, subSender);
  assert.equal(regRes.ok, true);
  assert.equal(regRes.count, 2);

  // Path 1: Direct sub-frame SAVE_QA (passive learning) with spoofed scope fields
  const directSave = await harness.call({
    type: "SAVE_QA",
    runToken,
    frameToken: "ft-sub",
    elId: "sub-1",
    question: "how did you hear about us",
    answer: "Subframe Direct",
    scopeKey: "attacker.example|spoof-save",
    pageScope: "attacker.example|spoof-save",
    url: "https://attacker.example/spoof-save"
  }, subSender);
  assert.equal(directSave.ok, true);
  assert.equal(directSave.scopeKey, "boards.greenhouse.io|embed:acme");

  // Path 2: Top-frame HUD SAVE_QA relaying a sub-frame item with spoofed scope fields
  const hudSave = await harness.call({
    type: "SAVE_QA",
    runToken,
    frameToken: "ft-sub",
    elId: "sub-2",
    question: "favorite open source tool",
    answer: "Subframe HUD",
    scopeKey: "attacker.example|spoof-hud",
    pageScope: "attacker.example|spoof-hud",
    url: "https://attacker.example/spoof-hud"
  }, topSender);
  assert.equal(hudSave.ok, true);
  assert.equal(hudSave.scopeKey, "boards.greenhouse.io|embed:acme");

  const cache = harness.storage.profile.custom_qa_cache;
  assert.equal(cache["attacker.example|spoof-reg"], undefined);
  assert.equal(cache["attacker.example|spoof-item"], undefined);
  assert.equal(cache["attacker.example|spoof-save"], undefined);
  assert.equal(cache["attacker.example|spoof-hud"], undefined);
  assert.equal(cache["company.example|careers"], undefined);
  assert.equal(cache["boards.greenhouse.io|embed:acme"]["how did you hear about us"].answer, "Subframe Direct");
  assert.equal(cache["boards.greenhouse.io|embed:acme"]["favorite open source tool"].answer, "Subframe HUD");
});

test("background SET_ENABLED pauses extension, clears active run tokens, and rejects triggers while paused", async () => {
  const harness = createBgHarness();
  const popupSender = { id: "ext-test-id", url: "chrome-extension://ext-test-id/popup.html" };
  const topSender = {
    id: "ext-test-id",
    tab: { id: 88, url: "https://boards.greenhouse.io/acme/jobs/1" },
    frameId: 0,
    origin: "https://boards.greenhouse.io",
    url: "https://boards.greenhouse.io/acme/jobs/1"
  };

  // Web page cannot flip the master pause toggle
  const webPause = await harness.call({ type: "SET_ENABLED", enabled: false }, topSender);
  assert.equal(webPause.ok, false);

  // Start a run, then pause -> active run token must be cleared and actions blocked
  const started = await harness.call({ type: "START_AUTOFILL", tabId: 88, injectFirst: false }, topSender);
  assert.equal(started.ok, true);
  const runToken = harness.sentToTab.find((m) => m.tabId === 88 && m.msg.type === "RUN_AUTOFILL_FRAME").msg.runToken;

  const paused = await harness.call({ type: "SET_ENABLED", enabled: false }, popupSender);
  assert.equal(paused.ok, true);
  assert.equal(harness.storage.enabled, false);

  assert.equal((await harness.call({ type: "OPEN_HUD", tabId: 88 }, popupSender)).ok, false);
  assert.equal((await harness.call({ type: "START_AUTOFILL", tabId: 88, injectFirst: false }, popupSender)).ok, false);
  assert.equal((await harness.call({ type: "GET_RUN_PROFILE", runToken }, topSender)).ok, false);

  // Re-enabling allows new runs, while the old pre-pause token remains revoked
  const resumed = await harness.call({ type: "SET_ENABLED", enabled: true }, popupSender);
  assert.equal(resumed.ok, true);
  assert.equal((await harness.call({ type: "GET_RUN_PROFILE", runToken }, topSender)).ok, false);
  assert.equal((await harness.call({ type: "START_AUTOFILL", tabId: 88, injectFirst: false }, popupSender)).ok, true);
});

test("background SET_BRIDGE_ENABLED blocks bridge health, sync, and doc fetches even when token is saved", async () => {
  const harness = createBgHarness();
  const popupSender = { id: "ext-test-id", url: "chrome-extension://ext-test-id/popup.html" };
  const topSender = {
    id: "ext-test-id",
    tab: { id: 91, url: "https://boards.greenhouse.io/acme/jobs/2" },
    frameId: 0,
    origin: "https://boards.greenhouse.io",
    url: "https://boards.greenhouse.io/acme/jobs/2"
  };

  harness.storage.bridgeUrl = "http://127.0.0.1:8765";
  harness.storage.bridgeToken = "saved-secret-token";
  const fetchedUrls = [];
  harness.setFetch(async (url) => {
    fetchedUrls.push(String(url));
    return { ok: true, status: 200, json: async () => ({ personal: { full_name: "Synced User" } }) };
  });

  // Web page cannot flip the bridge toggle
  const webAttempt = await harness.call({ type: "SET_BRIDGE_ENABLED", enabled: false }, topSender);
  assert.equal(webAttempt.ok, false);

  // Turning bridge off keeps token but blocks BRIDGE_HEALTH, SYNC_BRIDGE_PROFILE, and FETCH_DOC bridge calls
  const offRes = await harness.call({ type: "SET_BRIDGE_ENABLED", enabled: false }, popupSender);
  assert.equal(offRes.ok, true);
  assert.equal(harness.storage.bridgeToken, "saved-secret-token");

  const healthOff = await harness.call({ type: "BRIDGE_HEALTH" }, popupSender);
  assert.equal(healthOff.online, false);
  assert.equal(healthOff.reason, "disabled");

  const syncOff = await harness.call({ type: "SYNC_BRIDGE_PROFILE" }, popupSender);
  assert.equal(syncOff.ok, false);
  assert.match(syncOff.error, /turned off/i);

  await harness.call({ type: "START_AUTOFILL", tabId: 91, injectFirst: false }, topSender);
  const runToken = harness.sentToTab.find((m) => m.tabId === 91 && m.msg.type === "RUN_AUTOFILL_FRAME").msg.runToken;
  const docOff = await harness.call({ type: "FETCH_DOC", docKey: "resume_primary", runToken }, topSender);
  assert.equal(docOff.ok, false);
  assert.equal(
    fetchedUrls.some((u) => u.startsWith("http://127.0.0.1:8765")),
    false,
    "Bridge fetch must not be called while bridge is disabled"
  );

  // Re-enabling restores bridge calls using the preserved token
  const onRes = await harness.call({ type: "SET_BRIDGE_ENABLED", enabled: true }, popupSender);
  assert.equal(onRes.ok, true);
  const syncOn = await harness.call({ type: "SYNC_BRIDGE_PROFILE" }, popupSender);
  assert.equal(syncOn.ok, true);
  assert.deepEqual(
    fetchedUrls.filter((u) => u.startsWith("http://127.0.0.1:8765")),
    ["http://127.0.0.1:8765/profile"]
  );
});

test("background popup-only state handlers reject sender.tab, spoofed URLs, and non-popup extension pages; pause blocks SAVE_QA", async () => {
  const harness = createBgHarness();
  const popupSender = { id: "ext-test-id", url: "chrome-extension://ext-test-id/popup.html" };
  const tabWithExtUrl = {
    id: "ext-test-id",
    tab: { id: 50, url: "https://boards.greenhouse.io/acme/jobs/1" },
    frameId: 0,
    origin: "https://boards.greenhouse.io",
    url: "chrome-extension://ext-test-id/popup.html"
  };
  const tabWithNoUrl = {
    id: "ext-test-id",
    tab: { id: 50 },
    frameId: 0,
    url: "chrome-extension://ext-test-id/popup.html"
  };
  const contentSender = {
    id: "ext-test-id",
    tab: { id: 50, url: "https://boards.greenhouse.io/acme/jobs/1" },
    frameId: 0,
    origin: "https://boards.greenhouse.io",
    url: "https://boards.greenhouse.io/acme/jobs/1"
  };
  const nonExtNoTab = {
    id: "ext-test-id",
    url: "https://boards.greenhouse.io/acme/jobs/1"
  };
  const otherExtPage = {
    id: "ext-test-id",
    url: "chrome-extension://ext-test-id/other.html"
  };
  const noUrlSender = { id: "ext-test-id" };

  const popupOnlyMessages = [
    { type: "SET_ENABLED", enabled: false },
    { type: "SET_BRIDGE_ENABLED", enabled: true },
    { type: "OPEN_HUD", tabId: 50 },
    { type: "DETECT_TAB_ATS", tabId: 50 },
    { type: "BRIDGE_HEALTH" },
    { type: "IMPORT_PROFILE", rawProfile: { personal: { full_name: "Mallory" } } },
    { type: "SYNC_BRIDGE_PROFILE" },
    { type: "CLEAR_ALL_DATA" }
  ];

  for (const msg of popupOnlyMessages) {
    for (const badSender of [tabWithExtUrl, tabWithNoUrl, contentSender, nonExtNoTab, otherExtPage, noUrlSender]) {
      const res = await harness.call(msg, badSender);
      assert.equal(res.ok, false, `Expected ${msg.type} to reject sender ${JSON.stringify(badSender)}`);
    }
  }

  // CLEAR_HIGHLIGHTS rejects non-extension sender without tab, other extension pages, and sub-frames
  assert.equal((await harness.call({ type: "CLEAR_HIGHLIGHTS", tabId: 50 }, nonExtNoTab)).ok, false);
  assert.equal((await harness.call({ type: "CLEAR_HIGHLIGHTS", tabId: 50 }, otherExtPage)).ok, false);
  assert.equal((await harness.call({ type: "CLEAR_HIGHLIGHTS", tabId: 50 }, { ...contentSender, frameId: 2 })).ok, false);
  assert.equal((await harness.call({ type: "CLEAR_HIGHLIGHTS", tabId: 50 }, popupSender)).ok, true);

  // Confirm turning extension OFF revokes active run tokens and blocks SAVE_QA
  await harness.call({ type: "START_AUTOFILL", tabId: 50, injectFirst: false }, contentSender);
  const runToken = harness.sentToTab.find((m) => m.tabId === 50 && m.msg.type === "RUN_AUTOFILL_FRAME").msg.runToken;
  await harness.call({
    type: "REGISTER_UNANSWERED",
    runToken,
    frameToken: "ft-50",
    items: [{ elId: "q-1", question: "how did you hear about us" }]
  }, contentSender);

  assert.equal((await harness.call({ type: "SET_ENABLED", enabled: false }, popupSender)).ok, true);

  const saveWhileOff = await harness.call({
    type: "SAVE_QA",
    runToken,
    frameToken: "ft-50",
    elId: "q-1",
    question: "how did you hear about us",
    answer: "Should Be Blocked"
  }, contentSender);
  assert.equal(saveWhileOff.ok, false);
  assert.equal(harness.storage.profile.custom_qa_cache["boards.greenhouse.io|acme"], undefined);

  // Even after re-enabling, the pre-pause token remains revoked so SAVE_QA still fails
  assert.equal((await harness.call({ type: "SET_ENABLED", enabled: true }, popupSender)).ok, true);
  const saveWithRevokedToken = await harness.call({
    type: "SAVE_QA",
    runToken,
    frameToken: "ft-50",
    elId: "q-1",
    question: "how did you hear about us",
    answer: "Still Blocked"
  }, contentSender);
  assert.equal(saveWithRevokedToken.ok, false);
  assert.equal(harness.storage.profile.custom_qa_cache["boards.greenhouse.io|acme"], undefined);
});

test("background GET_QA_CACHE, DELETE_QA_ENTRY, DELETE_QA_SCOPE are popup-only and handle __legacy__", async () => {
  const harness = createBgHarness();
  const popupSender = { id: "ext-test-id", url: "chrome-extension://ext-test-id/popup.html" };
  const tabSender = {
    id: "ext-test-id",
    tab: { id: 60, url: "https://boards.greenhouse.io/acme/jobs/1" },
    frameId: 0,
    origin: "https://boards.greenhouse.io",
    url: "https://boards.greenhouse.io/acme/jobs/1"
  };
  const tabWithPopupUrl = {
    ...tabSender,
    url: "chrome-extension://ext-test-id/popup.html"
  };
  const nonExtSender = { id: "ext-test-id", url: "https://boards.greenhouse.io/acme/jobs/1" };

  harness.storage.profile.custom_qa_cache = {
    "legacy referral source": "Old Friend",
    "boards.greenhouse.io|embed:acme": {
      "how did you hear about us": { answer: "Acme Blog", savedAt: 1000 },
      "favorite library": { answer: "Playwright", savedAt: 1001 }
    },
    "jobs.lever.co|openai": {
      "how did you hear about us": { answer: "Conference", savedAt: 1002 }
    }
  };

  // Any sender with sender.tab or non-popup URL must be rejected
  for (const msg of [
    { type: "GET_QA_CACHE" },
    { type: "DELETE_QA_ENTRY", scopeKey: "boards.greenhouse.io|embed:acme", question: "favorite library" },
    { type: "DELETE_QA_SCOPE", scopeKey: "jobs.lever.co|openai" }
  ]) {
    for (const bad of [tabSender, tabWithPopupUrl, nonExtSender]) {
      assert.equal((await harness.call(msg, bad)).ok, false, `Expected ${msg.type} to reject bad sender`);
    }
  }

  // Invalid scopeKey / prototype pollution key rejected
  assert.equal((await harness.call({ type: "DELETE_QA_ENTRY", scopeKey: "bad scope", question: "q" }, popupSender)).ok, false);
  assert.equal((await harness.call({ type: "DELETE_QA_ENTRY", scopeKey: "__legacy__", question: "__proto__" }, popupSender)).ok, false);
  assert.equal((await harness.call({ type: "DELETE_QA_SCOPE", scopeKey: "bad scope" }, popupSender)).ok, false);

  // Popup GET lists grouped scopes including __legacy__
  const getRes = await harness.call({ type: "GET_QA_CACHE" }, popupSender);
  assert.equal(getRes.ok, true);
  assert.equal(getRes.totalEntries, 4);
  assert.equal(getRes.scopeCount, 3);
  assert.equal(getRes.cache.__legacy__["legacy referral source"].answer, "Old Friend");

  // Delete single entry in scoped bucket
  const delEntry = await harness.call({
    type: "DELETE_QA_ENTRY",
    scopeKey: "boards.greenhouse.io|embed:acme",
    question: "favorite library"
  }, popupSender);
  assert.equal(delEntry.ok, true);
  assert.equal(delEntry.deleted, true);
  assert.equal(delEntry.totalEntries, 3);
  assert.equal(delEntry.cache["boards.greenhouse.io|embed:acme"]["favorite library"], undefined);
  assert.equal(delEntry.cache["boards.greenhouse.io|embed:acme"]["how did you hear about us"].answer, "Acme Blog");

  // Delete single __legacy__ entry removes empty __legacy__ scope
  const delLeg = await harness.call({
    type: "DELETE_QA_ENTRY",
    scopeKey: "__legacy__",
    question: "legacy referral source"
  }, popupSender);
  assert.equal(delLeg.ok, true);
  assert.equal(delLeg.deleted, true);
  assert.equal(delLeg.cache.__legacy__, undefined);
  assert.equal(delLeg.totalEntries, 2);

  // Delete entire scope
  const delScope = await harness.call({
    type: "DELETE_QA_SCOPE",
    scopeKey: "jobs.lever.co|openai"
  }, popupSender);
  assert.equal(delScope.ok, true);
  assert.equal(delScope.deleted, true);
  assert.equal(delScope.cache["jobs.lever.co|openai"], undefined);
  assert.equal(delScope.totalEntries, 1);
  assert.equal(delScope.scopeCount, 1);
});

test("manifest.json exposes no popup page through web_accessible_resources", () => {
  const manifest = JSON.parse(readExt("manifest.json"));
  const war = manifest.web_accessible_resources;
  if (war !== undefined) {
    assert.ok(Array.isArray(war), "web_accessible_resources must be an array if present");
    for (const entry of war) {
      const resources = Array.isArray(entry?.resources) ? entry.resources : [];
      for (const r of resources) {
        assert.equal(/popup/i.test(String(r)), false, `manifest must not expose popup resource: ${r}`);
      }
    }
  } else {
    assert.equal(war, undefined);
  }
});

test("IMPORT_PROFILE round-trips exported custom_qa_cache without overwriting newer entries or widening scopes", async () => {
  const harness = createBgHarness();
  const popupSender = { id: "ext-test-id", url: "chrome-extension://ext-test-id/popup.html" };

  // Seed existing storage with newer confirmed scope, older confirmed scope, __legacy__, and ambiguous scope
  harness.storage.profile = {
    ...exampleRaw,
    custom_qa_cache: {
      "__legacy__": {
        "old referral": { answer: "Existing Legacy", savedAt: 0 }
      },
      "boards.greenhouse.io|embed": {
        "how did you hear about us": { answer: "Ambiguous Existing", savedAt: 500 }
      },
      "boards.greenhouse.io|acme": {
        "how did you hear about us": { answer: "Newer Local Answer", savedAt: 3000 },
        "favorite team": { answer: "Older Local Answer", savedAt: 1000 }
      },
      "jobs.lever.co|openai": {
        "referral source": { answer: "Only Local", savedAt: 1500 }
      }
    }
  };

  // Simulate popup Export JSON (validateAndNormalizeProfile -> JSON stringify/parse)
  const Profile = (await import("node:module")).createRequire(import.meta.url)("../extension/lib/profile.js");
  const exported = JSON.parse(JSON.stringify(Profile.validateAndNormalizeProfile(harness.storage.profile).profile));
  assert.equal(exported.custom_qa_cache["__legacy__"]["old referral"].answer, "Existing Legacy");
  assert.equal(exported.custom_qa_cache["boards.greenhouse.io|embed"]["how did you hear about us"].answer, "Ambiguous Existing");
  assert.equal(exported.custom_qa_cache["boards.greenhouse.io|acme"]["how did you hear about us"].answer, "Newer Local Answer");

  // Re-import a profile containing older answer for acme, newer answer for favorite team, plus another __legacy__ entry
  const incoming = {
    ...exported,
    custom_qa_cache: {
      "__legacy__": {
        "imported legacy": { answer: "Imported Legacy", savedAt: 0 }
      },
      "boards.greenhouse.io|embed": {
        "how did you hear about us": { answer: "Older Ambiguous Import", savedAt: 100 }
      },
      "boards.greenhouse.io|acme": {
        "how did you hear about us": { answer: "Stale Import Answer", savedAt: 1000 },
        "favorite team": { answer: "Newer Import Answer", savedAt: 4000 }
      }
    }
  };

  const importRes = await harness.call({ type: "IMPORT_PROFILE", rawProfile: incoming }, popupSender);
  assert.equal(importRes.ok, true);
  const merged = harness.storage.profile.custom_qa_cache;

  // Newer local entry kept; newer imported entry applied; local-only scope preserved
  assert.equal(merged["boards.greenhouse.io|acme"]["how did you hear about us"].answer, "Newer Local Answer");
  assert.equal(merged["boards.greenhouse.io|acme"]["favorite team"].answer, "Newer Import Answer");
  assert.equal(merged["jobs.lever.co|openai"]["referral source"].answer, "Only Local");

  // __legacy__ and ambiguous scopes preserved without widening, and remain suggest-only
  assert.equal(merged["__legacy__"]["old referral"].answer, "Existing Legacy");
  assert.equal(merged["__legacy__"]["imported legacy"].answer, "Imported Legacy");
  assert.equal(merged["boards.greenhouse.io|embed"]["how did you hear about us"].answer, "Ambiguous Existing");
  assert.equal(Profile.isScopeKeyAutoFillSafe("__legacy__"), false);
  assert.equal(Profile.isScopeKeyAutoFillSafe("boards.greenhouse.io|embed"), false);
});
