import assert from "node:assert/strict";
import { test } from "node:test";

import { addCategory, buildCategoryList, parseCustomCategories, serializeCustomCategories } from "../public/js/categories.js";

test("custom category names are cleaned, unique and bounded", () => {
  assert.deepEqual(addCategory([], "  Coffee   beans  "), { ok: true, categories: ["Coffee beans"], name: "Coffee beans" });
  assert.deepEqual(addCategory(["Coffee"], "coffee"), { ok: false, error: "That category already exists." });
  assert.deepEqual(addCategory([], "Food"), { ok: false, error: "That category already exists." });
  assert.deepEqual(addCategory([], ""), { ok: false, error: "Name the category." });
  assert.deepEqual(addCategory([], "x".repeat(31)), { ok: false, error: "Keep the category to 30 characters." });
});

test("stored custom categories are parsed without guessing", () => {
  assert.deepEqual(parseCustomCategories(null), { ok: true, categories: [] });
  assert.deepEqual(parseCustomCategories(serializeCustomCategories(["Coffee", "Pets"])), { ok: true, categories: ["Coffee", "Pets"] });

  for (const [name, text] of Object.entries({
    "bad JSON": "{oops",
    "not an array": '"Coffee"',
    "blank name": JSON.stringify([""]),
    duplicate: JSON.stringify(["Coffee", "coffee"]),
    "built-in duplicate": JSON.stringify(["Food"]),
    "too long": JSON.stringify(["x".repeat(31)]),
  })) {
    const result = parseCustomCategories(text);
    assert.equal(result.ok, false, name);
    assert.equal(typeof result.reason, "string", name);
  }
});

test("custom categories get chart metadata without changing built-ins", () => {
  const categories = buildCategoryList(["Coffee", "Pets"]);
  assert.deepEqual(categories.slice(0, 2).map(({ name, key, slug, custom }) => ({ name, key, slug, custom })), [
    { name: "Food", key: "F", slug: "food", custom: false },
    { name: "Transport", key: "T", slug: "transport", custom: false },
  ]);
  assert.deepEqual(categories.slice(-2).map(({ name, key, slug, custom }) => ({ name, key, slug, custom })), [
    { name: "Coffee", key: "C", slug: "custom", custom: true },
    { name: "Pets", key: "P", slug: "custom", custom: true },
  ]);
});
