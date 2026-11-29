// The only module that touches persistent storage. Every function reports what happened
// instead of throwing, and nothing here ever overwrites data it could not read.

import { STORAGE_PREFIX } from "./config.js";
import { parseCustomCategories, serializeCustomCategories } from "./categories.js";
import { emptyLedger, parseLedger, serializeLedger } from "./ledger.js";

const PROFILE = /^[a-z0-9-]{1,24}$/;
export const IDB_DATABASE = `${STORAGE_PREFIX}.db`;
export const IDB_STORE = "records";

/** `profile` selects a separate ledger (see docs/product.md, "URL parameters"). */
export function storageKeys(profile = null) {
  const base = profile && PROFILE.test(profile) ? `${STORAGE_PREFIX}.${profile}` : STORAGE_PREFIX;
  return {
    ledger: `${base}.ledger.v1`,
    categories: `${base}.categories.v1`,
    changed: `${base}.changed.v1`,
    theme: `${STORAGE_PREFIX}.theme`,
  };
}

/** window.localStorage (or sessionStorage), or null when the browser blocks it. */
export function browserStorage(name = "localStorage") {
  try {
    return globalThis[name] ?? null;
  } catch {
    return null;
  }
}

const BLOCKED = "This browser is not letting the site store data.";

function writeFailure(error) {
  const full = error?.name === "QuotaExceededError" || error?.code === 22;
  return full ? "Browser storage for this site is full." : "The browser refused to save the data.";
}

function storageBlocked(error) {
  return error?.name === "SecurityError" || error?.message === "storage is blocked";
}

function requestAsPromise(request) {
  return new Promise((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error));
  });
}

/** IndexedDB-backed string key/value storage, or null when the browser blocks it. */
export function browserDatabase() {
  let indexedDB;
  try {
    indexedDB = globalThis.indexedDB;
  } catch {
    return null;
  }
  if (!indexedDB) return null;

  let opened = null;
  async function open() {
    if (opened) return opened;
    opened = new Promise((resolve, reject) => {
      const request = indexedDB.open(IDB_DATABASE, 1);
      request.addEventListener("upgradeneeded", () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
      });
      request.addEventListener("success", () => resolve(request.result));
      request.addEventListener("error", () => reject(request.error));
      request.addEventListener("blocked", () => reject(new Error("IndexedDB is blocked")));
    });
    try {
      return await opened;
    } catch (error) {
      opened = null;
      throw error;
    }
  }

  async function withStore(mode, action) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(IDB_STORE, mode);
      const store = transaction.objectStore(IDB_STORE);
      let request;
      transaction.addEventListener("abort", () => reject(transaction.error ?? new Error("IndexedDB transaction aborted")));
      try {
        request = action(store);
      } catch (error) {
        transaction.abort();
        reject(error);
        return;
      }
      requestAsPromise(request).then(resolve, reject);
    });
  }

  async function updateRecord(key, change) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(IDB_STORE, "readwrite");
      const store = transaction.objectStore(IDB_STORE);
      let result;
      let done = false;
      const fail = (error) => {
        if (done) return;
        done = true;
        reject(error);
      };
      transaction.addEventListener("abort", () => fail(transaction.error ?? new Error("IndexedDB transaction aborted")));
      transaction.addEventListener("error", () => fail(transaction.error ?? new Error("IndexedDB transaction failed")));
      transaction.addEventListener("complete", () => {
        if (done) return;
        done = true;
        resolve(result);
      });

      const request = store.get(key);
      request.addEventListener("error", () => fail(request.error));
      request.addEventListener("success", () => {
        let changed;
        try {
          const raw = request.result === undefined ? null : String(request.result);
          changed = change(raw);
        } catch (error) {
          transaction.abort();
          fail(error);
          return;
        }
        result = changed.result;
        if (!changed.write) return;
        try {
          const write = store.put(String(changed.value), key);
          write.addEventListener("error", () => fail(write.error));
        } catch (error) {
          transaction.abort();
          fail(error);
        }
      });
    });
  }

  return {
    async getItem(key) {
      const value = await withStore("readonly", (store) => store.get(key));
      return value === undefined ? null : String(value);
    },
    async setItem(key, value) {
      await withStore("readwrite", (store) => store.put(String(value), key));
    },
    async removeItem(key) {
      await withStore("readwrite", (store) => store.delete(key));
    },
    updateItem: updateRecord,
  };
}

