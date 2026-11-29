import assert from "node:assert/strict";
import { test } from "node:test";

import { addExpense, emptyLedger, removeExpense, serializeLedger, updateExpense } from "../public/js/ledger.js";
import { createCategoryStore, createLedgerStore, storageKeys } from "../public/js/storage.js";
import { fakeStorage } from "./helpers/fake-storage.js";

const KEY = "expense-tracker.ledger.v1";
const TEA = { amountCents: 20, date: "2026-04-08", description: "Tea", category: "Food" };
const BUS = { amountCents: 100, date: "2026-04-05", description: "Bus", category: "Transport" };

test("storage keys, with and without a profile", () => {
  assert.deepEqual(storageKeys(), {
    ledger: "expense-tracker.ledger.v1",
    categories: "expense-tracker.categories.v1",
    changed: "expense-tracker.changed.v1",
    theme: "expense-tracker.theme",
  });
  assert.deepEqual(storageKeys("e2e"), {
    ledger: "expense-tracker.e2e.ledger.v1",
    categories: "expense-tracker.e2e.categories.v1",
    changed: "expense-tracker.e2e.changed.v1",
    theme: "expense-tracker.theme",
  });
  for (const bad of ["", "Has Space", "UPPER", "../x", "a".repeat(25)]) {
    assert.equal(storageKeys(bad).ledger, KEY, `profile ${JSON.stringify(bad)} is ignored`);
  }
});

test("nothing saved yet loads as an empty ledger", async () => {
  const store = createLedgerStore(fakeStorage(), KEY);
  assert.deepEqual(await store.load(), { status: "ok", ledger: emptyLedger(), raw: null });
});

test("a change is written and a fresh store reads it back", async () => {
  const storage = fakeStorage();
  const result = await createLedgerStore(storage, KEY).update((ledger) => addExpense(ledger, TEA));
  assert.equal(result.ok, true);
  assert.equal(result.expense.id, 1);

  const reopened = await createLedgerStore(storage, KEY).load();
  assert.equal(reopened.status, "ok");
  assert.deepEqual(reopened.ledger.expenses, [{ id: 1, ...TEA }]);
});

test("a second tab's change is built on, not overwritten", async () => {
  const storage = fakeStorage();
  const tabA = createLedgerStore(storage, KEY);
  const tabB = createLedgerStore(storage, KEY);

  await tabA.load(); // tab A reads the empty ledger and sits there
  await tabB.update((ledger) => addExpense(ledger, BUS));
  const result = await tabA.update((ledger) => addExpense(ledger, TEA));

  assert.equal(result.ok, true);
  assert.deepEqual(result.ledger.expenses.map((expense) => [expense.id, expense.description]), [[1, "Bus"], [2, "Tea"]]);
});

test("overlapping changes are serialized so both successful writes are kept", async () => {
  const storage = fakeStorage();
  const tabA = createLedgerStore(storage, KEY);
  const tabB = createLedgerStore(storage, KEY);

  const [tea, bus] = await Promise.all([
    tabA.update((ledger) => addExpense(ledger, TEA)),
    tabB.update((ledger) => addExpense(ledger, BUS)),
  ]);

  assert.equal(tea.ok, true);
  assert.equal(bus.ok, true);
  assert.deepEqual((await tabA.load()).ledger.expenses.map((expense) => [expense.id, expense.description]), [
    [1, "Tea"],
    [2, "Bus"],
  ]);
});

test("editing an expense another tab deleted is reported", async () => {
  const storage = fakeStorage();
  const tabA = createLedgerStore(storage, KEY);
  const tabB = createLedgerStore(storage, KEY);
  await tabA.update((ledger) => addExpense(ledger, TEA));
  await tabB.update((ledger) => removeExpense(ledger, 1));

  const result = await tabA.update((ledger) => updateExpense(ledger, 1, { ...TEA, amountCents: 30 }));
  assert.deepEqual(result, { ok: false, status: "missing", reason: "That expense no longer exists." });
});

