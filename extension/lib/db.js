(function (root) {
  "use strict";
  if (typeof module === "undefined" && root.IAFDb) return;

  const ProfileLib = typeof require === "function" ? require("./profile.js") : root.IAFProfile;
  const MAX_PDF_BYTES = ProfileLib ? ProfileLib.MAX_PDF_BYTES : 8 * 1024 * 1024;

  const DB_NAME = "IAFDocumentsDB";
  const DB_VERSION = 3;
  const BLOB_STORE = "docs_blob";
  const META_STORE = "docs_meta";
  const MIGRATION_STORE = "migration_state";
  const CONFLICT_STORE = "docs_conflicts";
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

  function toUint8Array(buffer) {
    if (!buffer) return null;
    if (buffer instanceof Uint8Array) return buffer;
    if (buffer instanceof ArrayBuffer) return new Uint8Array(buffer);
    if (ArrayBuffer.isView(buffer)) {
      return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    }
    return null;
  }

  function isValidPdfBytes(buffer) {
    if (ProfileLib && typeof ProfileLib.isValidPdfBytes === "function") {
      return ProfileLib.isValidPdfBytes(buffer);
    }
    const view = toUint8Array(buffer);
    if (!view || view.byteLength < 12 || view.byteLength > MAX_PDF_BYTES) return false;
    return view[0] === 0x25 && view[1] === 0x50 && view[2] === 0x44 && view[3] === 0x46 && view[4] === 0x2d;
  }

  function bytesEqual(aBuf, bBuf) {
    const a = toUint8Array(aBuf);
    const b = toUint8Array(bBuf);
    if (!a || !b || a.byteLength !== b.byteLength) return false;
    for (let i = 0; i < a.byteLength; i += 1) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  async function computeSha256Hex(buffer) {
    const bytes = toUint8Array(buffer);
    if (!bytes) return "";
    const subtle = root.crypto?.subtle || globalThis.crypto?.subtle;
    if (subtle && typeof subtle.digest === "function") {
      const digest = await subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    }
    return `len:${bytes.byteLength}`;
  }

  async function validateStoredDestination(blobRec, metaRec, expectedDocKey) {
    if (!blobRec || !blobRec.buffer) {
      return { valid: false, reason: "missing_blob" };
    }
    const bytes = toUint8Array(blobRec.buffer);
    if (!isValidPdfBytes(bytes)) {
      return { valid: false, reason: "invalid_or_truncated_pdf" };
    }
    if (typeof blobRec.size === "number" && blobRec.size !== bytes.byteLength) {
      return { valid: false, reason: "blob_size_mismatch" };
    }
    if (!metaRec) {
      return { valid: false, reason: "missing_metadata" };
    }
    if (expectedDocKey && metaRec.docKey !== expectedDocKey) {
      return { valid: false, reason: "metadata_key_mismatch" };
    }
    if (typeof metaRec.filename !== "string" || !metaRec.filename.trim()) {
      return { valid: false, reason: "missing_filename" };
    }
    if (typeof metaRec.size !== "number" || metaRec.size !== bytes.byteLength) {
      return { valid: false, reason: "metadata_blob_size_mismatch" };
    }
    const sha256 = await computeSha256Hex(bytes);
    if (metaRec.sha256 && sha256 && metaRec.sha256 !== sha256) {
      return { valid: false, reason: "metadata_hash_mismatch" };
    }
    return { valid: true, bytes, sha256 };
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
        if (!db.objectStoreNames.contains(CONFLICT_STORE)) {
          db.createObjectStore(CONFLICT_STORE, { keyPath: "docKey" });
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
      } catch (_e) {}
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
    if (!keys.length) return Promise.resolve({ ok: true, blocked: false });
    return new Promise((resolve) => {
      let settled = false;
      const finish = (res) => {
        if (!settled) {
          settled = true;
          resolve(res);
        }
      };
      const req = idb.open(LEGACY_DB_NAME, 1);
      req.onblocked = () => finish({ ok: false, blocked: true });
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(LEGACY_STORE)) {
          db.close();
          finish({ ok: true, blocked: false });
          return;
        }
        const tx = db.transaction(LEGACY_STORE, "readwrite");
        const store = tx.objectStore(LEGACY_STORE);
        keys.forEach((k) => store.delete(k));
        tx.oncomplete = () => { db.close(); finish({ ok: true, blocked: false }); };
        tx.onerror = () => { db.close(); finish({ ok: false, blocked: false, error: tx.error?.message }); };
        tx.onabort = () => { db.close(); finish({ ok: false, blocked: true }); };
      };
      req.onerror = () => finish({ ok: false, blocked: false, error: req.error?.message });
    });
  }

  function deleteLegacyDatabase() {
    const idb = getIndexedDbApi();
    if (typeof idb.deleteDatabase !== "function") {
      return Promise.resolve({ ok: false, blocked: false });
    }
    return new Promise((resolve) => {
      let settled = false;
      const finish = (res) => {
        if (!settled) {
          settled = true;
          resolve(res);
        }
      };
      const req = idb.deleteDatabase(LEGACY_DB_NAME);
      req.onsuccess = () => finish({ ok: true, blocked: false });
      req.onerror = () => finish({ ok: false, blocked: false });
      req.onblocked = () => finish({ ok: false, blocked: true });
      setTimeout(() => finish({ ok: false, blocked: true }), 250);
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

  async function rawPutConflict(db, conflict) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(CONFLICT_STORE, "readwrite");
      tx.objectStore(CONFLICT_STORE).put(conflict);
      tx.oncomplete = () => resolve(conflict);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function rawGetAllConflicts(db) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(CONFLICT_STORE, "readonly");
      const req = tx.objectStore(CONFLICT_STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  async function rawDeleteConflict(db, docKey) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(CONFLICT_STORE, "readwrite");
      tx.objectStore(CONFLICT_STORE).delete(docKey);
      tx.oncomplete = () => resolve(true);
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

      if (existingState && existingState.status === "needs_resolution") {
        const existingConflicts = await rawGetAllConflicts(db);
        if (existingConflicts.length > 0) {
          return { ...existingState, alreadyAttempted: true };
        }
      }

      const hasLegacy = await legacyDbExists();
      if (!hasLegacy) {
        return await writeMigrationStateRecord(db, {
          version: 2,
          status: "completed",
          migratedKeys: [],
          recoveredKeys: [],
          deduplicatedKeys: [],
          skippedKeys: [],
          invalidLegacyKeys: [],
          conflicts: [],
          blockedDeletion: false,
          completedAt: Date.now()
        });
      }

      await writeMigrationStateRecord(db, {
        version: 2,
        status: "in_progress",
        startedAt: existingState?.startedAt || Date.now()
      });

      const entries = await readLegacyEntries();
      const writtenItems = [];
      const deduplicatedKeys = [];
      const skippedKeys = [];
      const invalidLegacyKeys = [];
      const recoveredKeys = [];
      const conflictRecords = [];
      const safeToDeleteLegacyKeys = [];

      for (const [legacyKey, rec] of entries) {
        const targetKey = LEGACY_KEY_MAP[legacyKey];
        if (!targetKey || !rec || !rec.buffer) {
          invalidLegacyKeys.push({ legacyKey, reason: "unknown_key_or_missing_buffer" });
          continue;
        }

        const legacyBytes = toUint8Array(rec.buffer);
        const legacyValid = isValidPdfBytes(legacyBytes);

        const existingBlob = await rawGetDoc(db, targetKey);
        const existingMeta = await rawGetMeta(db, targetKey);
        const hasAnyDestination = Boolean(existingBlob || existingMeta);

        if (hasAnyDestination) {
          const destCheck = await validateStoredDestination(existingBlob, existingMeta, targetKey);

          if (destCheck.valid && !legacyValid) {
            // Valid destination exists and legacy is corrupted -> keep destination untouched
            invalidLegacyKeys.push({ legacyKey, targetKey, reason: "corrupted_legacy_pdf" });
            skippedKeys.push(targetKey);
            continue;
          }

          if (destCheck.valid && legacyValid) {
            if (bytesEqual(destCheck.bytes, legacyBytes)) {
              // Identical valid PDFs -> already safely stored; safe to clean up duplicate legacy key
              deduplicatedKeys.push(targetKey);
              safeToDeleteLegacyKeys.push(legacyKey);
              continue;
            }
            // Two DIFFERENT valid PDFs targeting the same key -> preserve BOTH as an explicit conflict!
            const legacySha = await computeSha256Hex(legacyBytes);
            const conflict = {
              docKey: targetKey,
              legacyKey,
              existingFilename: existingMeta.filename,
              existingSize: destCheck.bytes.byteLength,
              existingSha256: destCheck.sha256,
              legacyFilename: String(rec.filename || `${targetKey}.pdf`),
              legacySize: legacyBytes.byteLength,
              legacySha256: legacySha,
              legacyUpdatedAt: Number(rec.updatedAt) || Date.now(),
              legacyBuffer: rec.buffer,
              detectedAt: Date.now()
            };
            await rawPutConflict(db, conflict);
            conflictRecords.push({
              docKey: targetKey,
              legacyKey,
              existingFilename: conflict.existingFilename,
              legacyFilename: conflict.legacyFilename
            });
            continue;
          }

          // Destination exists but is corrupted/truncated/inconsistent!
          if (!destCheck.valid && legacyValid) {
            // Recover by replacing the corrupted destination with the valid legacy PDF
            const filename = String(rec.filename || `${targetKey}.pdf`);
            const sha256 = await computeSha256Hex(legacyBytes);
            const meta = {
              docKey: targetKey,
              filename,
              mimeType: "application/pdf",
              size: legacyBytes.byteLength,
              sha256,
              updatedAt: Number(rec.updatedAt) || Date.now(),
              migratedFrom: legacyKey,
              recoveredFromCorruptReason: destCheck.reason
            };
            await rawPutDoc(db, meta, rec.buffer);
            writtenItems.push({ legacyKey, targetKey, filename, bytes: legacyBytes, sha256, recovered: true });
            recoveredKeys.push(targetKey);
            continue;
          }

          // Both destination and legacy are invalid
          invalidLegacyKeys.push({ legacyKey, targetKey, reason: `both_invalid_dest_${destCheck.reason}` });
          continue;
        }

        // No destination exists
        if (!legacyValid) {
          invalidLegacyKeys.push({ legacyKey, targetKey, reason: "corrupted_legacy_pdf" });
          continue;
        }

        const filename = String(rec.filename || `${targetKey}.pdf`);
        const sha256 = await computeSha256Hex(legacyBytes);
        const meta = {
          docKey: targetKey,
          filename,
          mimeType: "application/pdf",
          size: legacyBytes.byteLength,
          sha256,
          updatedAt: Number(rec.updatedAt) || Date.now(),
          migratedFrom: legacyKey
        };

        await rawPutDoc(db, meta, rec.buffer);
        writtenItems.push({ legacyKey, targetKey, filename, bytes: legacyBytes, sha256, recovered: false });
      }

      // Byte-for-byte & metadata verification of every migrated/recovered record BEFORE touching legacy DB
      for (const item of writtenItems) {
        const storedBlob = await rawGetDoc(db, item.targetKey);
        const storedMeta = await rawGetMeta(db, item.targetKey);
        const check = await validateStoredDestination(storedBlob, storedMeta, item.targetKey);
        if (
          !check.valid ||
          !bytesEqual(check.bytes, item.bytes) ||
          storedMeta.filename !== item.filename ||
          (item.sha256 && check.sha256 !== item.sha256)
        ) {
          throw new Error(`Migration byte verification failed for ${item.targetKey}`);
        }
        safeToDeleteLegacyKeys.push(item.legacyKey);
      }

      let deletionBlocked = false;
      if (safeToDeleteLegacyKeys.length > 0) {
        const delRes = await deleteLegacyKeys(safeToDeleteLegacyKeys);
        if (!delRes.ok) deletionBlocked = true;
      }

      const canDeleteWholeDb =
        !deletionBlocked &&
        conflictRecords.length === 0 &&
        invalidLegacyKeys.length === 0;

      if (canDeleteWholeDb) {
        const dbDel = await deleteLegacyDatabase();
        if (!dbDel.ok && dbDel.blocked) {
          deletionBlocked = true;
        }
      }

      const allConflicts = await rawGetAllConflicts(db);
      let finalStatus = "completed";
      if (allConflicts.length > 0) {
        finalStatus = "needs_resolution";
      } else if (deletionBlocked) {
        finalStatus = "cleanup_pending";
      } else if (invalidLegacyKeys.length > 0) {
        finalStatus = "completed_with_warnings";
      }

      const statePayload = {
        version: 2,
        status: finalStatus,
        migratedKeys: writtenItems.filter((w) => !w.recovered).map((w) => w.targetKey),
        recoveredKeys,
        deduplicatedKeys,
        skippedKeys,
        invalidLegacyKeys,
        conflicts: allConflicts.map((c) => ({
          docKey: c.docKey,
          legacyKey: c.legacyKey,
          existingFilename: c.existingFilename,
          existingSize: c.existingSize,
          legacyFilename: c.legacyFilename,
          legacySize: c.legacySize
        })),
        blockedDeletion: deletionBlocked,
        updatedAt: Date.now(),
        ...(finalStatus === "completed" || finalStatus === "completed_with_warnings"
          ? { completedAt: Date.now() }
          : {})
      };

      return await writeMigrationStateRecord(db, statePayload);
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

  async function listConflicts() {
    const db = await openDb();
    try {
      const items = await rawGetAllConflicts(db);
      return items.map((c) => ({
        docKey: c.docKey,
        legacyKey: c.legacyKey,
        existingFilename: c.existingFilename,
        existingSize: c.existingSize,
        legacyFilename: c.legacyFilename,
        legacySize: c.legacySize,
        detectedAt: c.detectedAt
      }));
    } finally {
      db.close();
    }
  }

  async function resolveConflict(docKey, choice) {
    if (!["keep_current", "use_legacy"].includes(choice)) {
      throw new Error("Invalid conflict resolution choice");
    }
    const db = await openDb();
    try {
      const all = await rawGetAllConflicts(db);
      const target = all.find((c) => c.docKey === docKey);
      if (!target) {
        return { ok: false, error: "Conflict not found" };
      }

      if (choice === "use_legacy") {
        const legacyBytes = toUint8Array(target.legacyBuffer);
        if (!isValidPdfBytes(legacyBytes)) {
          throw new Error("Legacy conflict record failed PDF validation");
        }
        const sha256 = await computeSha256Hex(legacyBytes);
        const meta = {
          docKey,
          filename: target.legacyFilename,
          mimeType: "application/pdf",
          size: legacyBytes.byteLength,
          sha256,
          updatedAt: target.legacyUpdatedAt || Date.now(),
          migratedFrom: target.legacyKey
        };
        await rawPutDoc(db, meta, target.legacyBuffer);
        const storedBlob = await rawGetDoc(db, docKey);
        const storedMeta = await rawGetMeta(db, docKey);
        const check = await validateStoredDestination(storedBlob, storedMeta, docKey);
        if (!check.valid || !bytesEqual(check.bytes, legacyBytes)) {
          throw new Error("Verification failed while applying legacy PDF");
        }
      }

      await rawDeleteConflict(db, docKey);
      const delRes = await deleteLegacyKeys([target.legacyKey]);
      const remaining = await rawGetAllConflicts(db);

      const prevState = (await readMigrationStateRecord(db)) || {};
      const nextStatus = remaining.length > 0
        ? "needs_resolution"
        : delRes.ok
          ? (prevState.invalidLegacyKeys?.length ? "completed_with_warnings" : "completed")
          : "cleanup_pending";

      if (remaining.length === 0 && delRes.ok && !(prevState.invalidLegacyKeys?.length)) {
        await deleteLegacyDatabase();
      }

      await writeMigrationStateRecord(db, {
        ...prevState,
        version: 2,
        status: nextStatus,
        conflicts: remaining.map((c) => ({
          docKey: c.docKey,
          legacyKey: c.legacyKey,
          existingFilename: c.existingFilename,
          existingSize: c.existingSize,
          legacyFilename: c.legacyFilename,
          legacySize: c.legacySize
        })),
        blockedDeletion: !delRes.ok,
        updatedAt: Date.now()
      });

      return { ok: true, status: nextStatus, remainingConflicts: remaining.length };
    } finally {
      db.close();
    }
  }

  async function putDoc(docKey, filename, arrayBuffer, mimeType = "application/pdf") {
    if (!isValidPdfBytes(arrayBuffer)) {
      throw new Error("Invalid or truncated PDF file or exceeds 8 MB limit");
    }
    await ensureMigrated();
    const db = await openDb();
    try {
      const bytes = toUint8Array(arrayBuffer);
      const sha256 = await computeSha256Hex(bytes);
      const meta = {
        docKey,
        filename,
        mimeType: mimeType || "application/pdf",
        size: bytes.byteLength,
        sha256,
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
      const blob = await rawGetDoc(db, docKey);
      const meta = await rawGetMeta(db, docKey);
      const check = await validateStoredDestination(blob, meta, docKey);
      if (!check.valid) return null;
      return blob;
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

  async function clearAllDocs() {
    const db = await openDb();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction([BLOB_STORE, META_STORE, CONFLICT_STORE], "readwrite");
        [BLOB_STORE, META_STORE, CONFLICT_STORE].forEach((s) => {
          if (typeof tx.objectStore(s).clear === "function") tx.objectStore(s).clear();
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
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
    isValidPdfBytes,
    bytesEqual,
    computeSha256Hex,
    validateStoredDestination,
    putDoc,
    getDoc,
    deleteDoc,
    listDocMeta,
    listConflicts,
    resolveConflict,
    clearAllDocs,
    migrateLegacyDocs,
    getMigrationState
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.IAFDb = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