function readLocal(storage, key) {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function createMigratingStorage(storage, key, sourceStorage) {
  let migrated = false;
  const oldValue = () => readLocal(sourceStorage, key);
  async function migrate() {
    if (migrated || !storage || !sourceStorage) return;
    migrated = true;
    const existing = await storage.getItem(key);
    if (existing !== null) return;
    const value = oldValue();
    if (value !== null) await storage.setItem(key, value);
  }

  return {
    async getItem() {
      if (typeof storage.updateItem === "function") {
        return storage.updateItem(key, (raw) => {
          if (raw !== null) return { write: false, result: raw };
          const value = oldValue();
          if (value === null) return { write: false, result: null };
          return { write: true, value, result: value };
        });
      }
      await migrate();
      return storage.getItem(key);
    },
    async setItem(value) {
      await migrate();
      await storage.setItem(key, value);
    },
    async updateItem(change) {
      if (typeof storage.updateItem === "function") {
        return storage.updateItem(key, (raw) => {
          const value = raw ?? oldValue();
          const changed = change(value);
          if (changed.write || raw !== null || value === null) return changed;
          return { write: true, value, result: changed.result };
        });
      }
      await migrate();
      const raw = await storage.getItem(key);
      const changed = change(raw);
      if (changed.write) await storage.setItem(key, changed.value);
      return changed.result;
    },
  };
}

/**
 * `storage` is an async Storage-like object (getItem / setItem) or null.
 *
 * load()   -> { status: "ok", ledger, raw }
 *           | { status: "unreadable", reason, raw }   the saved text is left exactly as it is
 *           | { status: "unavailable", reason }
 * update() -> { ok: true, ledger, ...whatever the change returned }
 *           | { ok: false, status, reason }
 */
export function createLedgerStore(storage, key, options = {}) {
  const getCategoryNames = options.categoryNames ?? (() => undefined);
  const saved = createMigratingStorage(storage, key, options.sourceStorage);

  async function load(categoryNames = getCategoryNames()) {
    if (!storage) return { status: "unavailable", reason: BLOCKED };
    let raw;
    try {
      raw = await saved.getItem();
    } catch {
      return { status: "unavailable", reason: BLOCKED };
    }
    const parsed = parseLedger(raw, categoryNames);
    if (!parsed.ok) return { status: "unreadable", reason: parsed.reason, raw };
    return { status: "ok", ledger: parsed.ledger, raw };
  }

  async function write(ledger) {
    try {
      await saved.setItem(serializeLedger(ledger));
      await options.afterWrite?.();
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: writeFailure(error) };
    }
  }

  /**
   * Read, change, write, in one synchronous step. Re-reading first means a change made in
   * another tab is built on, never overwritten. `change(ledger)` returns `{ ledger, ... }`,
   * or null when the expense it wanted is gone.
   */
  async function update(change) {
    if (!storage) return { ok: false, status: "unavailable", reason: BLOCKED };
    try {
      const result = await saved.updateItem((raw) => {
        const parsed = parseLedger(raw, getCategoryNames());
        if (!parsed.ok) return { write: false, result: { ok: false, status: "unreadable", reason: parsed.reason } };
        const changed = change(parsed.ledger);
        if (!changed) return { write: false, result: { ok: false, status: "missing", reason: "That expense no longer exists." } };
        return { write: true, value: serializeLedger(changed.ledger), result: { ok: true, ...changed } };
      });
      if (result.ok) await options.afterWrite?.();
      return result;
    } catch (error) {
      if (storageBlocked(error)) return { ok: false, status: "unavailable", reason: BLOCKED };
      return { ok: false, status: "write-failed", reason: writeFailure(error) };
    }
  }

  /**
   * The way out of an unreadable ledger: copy the saved text to a backup key, then start empty.
   * If the backup cannot be written, nothing is changed.
   */
  async function startOver(timestamp = Date.now()) {
    if (!storage) return { ok: false, reason: BLOCKED };
    try {
      const raw = await saved.getItem();
      const backupKey = raw === null ? null : `${key}.backup-${timestamp}`;
      if (backupKey) await storage.setItem(backupKey, raw);
      await saved.setItem(serializeLedger(emptyLedger()));
      await options.afterWrite?.();
      return { ok: true, backupKey };
    } catch (error) {
      return { ok: false, reason: writeFailure(error) };
    }
  }

  return { load, update, startOver };
}

export function createCategoryStore(storage, key, options = {}) {
  const saved = createMigratingStorage(storage, key, options.sourceStorage);

  async function load() {
    if (!storage) return { status: "unavailable", reason: BLOCKED };
    let raw;
    try {
      raw = await saved.getItem();
    } catch {
      return { status: "unavailable", reason: BLOCKED };
    }
    const parsed = parseCustomCategories(raw);
    if (!parsed.ok) return { status: "unreadable", reason: parsed.reason, raw };
    return { status: "ok", categories: parsed.categories, raw };
  }

  async function write(categories) {
    try {
      await saved.setItem(serializeCustomCategories(categories));
      await options.afterWrite?.();
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: writeFailure(error) };
    }
  }

  async function update(change) {
    if (!storage) return { ok: false, status: "unavailable", reason: BLOCKED };
    try {
      const result = await saved.updateItem((raw) => {
        const parsed = parseCustomCategories(raw);
        if (!parsed.ok) return { write: false, result: { ok: false, status: "unreadable", reason: parsed.reason } };
        const changed = change(parsed.categories);
        if (!changed?.ok && changed?.error) return { write: false, result: { ok: false, status: "invalid", reason: changed.error } };
        return { write: true, value: serializeCustomCategories(changed.categories), result: { ok: true, ...changed } };
      });
      if (result.ok) await options.afterWrite?.();
      return result;
    } catch (error) {
      if (storageBlocked(error)) return { ok: false, status: "unavailable", reason: BLOCKED };
      return { ok: false, status: "write-failed", reason: writeFailure(error) };
    }
  }

  async function startOver(timestamp = Date.now()) {
    if (!storage) return { ok: false, reason: BLOCKED };
    try {
      const raw = await saved.getItem();
      const backupKey = raw === null ? null : `${key}.backup-${timestamp}`;
      if (backupKey) await storage.setItem(backupKey, raw);
      await saved.setItem(serializeCustomCategories([]));
      await options.afterWrite?.();
      return { ok: true, backupKey };
    } catch (error) {
      return { ok: false, reason: writeFailure(error) };
    }
  }

  return { load, update, startOver };
}
