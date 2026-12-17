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
      getDoc: async () => null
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
        executeScript: async () => {}
      },
      storage: {
        local: {
          get: async (keys) => {
            if (typeof keys === "string") return { [keys]: storage[keys] };
            const out = {};
            for (const k of keys) if (k in storage) out[k] = storage[k];
            return out;
          },
          set: async (obj) => Object.assign(storage, obj)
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

  return { call, storage, sentToTab };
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

  // 7. Legitimate SAVE_QA succeeds once
  const okSave = await call({
    type: "SAVE_QA",
    runToken: runMsg.runToken,
    frameToken: "ft-top",
    elId: "el-1",
    question: "how did you hear about us",
    answer: "University Board"
  }, topSender);
  assert.equal(okSave.ok, true);
  assert.equal(storage.profile.custom_qa_cache["how did you hear about us"], "University Board");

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
  assert.equal(storage.profile.custom_qa_cache["how did you hear about us"], "University Board");

  // 9. Remote bridgeUrl in storage is rejected by BRIDGE_HEALTH
  storage.bridgeUrl = "https://attacker.example";
  storage.bridgeToken = "tok";
  const bridgeCheck = await call({ type: "BRIDGE_HEALTH" }, topSender);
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
