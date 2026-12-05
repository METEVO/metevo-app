
export function __rln_runtime_idb_set(key, value) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("rln_wasm_sdk_runtime", 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("state")) db.createObjectStore("state");
    };
    req.onerror = () => reject(req.error || new Error("indexedDB open failed"));
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction("state", "readwrite");
      const store = tx.objectStore("state");
      const putReq = store.put(value, key);
      putReq.onerror = () => reject(putReq.error || new Error("indexedDB put failed"));
      tx.oncomplete = () => { db.close(); resolve(undefined); };
      tx.onerror = () => { db.close(); reject(tx.error || new Error("indexedDB tx failed")); };
      tx.onabort = () => { db.close(); reject(tx.error || new Error("indexedDB tx aborted")); };
    };
  });
}

export function __rln_runtime_idb_entries() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("rln_wasm_sdk_runtime", 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("state")) db.createObjectStore("state");
    };
    req.onerror = () => reject(req.error || new Error("indexedDB open failed"));
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction("state", "readonly");
      const store = tx.objectStore("state");
      const entriesReq = store.getAll();
      const keysReq = store.getAllKeys();
      entriesReq.onerror = () => reject(entriesReq.error || new Error("indexedDB getAll failed"));
      keysReq.onerror = () => reject(keysReq.error || new Error("indexedDB getAllKeys failed"));
      tx.oncomplete = () => {
        const keys = keysReq.result || [];
        const vals = entriesReq.result || [];
        const out = [];
        for (let i = 0; i < keys.length; i += 1) {
          out.push([String(keys[i]), typeof vals[i] === "string" ? vals[i] : ""]);
        }
        db.close();
        resolve(out);
      };
      tx.onerror = () => { db.close(); reject(tx.error || new Error("indexedDB tx failed")); };
      tx.onabort = () => { db.close(); reject(tx.error || new Error("indexedDB tx aborted")); };
    };
  });
}

export function __rln_runtime_idb_delete(key) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("rln_wasm_sdk_runtime", 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("state")) db.createObjectStore("state");
    };
    req.onerror = () => reject(req.error || new Error("indexedDB open failed"));
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction("state", "readwrite");
      const store = tx.objectStore("state");
      const delReq = store.delete(key);
      delReq.onerror = () => reject(delReq.error || new Error("indexedDB delete failed"));
      tx.oncomplete = () => { db.close(); resolve(undefined); };
      tx.onerror = () => { db.close(); reject(tx.error || new Error("indexedDB tx failed")); };
      tx.onabort = () => { db.close(); reject(tx.error || new Error("indexedDB tx aborted")); };
    };
  });
}
