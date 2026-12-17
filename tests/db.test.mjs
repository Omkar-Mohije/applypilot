import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// Spec-faithful in-memory IndexedDB fake supporting v1..v3 upgrades, conflicts, and blocked deletion simulation
function createFakeIndexedDB() {
  const databases = new Map();
  let blockLegacyDeletes = false;

  function makeReq() {
    return {
      result: null,
      error: null,
      transaction: null,
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
      onblocked: null
    };
  }

  function runMicro(fn) {
    queueMicrotask(fn);
  }

  function createDbWrapper(dbRecord) {
    return {
      name: dbRecord.name,
      version: dbRecord.version,
      objectStoreNames: {
        contains: (name) => dbRecord.stores.has(name)
      },
      createObjectStore: (name, opts = {}) => {
        if (!dbRecord.stores.has(name)) {
          dbRecord.stores.set(name, { keyPath: opts.keyPath || null, data: new Map() });
        }
        return {};
      },
      close: () => {},
      transaction: (storeNames, mode) => {
        const names = Array.isArray(storeNames) ? storeNames : [storeNames];
        const snapshot = new Map();
        names.forEach((n) => {
          const st = dbRecord.stores.get(n);
          if (st) snapshot.set(n, new Map(st.data));
        });
        const tx = {
          mode,
          error: null,
          oncomplete: null,
          onerror: null,
          onabort: null,
          abort: () => {
            snapshot.forEach((data, n) => {
              dbRecord.stores.get(n).data = data;
            });
            runMicro(() => tx.onabort?.());
          },
          objectStore: (name) => {
            const st = dbRecord.stores.get(name);
            if (!st) throw new Error(`Unknown store ${name}`);
            return {
              put: (val, outKey) => {
                const req = makeReq();
                const key = st.keyPath ? val[st.keyPath] : outKey;
                st.data.set(key, val);
                runMicro(() => { req.result = key; req.onsuccess?.(); });
                return req;
              },
              get: (key) => {
                const req = makeReq();
                runMicro(() => { req.result = st.data.get(key); req.onsuccess?.(); });
                return req;
              },
              getAll: () => {
                const req = makeReq();
                runMicro(() => { req.result = Array.from(st.data.values()); req.onsuccess?.(); });
                return req;
              },
              delete: (key) => {
                const req = makeReq();
                if (dbRecord.name === "iaf" && blockLegacyDeletes) {
                  // Simulate blocked write/delete on legacy DB
                  runMicro(() => { req.error = new Error("Blocked"); req.onerror?.(); });
                  return req;
                }
                st.data.delete(key);
                runMicro(() => { req.onsuccess?.(); });
                return req;
              },
              clear: () => {
                const req = makeReq();
                st.data.clear();
                runMicro(() => { req.onsuccess?.(); });
                return req;
              },
              openCursor: () => {
                const req = makeReq();
                const entries = Array.from(st.data.entries());
                let idx = 0;
                function emit() {
                  if (idx < entries.length) {
                    const [key, value] = entries[idx];
                    req.result = {
                      key,
                      value,
                      continue: () => { idx += 1; runMicro(emit); }
                    };
                  } else {
                    req.result = null;
                  }
                  req.onsuccess?.();
                }
                runMicro(emit);
                return req;
              }
            };
          }
        };
        runMicro(() => {
          setTimeout(() => {
            if (dbRecord.name === "iaf" && mode === "readwrite" && blockLegacyDeletes) {
              tx.error = new Error("Blocked by another connection");
              tx.onerror?.();
            } else {
              tx.oncomplete?.();
            }
          }, 0);
        });
        return tx;
      }
    };
  }

  return {
    _raw: databases,
    setBlockLegacyDeletes: (v) => { blockLegacyDeletes = v; },
    databases: async () => Array.from(databases.values()).map((d) => ({ name: d.name, version: d.version })),
    deleteDatabase: (name) => {
      const req = makeReq();
      runMicro(() => {
        if (name === "iaf" && blockLegacyDeletes) {
          req.onblocked?.();
          return;
        }
        databases.delete(name);
        req.onsuccess?.();
      });
      return req;
    },
    open: (name, version = 1) => {
      const req = makeReq();
      runMicro(() => {
        let rec = databases.get(name);
        let needsUpgrade = false;
        let aborted = false;
        if (!rec) {
          rec = { name, version, stores: new Map() };
          databases.set(name, rec);
          needsUpgrade = true;
        } else if (version > rec.version) {
          rec.version = version;
          needsUpgrade = true;
        }
        const wrapper = createDbWrapper(rec);
        if (needsUpgrade) {
          req.result = wrapper;
          req.transaction = {
            abort: () => {
              aborted = true;
              if (rec.stores.size === 0) databases.delete(name);
            }
          };
          req.onupgradeneeded?.();
          if (aborted) {
            req.error = new Error("Aborted");
            req.onerror?.();
            return;
          }
        }
        req.result = wrapper;
        req.onsuccess?.();
      });
      return req;
    }
  };
}