test("a failed write changes nothing and says so", async () => {
  const storage = fakeStorage();
  const store = createLedgerStore(storage, KEY);
  await store.update((ledger) => addExpense(ledger, TEA));
  const before = storage.getItem(KEY);

  storage.failWrites = "quota";
  const full = await store.update((ledger) => addExpense(ledger, BUS));
  assert.deepEqual(full, { ok: false, status: "write-failed", reason: "Browser storage for this site is full." });

  storage.failWrites = "other";
  const refused = await store.update((ledger) => addExpense(ledger, BUS));
  assert.deepEqual(refused, { ok: false, status: "write-failed", reason: "The browser refused to save the data." });

  assert.equal(storage.getItem(KEY), before);
});

test("unreadable data is never overwritten by a change", async () => {
  const storage = fakeStorage({ [KEY]: "{not json" });
  const store = createLedgerStore(storage, KEY);

  const loaded = await store.load();
  assert.equal(loaded.status, "unreadable");
  assert.equal(loaded.raw, "{not json");

  const result = await store.update((ledger) => addExpense(ledger, TEA));
  assert.equal(result.ok, false);
  assert.equal(result.status, "unreadable");
  assert.equal(storage.getItem(KEY), "{not json");
});

test("a ledger from a newer version is left alone", async () => {
  const newer = JSON.stringify({ version: 2, nextId: 5, expenses: [], somethingNew: true });
  const storage = fakeStorage({ [KEY]: newer });
  const store = createLedgerStore(storage, KEY);
  assert.equal((await store.load()).status, "unreadable");
  assert.equal((await store.update((ledger) => addExpense(ledger, TEA))).ok, false);
  assert.equal(storage.getItem(KEY), newer);
});

test("starting over keeps a backup of what was there", async () => {
  const storage = fakeStorage({ [KEY]: "{not json" });
  const store = createLedgerStore(storage, KEY);

  const result = await store.startOver(1775606400000);
  assert.deepEqual(result, { ok: true, backupKey: `${KEY}.backup-1775606400000` });
  assert.equal(storage.getItem(`${KEY}.backup-1775606400000`), "{not json");
  assert.equal(storage.getItem(KEY), serializeLedger(emptyLedger()));
  assert.equal((await store.load()).status, "ok");
});

test("starting over with nothing saved makes no backup", async () => {
  const storage = fakeStorage();
  assert.deepEqual(await createLedgerStore(storage, KEY).startOver(1), { ok: true, backupKey: null });
  assert.deepEqual([...storage.data.keys()], [KEY]);
});

test("if the backup cannot be written, starting over changes nothing", async () => {
  const storage = fakeStorage({ [KEY]: "{not json" });
  storage.failWrites = "quota";
  const result = await createLedgerStore(storage, KEY).startOver(1);
  assert.equal(result.ok, false);
  assert.equal(storage.getItem(KEY), "{not json");
  assert.deepEqual([...storage.data.keys()], [KEY]);
});

test("blocked storage is reported for reads, changes and starting over", async () => {
  for (const storage of [null, Object.assign(fakeStorage(), { failReads: true })]) {
    const store = createLedgerStore(storage, KEY);
    const loaded = await store.load();
    assert.equal(loaded.status, "unavailable");
    assert.equal(loaded.reason, "This browser is not letting the site store data.");
    const result = await store.update((ledger) => addExpense(ledger, TEA));
    assert.equal(result.ok, false);
    assert.equal(result.status, "unavailable");
  }
  assert.equal((await createLedgerStore(null, KEY).startOver(1)).ok, false);
});

test("profiles keep separate ledgers in the same storage", async () => {
  const storage = fakeStorage();
  const real = createLedgerStore(storage, storageKeys().ledger);
  const test = createLedgerStore(storage, storageKeys("e2e").ledger);
  await real.update((ledger) => addExpense(ledger, TEA));
  await test.update((ledger) => addExpense(ledger, BUS));
  assert.deepEqual((await real.load()).ledger.expenses.map((expense) => expense.description), ["Tea"]);
  assert.deepEqual((await test.load()).ledger.expenses.map((expense) => expense.description), ["Bus"]);
});

