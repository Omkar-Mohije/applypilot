import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// Minimal spec-faithful in-memory IndexedDB fake for testing migration & error paths
function createFakeIndexedDB() {
  const databases = new Map(); // name -> { name, version, stores: Map<storeName, { keyPath, data: Map }> }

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
                st.data.delete(key);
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
          setTimeout(() => tx.oncomplete?.(), 0);
        });
        return tx;
      }
    };
  }

  return {
    _raw: databases,
    databases: async () => Array.from(databases.values()).map((d) => ({ name: d.name, version: d.version })),
    deleteDatabase: (name) => {
      const req = makeReq();
      databases.delete(name);
      runMicro(() => req.onsuccess?.());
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

function loadDbWithFakeIdb(fakeIdb) {
  globalThis.indexedDB = fakeIdb;
  const dbPath = require.resolve("../extension/lib/db.js");
  delete require.cache[dbPath];
  return require("../extension/lib/db.js");
}

test("migrates legacy 'iaf' docs including resume_alt -> resume_secondary without losing metadata", async () => {
  const fake = createFakeIndexedDB();
  fake._raw.set("iaf", {
    name: "iaf",
    version: 1,
    stores: new Map([
      [
        "docs",
        {
          keyPath: null,
          data: new Map([
            ["resume_primary", { filename: "Research_CV.pdf", buffer: pdfBuffer("cv"), size: 14, updatedAt: 1000 }],
            ["resume_alt", { filename: "ML_Resume.pdf", buffer: pdfBuffer("ml"), size: 14, updatedAt: 2000 }],
            ["cover_letter", { filename: "Motivation.pdf", buffer: pdfBuffer("cl"), size: 14, updatedAt: 3000 }],
            ["transcript", { filename: "Transcript.pdf", buffer: pdfBuffer("tr"), size: 14, updatedAt: 4000 }]
          ])
        }
      ]
    ])
  });

  const Db = loadDbWithFakeIdb(fake);
  const state = await Db.migrateLegacyDocs();
  assert.equal(state.status, "completed");
  assert.deepEqual(state.migratedKeys.sort(), ["cover_letter", "resume_primary", "resume_secondary", "transcript"]);

  const sec = await Db.getDoc("resume_secondary");
  assert.equal(sec.filename, "ML_Resume.pdf");
  const meta = await Db.listDocMeta();
  assert.equal(meta.resume_primary.filename, "Research_CV.pdf");
  assert.equal(meta.resume_secondary.filename, "ML_Resume.pdf");
  assert.equal(meta.cover_letter.filename, "Motivation.pdf");
  assert.equal(meta.transcript.filename, "Transcript.pdf");

  // Legacy DB removed only after verification
  assert.equal(fake._raw.has("iaf"), false);

  // Second run is a no-op
  const second = await Db.migrateLegacyDocs();
  assert.equal(second.alreadyCompleted, true);
});

test("migration never overwrites existing destination docs and resumes interrupted migrations safely", async () => {
  const fake = createFakeIndexedDB();

  // Pre-existing current DB with user's newer resume_secondary and an interrupted migration marker
  fake._raw.set("IAFDocumentsDB", {
    name: "IAFDocumentsDB",
    version: 2,
    stores: new Map([
      ["docs_blob", {
        keyPath: "docKey",
        data: new Map([
          ["resume_secondary", { docKey: "resume_secondary", filename: "New_ML.pdf", mimeType: "application/pdf", size: 15, buffer: pdfBuffer("new") }]
        ])
      }],
      ["docs_meta", {
        keyPath: "docKey",
        data: new Map([
          ["resume_secondary", { docKey: "resume_secondary", filename: "New_ML.pdf", mimeType: "application/pdf", size: 15 }]
        ])
      }],
      ["migration_state", {
        keyPath: "id",
        data: new Map([
          ["legacy_iaf_v1", { id: "legacy_iaf_v1", version: 1, status: "in_progress", startedAt: 500 }]
        ])
      }]
    ])
  });

  fake._raw.set("iaf", {
    name: "iaf",
    version: 1,
    stores: new Map([
      [
        "docs",
        {
          keyPath: null,
          data: new Map([
            ["resume_alt", { filename: "Old_ML.pdf", buffer: pdfBuffer("old"), size: 15, updatedAt: 100 }],
            ["transcript", { filename: "Old_Tr.pdf", buffer: pdfBuffer("tr"), size: 14, updatedAt: 200 }]
          ])
        }
      ]
    ])
  });

  const Db = loadDbWithFakeIdb(fake);
  const state = await Db.migrateLegacyDocs();
  assert.equal(state.status, "completed");
  assert.deepEqual(state.skippedKeys, ["resume_secondary"]);
  assert.deepEqual(state.migratedKeys, ["transcript"]);

  // Existing destination doc preserved!
  const sec = await Db.getDoc("resume_secondary");
  assert.equal(sec.filename, "New_ML.pdf");
  const tr = await Db.getDoc("transcript");
  assert.equal(tr.filename, "Old_Tr.pdf");
});

test("putDoc rejects oversized (> 8 MB) and non-PDF payloads", async () => {
  const fake = createFakeIndexedDB();
  const Db = loadDbWithFakeIdb(fake);

  await assert.rejects(() => Db.putDoc("resume_primary", "bad.txt", new TextEncoder().encode("not a pdf").buffer), /Invalid PDF/);
  await assert.rejects(() => Db.putDoc("resume_primary", "huge.pdf", pdfBuffer("big", 8 * 1024 * 1024 + 10)), /8 MB/);

  const valid = await Db.putDoc("resume_primary", "ok.pdf", pdfBuffer("ok"));
  assert.equal(valid.filename, "ok.pdf");
});