function pdfBuffer(label = "test", extraBytes = 0) {
  const head = new TextEncoder().encode(`%PDF-1.4\n%${label}\n`);
  if (!extraBytes) return head.buffer;
  const out = new Uint8Array(head.length + extraBytes);
  out.set(head, 0);
  return out.buffer;
}

function structuredPdfBuffer(includeEof = true) {
  const body = "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n" + (includeEof ? "%%EOF\n" : "");
  return new TextEncoder().encode(body).buffer;
}

function loadDbWithFakeIdb(fakeIdb) {
  globalThis.indexedDB = fakeIdb;
  const dbPath = require.resolve("../extension/lib/db.js");
  delete require.cache[dbPath];
  return require("../extension/lib/db.js");
}

function seedDest(fake, entries, migrationState = null) {
  const blobMap = new Map();
  const metaMap = new Map();
  for (const { docKey, blob, meta } of entries) {
    if (blob) blobMap.set(docKey, blob);
    if (meta) metaMap.set(docKey, meta);
  }
  const stateMap = new Map();
  if (migrationState) stateMap.set("legacy_iaf_v1", migrationState);
  fake._raw.set("IAFDocumentsDB", {
    name: "IAFDocumentsDB",
    version: 3,
    stores: new Map([
      ["docs_blob", { keyPath: "docKey", data: blobMap }],
      ["docs_meta", { keyPath: "docKey", data: metaMap }],
      ["migration_state", { keyPath: "id", data: stateMap }],
      ["docs_conflicts", { keyPath: "docKey", data: new Map() }]
    ])
  });
}

function seedLegacy(fake, pairs) {
  fake._raw.set("iaf", {
    name: "iaf",
    version: 1,
    stores: new Map([["docs", { keyPath: null, data: new Map(pairs) }]])
  });
}

test("1. Clean legacy migration maps resume_alt -> resume_secondary, verifies bytes, and repeats safely", async () => {
  const fake = createFakeIndexedDB();
  seedLegacy(fake, [
    ["resume_primary", { filename: "Research_CV.pdf", buffer: pdfBuffer("cv"), size: 13, updatedAt: 1000 }],
    ["resume_alt", { filename: "ML_Resume.pdf", buffer: pdfBuffer("ml"), size: 13, updatedAt: 2000 }],
    ["cover_letter", { filename: "Motivation.pdf", buffer: pdfBuffer("cl"), size: 13, updatedAt: 3000 }],
    ["transcript", { filename: "Transcript.pdf", buffer: pdfBuffer("tr"), size: 13, updatedAt: 4000 }]
  ]);

  const Db = loadDbWithFakeIdb(fake);
  const state = await Db.migrateLegacyDocs();
  assert.equal(state.status, "completed");
  assert.deepEqual(state.migratedKeys.sort(), ["cover_letter", "resume_primary", "resume_secondary", "transcript"]);

  const sec = await Db.getDoc("resume_secondary");
  assert.equal(sec.filename, "ML_Resume.pdf");
  assert.equal(fake._raw.has("iaf"), false);

  const second = await Db.migrateLegacyDocs();
  assert.equal(second.alreadyCompleted, true);
});