test("old localStorage ledger data is copied into IndexedDB once", async () => {
  const oldLedger = serializeLedger(addExpense(emptyLedger(), TEA).ledger);
  const indexedDBStorage = fakeStorage();
  const localStorage = fakeStorage({ [KEY]: oldLedger });
  const store = createLedgerStore(indexedDBStorage, KEY, { sourceStorage: localStorage });

  assert.deepEqual((await store.load()).ledger.expenses, [{ id: 1, ...TEA }]);
  assert.equal(indexedDBStorage.getItem(KEY), oldLedger);

  localStorage.setItem(KEY, serializeLedger(addExpense(emptyLedger(), BUS).ledger));
  assert.deepEqual((await store.load()).ledger.expenses, [{ id: 1, ...TEA }], "later localStorage edits do not replace IndexedDB");
});

test("overlapping first-run migrations do not overwrite a successful update", async () => {
  const oldLedger = serializeLedger(emptyLedger());
  const indexedDBStorage = fakeStorage();
  const localStorage = fakeStorage({ [KEY]: oldLedger });
  const realSetItem = indexedDBStorage.setItem.bind(indexedDBStorage);
  let delayedOldCopy = true;
  indexedDBStorage.setItem = async (key, value) => {
    if (delayedOldCopy && key === KEY && value === oldLedger) {
      delayedOldCopy = false;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return realSetItem(key, value);
  };
  const tabA = createLedgerStore(indexedDBStorage, KEY, { sourceStorage: localStorage });
  const tabB = createLedgerStore(indexedDBStorage, KEY, { sourceStorage: localStorage });

  const [tea, bus] = await Promise.all([
    tabA.update((ledger) => addExpense(ledger, TEA)),
    tabB.update((ledger) => addExpense(ledger, BUS)),
  ]);

  assert.equal(tea.ok, true);
  assert.equal(bus.ok, true);
  assert.deepEqual((await tabA.load()).ledger.expenses.map((expense) => expense.description), ["Tea", "Bus"]);
});

test("custom categories are stored separately from the ledger", async () => {
  const storage = fakeStorage();
  const real = createCategoryStore(storage, storageKeys().categories);
  const test = createCategoryStore(storage, storageKeys("e2e").categories);

  assert.deepEqual(await real.load(), { status: "ok", categories: [], raw: null });
  assert.equal((await real.update(() => ({ categories: ["Coffee"], name: "Coffee" }))).ok, true);
  assert.equal((await test.update(() => ({ categories: ["Pets"], name: "Pets" }))).ok, true);

  assert.deepEqual((await real.load()).categories, ["Coffee"]);
  assert.deepEqual((await test.load()).categories, ["Pets"]);
  assert.equal((await createLedgerStore(storage, storageKeys().ledger).load()).ledger.expenses.length, 0);
});

test("old localStorage custom categories are copied into IndexedDB once", async () => {
  const key = storageKeys().categories;
  const indexedDBStorage = fakeStorage();
  const localStorage = fakeStorage({ [key]: JSON.stringify(["Coffee"]) });
  const store = createCategoryStore(indexedDBStorage, key, { sourceStorage: localStorage });

  assert.deepEqual((await store.load()).categories, ["Coffee"]);
  assert.equal(indexedDBStorage.getItem(key), JSON.stringify(["Coffee"]));

  localStorage.setItem(key, JSON.stringify(["Pets"]));
  assert.deepEqual((await store.load()).categories, ["Coffee"], "later localStorage edits do not replace IndexedDB");
});

test("unreadable custom categories are left alone until starting over", async () => {
  const key = storageKeys().categories;
  const storage = fakeStorage({ [key]: "{broken" });
  const store = createCategoryStore(storage, key);

  assert.equal((await store.load()).status, "unreadable");
  assert.equal((await store.update(() => ({ categories: ["Coffee"] }))).ok, false);
  assert.equal(storage.getItem(key), "{broken");

  const result = await store.startOver(1775606400000);
  assert.deepEqual(result, { ok: true, backupKey: `${key}.backup-1775606400000` });
  assert.equal(storage.getItem(`${key}.backup-1775606400000`), "{broken");
  assert.deepEqual((await store.load()).categories, []);
});
