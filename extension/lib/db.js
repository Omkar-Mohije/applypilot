(function (root) {
  "use strict";
  if (typeof module === "undefined" && root.IAFDb) return;

  const ProfileLib = typeof require === "function" ? require("./profile.js") : root.IAFProfile;
  const MAX_PDF_BYTES = ProfileLib ? ProfileLib.MAX_PDF_BYTES : 8 * 1024 * 1024;

  const DB_NAME = "IAFDocumentsDB";
  const DB_VERSION = 2;
  const BLOB_STORE = "docs_blob";
  const META_STORE = "docs_meta";
  const MIGRATION_STORE = "migration_state";
  const MIGRATION_ID = "legacy_iaf_v1";

  const LEGACY_DB_NAME = "iaf";
  const LEGACY_STORE = "docs";
  const LEGACY_KEY_MAP = {
    resume_primary: "resume_primary",
    resume_alt: "resume_secondary",
    resume_secondary: "resume_secondary",
    cover_letter: "cover_letter",
    transcript: "transcript"
  };

  let migrationInFlight = null;

  function isValidPdfBytes(buffer) {
    if (ProfileLib && typeof ProfileLib.isValidPdfBytes === "function") {
      return ProfileLib.isValidPdfBytes(buffer);
    }
    if (!buffer || buffer.byteLength < 5 || buffer.byteLength > MAX_PDF_BYTES) return false;
    const view = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    return view[0] === 0x25 && view[1] === 0x50 && view[2] === 0x44 && view[3] === 0x46 && view[4] === 0x2d;
  }

  function getIndexedDbApi() {
    return root.indexedDB;
  }

  function openDb() {
    const idb = getIndexedDbApi();
    return new Promise((resolve, reject) => {
      const req = idb.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(BLOB_STORE)) {
          db.createObjectStore(BLOB_STORE, { keyPath: "docKey" });
        }
        if (!db.objectStoreNames.contains(META_STORE)) {
          db.createObjectStore(META_STORE, { keyPath: "docKey" });
        }
        if (!db.objectStoreNames.contains(MIGRATION_STORE)) {
          db.createObjectStore(MIGRATION_STORE, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function legacyDbExists() {
    const idb = getIndexedDbApi();
    if (!idb) return false;
    if (typeof idb.databases === "function") {
      try {
        const dbs = await idb.databases();
        return Array.isArray(dbs) && dbs.some((d) => d && d.name === LEGACY_DB_NAME);
      } catch (_e) {
        // Fall through to probe
      }
    }
    return new Promise((resolve) => {
      let abortedMissing = false;
      const req = idb.open(LEGACY_DB_NAME, 1);
      req.onupgradeneeded = () => {
        abortedMissing = true;
        try { req.transaction.abort(); } catch (_e) {}
      };
      req.onsuccess = () => {
        const db = req.result;
        const hasStore = db.objectStoreNames.contains(LEGACY_STORE);
        db.close();
        resolve(hasStore);
      };
      req.onerror = () => resolve(abortedMissing ? false : false);
    });
  }

  function readLegacyEntries() {
    const idb = getIndexedDbApi();
    return new Promise((resolve, reject) => {
      const req = idb.open(LEGACY_DB_NAME, 1);
      req.onupgradeneeded = () => {
        try { req.transaction.abort(); } catch (_e) {}
      };
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(LEGACY_STORE)) {
          db.close();
          resolve([]);
          return;
        }
        const tx = db.transaction(LEGACY_STORE, "readonly");
        const store = tx.objectStore(LEGACY_STORE);
        const entries = [];
        const curReq = store.openCursor();
        curReq.onsuccess = () => {
          const cursor = curReq.result;
          if (cursor) {
            entries.push([String(cursor.key), cursor.value]);
            cursor.continue();
          }
        };
        tx.oncomplete = () => { db.close(); resolve(entries); };
        tx.onerror = () => { db.close(); reject(tx.error); };
      };
      req.onerror = () => reject(req.error);
    });
  }

  function deleteLegacyKeys(keys) {
    const idb = getIndexedDbApi();
    if (!keys.length) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const req = idb.open(LEGACY_DB_NAME, 1);
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(LEGACY_STORE)) {
          db.close();
          resolve();
          return;
        }
        const tx = db.transaction(LEGACY_STORE, "readwrite");
        const store = tx.objectStore(LEGACY_STORE);
        keys.forEach((k) => store.delete(k));
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); reject(tx.error); };
      };
      req.onerror = () => reject(req.error);
    });
  }

  async function readMigrationStateRecord(db) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(MIGRATION_STORE, "readonly");
      const req = tx.objectStore(MIGRATION_STORE).get(MIGRATION_ID);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async function writeMigrationStateRecord(db, state) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(MIGRATION_STORE, "readwrite");
      tx.objectStore(MIGRATION_STORE).put({ id: MIGRATION_ID, ...state });
      tx.oncomplete = () => resolve(state);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function rawGetDoc(db, docKey) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(BLOB_STORE, "readonly");
      const req = tx.objectStore(BLOB_STORE).get(docKey);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async function rawGetMeta(db, docKey) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(META_STORE, "readonly");
      const req = tx.objectStore(META_STORE).get(docKey);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async function rawPutDoc(db, meta, buffer) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction([BLOB_STORE, META_STORE], "readwrite");
      tx.objectStore(BLOB_STORE).put({ ...meta, buffer });
      tx.objectStore(META_STORE).put(meta);
      tx.oncomplete = () => resolve(meta);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function runMigration() {
    const db = await openDb();
    try {
      const existingState = await readMigrationStateRecord(db);
      if (existingState && existingState.status === "completed") {
        return { ...existingState, alreadyCompleted: true };
      }

      const hasLegacy = await legacyDbExists();
      if (!hasLegacy) {
        return await writeMigrationStateRecord(db, {
          version: 1,
          status: "completed",
          migratedKeys: [],
          skippedKeys: [],
          invalidKeys: [],
          completedAt: Date.now()
        });
      }

      await writeMigrationStateRecord(db, {
        version: 1,
        status: "in_progress",
        startedAt: existingState?.startedAt || Date.now()
      });

      const entries = await readLegacyEntries();
      const migrated = [];
      const skippedKeys = [];
      const invalidKeys = [];
      const handledLegacyKeys = [];

      for (const [legacyKey, rec] of entries) {
        const targetKey = LEGACY_KEY_MAP[legacyKey];
        if (!targetKey || !rec || !rec.buffer) {
          invalidKeys.push(legacyKey);
          continue;
        }

        const existingDest = await rawGetDoc(db, targetKey);
        if (existingDest && existingDest.buffer) {
          skippedKeys.push(targetKey);
          handledLegacyKeys.push(legacyKey);
          continue;
        }

        if (!isValidPdfBytes(rec.buffer)) {
          invalidKeys.push(legacyKey);
          continue;
        }

        const filename = String(rec.filename || `${targetKey}.pdf`);
        const meta = {
          docKey: targetKey,
          filename,
          mimeType: "application/pdf",
          size: rec.buffer.byteLength,
          updatedAt: Number(rec.updatedAt) || Date.now(),
          migratedFrom: legacyKey
        };

        await rawPutDoc(db, meta, rec.buffer);
        migrated.push({ legacyKey, targetKey, filename, size: rec.buffer.byteLength });
      }

      // Verify every migrated record before deleting any legacy data
      for (const item of migrated) {
        const storedBlob = await rawGetDoc(db, item.targetKey);
        const storedMeta = await rawGetMeta(db, item.targetKey);
        if (
          !storedBlob ||
          !storedBlob.buffer ||
          storedBlob.buffer.byteLength !== item.size ||
          !storedMeta ||
          storedMeta.filename !== item.filename
        ) {
          throw new Error(`Migration verification failed for ${item.targetKey}`);
        }
        handledLegacyKeys.push(item.legacyKey);
      }

      if (handledLegacyKeys.length) {
        await deleteLegacyKeys(handledLegacyKeys);
      }

      const idb = getIndexedDbApi();
      if (invalidKeys.length === 0 && typeof idb.deleteDatabase === "function") {
        await new Promise((resolve) => {
          const delReq = idb.deleteDatabase(LEGACY_DB_NAME);
          delReq.onsuccess = () => resolve();
          delReq.onerror = () => resolve();
          delReq.onblocked = () => resolve();
        });
      }

      return await writeMigrationStateRecord(db, {
        version: 1,
        status: "completed",
        migratedKeys: migrated.map((m) => m.targetKey),
        skippedKeys,
        invalidKeys,
        completedAt: Date.now()
      });
    } finally {
      db.close();
    }
  }

  function migrateLegacyDocs() {
    if (!migrationInFlight) {
      migrationInFlight = runMigration().finally(() => {
        migrationInFlight = null;
      });
    }
    return migrationInFlight;
  }

  async function ensureMigrated() {
    try {
      return await migrateLegacyDocs();
    } catch (_err) {
      return null;
    }
  }

  async function getMigrationState() {
    const db = await openDb();
    try {
      return await readMigrationStateRecord(db);
    } finally {
      db.close();
    }
  }

  async function putDoc(docKey, filename, arrayBuffer, mimeType = "application/pdf") {
    if (!isValidPdfBytes(arrayBuffer)) {
      throw new Error("Invalid PDF file or exceeds 8 MB limit");
    }
    await ensureMigrated();
    const db = await openDb();
    try {
      const meta = {
        docKey,
        filename,
        mimeType: mimeType || "application/pdf",
        size: arrayBuffer.byteLength,
        updatedAt: Date.now()
      };
      return await rawPutDoc(db, meta, arrayBuffer);
    } finally {
      db.close();
    }
  }

  async function getDoc(docKey) {
    await ensureMigrated();
    const db = await openDb();
    try {
      return await rawGetDoc(db, docKey);
    } finally {
      db.close();
    }
  }

  async function deleteDoc(docKey) {
    await ensureMigrated();
    const db = await openDb();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction([BLOB_STORE, META_STORE], "readwrite");
        tx.objectStore(BLOB_STORE).delete(docKey);
        tx.objectStore(META_STORE).delete(docKey);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }

  async function listDocMeta() {
    await ensureMigrated();
    const db = await openDb();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(META_STORE, "readonly");
        const req = tx.objectStore(META_STORE).getAll();
        req.onsuccess = () => {
          const map = {};
          for (const item of req.result || []) map[item.docKey] = item;
          resolve(map);
        };
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  }

  const api = {
    DB_NAME,
    DB_VERSION,
    LEGACY_DB_NAME,
    LEGACY_KEY_MAP,
    putDoc,
    getDoc,
    deleteDoc,
    listDocMeta,
    migrateLegacyDocs,
    getMigrationState
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.IAFDb = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