test("2. Valid destination + identical valid legacy deduplicates cleanly without overwrite", async () => {
  const fake = createFakeIndexedDB();
  const buf = pdfBuffer("identical-resume");
  seedDest(fake, [{
    docKey: "resume_secondary",
    blob: { docKey: "resume_secondary", filename: "Current.pdf", size: buf.byteLength, buffer: buf },
    meta: { docKey: "resume_secondary", filename: "Current.pdf", size: buf.byteLength }
  }]);
  seedLegacy(fake, [
    ["resume_alt", { filename: "Legacy.pdf", buffer: buf, size: buf.byteLength, updatedAt: 100 }]
  ]);

  const Db = loadDbWithFakeIdb(fake);
  const state = await Db.migrateLegacyDocs();
  assert.equal(state.status, "completed");
  assert.deepEqual(state.deduplicatedKeys, ["resume_secondary"]);
  assert.equal((await Db.getDoc("resume_secondary")).filename, "Current.pdf");
  assert.equal(fake._raw.has("iaf"), false);
});

test("3. Corrupted destination + valid legacy recovers from valid legacy instead of deleting it", async () => {
  const fake = createFakeIndexedDB();
  const badBytes = new TextEncoder().encode("CORRUPT_NOT_PDF").buffer;
  const goodBuf = pdfBuffer("valid-legacy-cv");

  seedDest(fake, [{
    docKey: "resume_secondary",
    blob: { docKey: "resume_secondary", filename: "Corrupt.pdf", size: badBytes.byteLength, buffer: badBytes },
    meta: { docKey: "resume_secondary", filename: "Corrupt.pdf", size: badBytes.byteLength }
  }]);
  seedLegacy(fake, [
    ["resume_alt", { filename: "Valid_Legacy_ML.pdf", buffer: goodBuf, size: goodBuf.byteLength, updatedAt: 200 }]
  ]);

  const Db = loadDbWithFakeIdb(fake);
  const state = await Db.migrateLegacyDocs();
  assert.equal(state.status, "completed");
  assert.deepEqual(state.recoveredKeys, ["resume_secondary"]);

  const recovered = await Db.getDoc("resume_secondary");
  assert.equal(recovered.filename, "Valid_Legacy_ML.pdf");
  assert.equal(Db.bytesEqual(recovered.buffer, goodBuf), true);
});

test("4. Valid destination + corrupted legacy preserves valid destination and warns", async () => {
  const fake = createFakeIndexedDB();
  const goodBuf = pdfBuffer("valid-dest");
  const badLegacy = new TextEncoder().encode("BAD_LEGACY").buffer;

  seedDest(fake, [{
    docKey: "resume_primary",
    blob: { docKey: "resume_primary", filename: "Current_CV.pdf", size: goodBuf.byteLength, buffer: goodBuf },
    meta: { docKey: "resume_primary", filename: "Current_CV.pdf", size: goodBuf.byteLength }
  }]);
  seedLegacy(fake, [
    ["resume_primary", { filename: "Corrupt_Legacy.pdf", buffer: badLegacy, size: badLegacy.byteLength, updatedAt: 100 }]
  ]);

  const Db = loadDbWithFakeIdb(fake);
  const state = await Db.migrateLegacyDocs();
  assert.equal(state.status, "completed_with_warnings");
  assert.equal(state.invalidLegacyKeys.length, 1);
  assert.equal((await Db.getDoc("resume_primary")).filename, "Current_CV.pdf");
});

