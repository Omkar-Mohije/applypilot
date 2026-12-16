(function (root) {
  "use strict";
  if (typeof module === "undefined" && root.IAFDb) return;

  const DB_NAME = "IAFDocumentsDB";
  const DB_VERSION = 1;
  const BLOB_STORE = "docs_blob";
  const META_STORE = "docs_meta";

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(BLOB_STORE)) {
          db.createObjectStore(BLOB_STORE, { keyPath: "docKey" });
        }
        if (!db.objectStoreNames.contains(META_STORE)) {
          db.createObjectStore(META_STORE, { keyPath: "docKey" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function putDoc(docKey, filename, arrayBuffer, mimeType = "application/pdf") {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([BLOB_STORE, META_STORE], "readwrite");
      const meta = { docKey, filename, mimeType, size: arrayBuffer.byteLength, updatedAt: Date.now() };
      tx.objectStore(BLOB_STORE).put({ ...meta, buffer: arrayBuffer });
      tx.objectStore(META_STORE).put(meta);
      tx.oncomplete = () => { db.close(); resolve(meta); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  }

  async function getDoc(docKey) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(BLOB_STORE, "readonly");
      const req = tx.objectStore(BLOB_STORE).get(docKey);
      req.onsuccess = () => { db.close(); resolve(req.result || null); };
      req.onerror = () => { db.close(); reject(req.error); };
    });
  }

  async function deleteDoc(docKey) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([BLOB_STORE, META_STORE], "readwrite");
      tx.objectStore(BLOB_STORE).delete(docKey);
      tx.objectStore(META_STORE).delete(docKey);
      tx.oncomplete = () => { db.close(); resolve(true); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  }

  async function listDocMeta() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(META_STORE, "readonly");
      const req = tx.objectStore(META_STORE).getAll();
      req.onsuccess = () => {
        db.close();
        const map = {};
        for (const item of req.result || []) map[item.docKey] = item;
        resolve(map);
      };
      req.onerror = () => { db.close(); reject(req.error); };
    });
  }

  const api = { putDoc, getDoc, deleteDoc, listDocMeta };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.IAFDb = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