test("5. Two DIFFERENT valid PDFs targeting same key preserve BOTH via conflict resolution without silent loss", async () => {
  const fake = createFakeIndexedDB();
  const destBuf = pdfBuffer("newer-resume-bytes");
  const legacyBuf = pdfBuffer("older-resume-bytes");

  seedDest(fake, [{
    docKey: "resume_secondary",
    blob: { docKey: "resume_secondary", filename: "SameName.pdf", size: destBuf.byteLength, buffer: destBuf },
    meta: { docKey: "resume_secondary", filename: "SameName.pdf", size: destBuf.byteLength }
  }]);
  seedLegacy(fake, [
    ["resume_alt", { filename: "SameName.pdf", buffer: legacyBuf, size: legacyBuf.byteLength, updatedAt: 100 }]
  ]);

  const Db = loadDbWithFakeIdb(fake);
  const state = await Db.migrateLegacyDocs();
  assert.equal(state.status, "needs_resolution");
  assert.equal(state.conflicts.length, 1);

  // Neither copy was destroyed; legacy DB still exists and current destination is intact
  assert.equal(fake._raw.has("iaf"), true);
  assert.equal(Db.bytesEqual((await Db.getDoc("resume_secondary")).buffer, destBuf), true);

  // Repeated migration attempts do not damage or duplicate data
  const repeat = await Db.migrateLegacyDocs();
  assert.equal(repeat.alreadyAttempted, true);
  assert.equal((await Db.listConflicts()).length, 1);

  // User resolves conflict in favor of legacy copy
  const res = await Db.resolveConflict("resume_secondary", "use_legacy");
  assert.equal(res.ok, true);
  assert.equal(res.status, "completed");
  assert.equal(Db.bytesEqual((await Db.getDoc("resume_secondary")).buffer, legacyBuf), true);
  assert.equal((await Db.listConflicts()).length, 0);
});

test("6. Truncated PDF destination & invalid PDF header destination are recovered from valid legacy", async () => {
  const fake = createFakeIndexedDB();
  const truncatedDest = structuredPdfBuffer(false); // missing %%EOF
  const badHeaderDest = new TextEncoder().encode("%PDF").buffer; // < 12 bytes
  const validLegacyA = structuredPdfBuffer(true);
  const validLegacyB = pdfBuffer("good-cover");

  seedDest(fake, [
    {
      docKey: "resume_primary",
      blob: { docKey: "resume_primary", filename: "Trunc.pdf", size: truncatedDest.byteLength, buffer: truncatedDest },
      meta: { docKey: "resume_primary", filename: "Trunc.pdf", size: truncatedDest.byteLength }
    },
    {
      docKey: "cover_letter",
      blob: { docKey: "cover_letter", filename: "BadHead.pdf", size: badHeaderDest.byteLength, buffer: badHeaderDest },
      meta: { docKey: "cover_letter", filename: "BadHead.pdf", size: badHeaderDest.byteLength }
    }
  ]);
  seedLegacy(fake, [
    ["resume_primary", { filename: "Good_CV.pdf", buffer: validLegacyA, size: validLegacyA.byteLength }],
    ["cover_letter", { filename: "Good_CL.pdf", buffer: validLegacyB, size: validLegacyB.byteLength }]
  ]);

  const Db = loadDbWithFakeIdb(fake);
  const state = await Db.migrateLegacyDocs();
  assert.equal(state.status, "completed");
  assert.deepEqual(state.recoveredKeys.sort(), ["cover_letter", "resume_primary"]);
  assert.equal((await Db.getDoc("resume_primary")).filename, "Good_CV.pdf");
  assert.equal((await Db.getDoc("cover_letter")).filename, "Good_CL.pdf");
});

test("7. Destination metadata inconsistent with stored blob is recovered from valid legacy", async () => {
  const fake = createFakeIndexedDB();
  const destBuf = pdfBuffer("dest-mismatch");
  const legacyBuf = pdfBuffer("good-legacy-transcript");

  seedDest(fake, [{
    docKey: "transcript",
    blob: { docKey: "transcript", filename: "Tr.pdf", size: destBuf.byteLength, buffer: destBuf },
    meta: { docKey: "transcript", filename: "Tr.pdf", size: 999999 } // inconsistent size!
  }]);
  seedLegacy(fake, [
    ["transcript", { filename: "Real_Transcript.pdf", buffer: legacyBuf, size: legacyBuf.byteLength }]
  ]);

  const Db = loadDbWithFakeIdb(fake);
  const state = await Db.migrateLegacyDocs();
  assert.deepEqual(state.recoveredKeys, ["transcript"]);
  assert.equal((await Db.getDoc("transcript")).filename, "Real_Transcript.pdf");
});

test("8. Interrupted migration & restart after incomplete migration recovers safely without overwriting", async () => {
  const fake = createFakeIndexedDB();
  const existingBuf = pdfBuffer("current-primary");
  const legacyPrimaryBuf = pdfBuffer("legacy-primary-different");
  const legacyTrBuf = pdfBuffer("legacy-transcript");

  seedDest(fake, [{
    docKey: "resume_primary",
    blob: { docKey: "resume_primary", filename: "New.pdf", size: existingBuf.byteLength, buffer: existingBuf },
    meta: { docKey: "resume_primary", filename: "New.pdf", size: existingBuf.byteLength }
  }], { id: "legacy_iaf_v1", version: 2, status: "in_progress", startedAt: 500 });

  seedLegacy(fake, [
    ["resume_primary", { filename: "Old.pdf", buffer: legacyPrimaryBuf, size: legacyPrimaryBuf.byteLength }],
    ["transcript", { filename: "Old_Tr.pdf", buffer: legacyTrBuf, size: legacyTrBuf.byteLength }]
  ]);

  const Db = loadDbWithFakeIdb(fake);
  const state = await Db.migrateLegacyDocs();
  assert.equal(state.status, "needs_resolution");
  assert.equal((await Db.getDoc("transcript")).filename, "Old_Tr.pdf");
  assert.equal((await Db.getDoc("resume_primary")).filename, "New.pdf");
  assert.equal((await Db.listConflicts()).length, 1);
});

test("9. Legacy deletion blocked by another connection records cleanup_pending instead of completed", async () => {
  const fake = createFakeIndexedDB();
  fake.setBlockLegacyDeletes(true);
  const buf = pdfBuffer("blocked-delete");
  seedLegacy(fake, [
    ["resume_primary", { filename: "CV.pdf", buffer: buf, size: buf.byteLength }]
  ]);

  const Db = loadDbWithFakeIdb(fake);
  const state = await Db.migrateLegacyDocs();
  assert.equal(state.status, "cleanup_pending");
  assert.equal(state.blockedDeletion, true);
  assert.equal((await Db.getDoc("resume_primary")).filename, "CV.pdf");
  assert.equal(fake._raw.has("iaf"), true);

  // Unblock and restart migration -> completes cleanup cleanly
  fake.setBlockLegacyDeletes(false);
  const state2 = await Db.migrateLegacyDocs();
  assert.equal(state2.status, "completed");
  assert.equal(fake._raw.has("iaf"), false);
});

test("10. putDoc rejects oversized (> 8 MB), truncated, and non-PDF payloads", async () => {
  const fake = createFakeIndexedDB();
  const Db = loadDbWithFakeIdb(fake);

  await assert.rejects(() => Db.putDoc("resume_primary", "bad.txt", new TextEncoder().encode("not a pdf").buffer), /Invalid or truncated PDF/);
  await assert.rejects(() => Db.putDoc("resume_primary", "trunc.pdf", structuredPdfBuffer(false)), /Invalid or truncated PDF/);
  await assert.rejects(() => Db.putDoc("resume_primary", "huge.pdf", pdfBuffer("big", 8 * 1024 * 1024 + 10)), /8 MB/);

  const valid = await Db.putDoc("resume_primary", "ok.pdf", structuredPdfBuffer(true));
  assert.equal(valid.filename, "ok.pdf");
  assert.ok(valid.sha256.length === 64);
});
