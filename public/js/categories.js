// Category-list rules. Pure functions: no DOM, no storage.

import { CATEGORIES, CATEGORY_NAMES } from "./config.js";

export const MAX_CATEGORY_NAME_LENGTH = 30;
export const MAX_CUSTOM_CATEGORIES = 12;

export function normalizeCategoryName(value) {
  return String(value ?? "").trim().replace(/\s+/g, " ");
}

const sameName = (name) => normalizeCategoryName(name).toLowerCase();

export function validateCategoryName(value, existingNames = CATEGORY_NAMES) {
  const name = normalizeCategoryName(value);
  if (name === "") return { ok: false, error: "Name the category." };
  if (name.length > MAX_CATEGORY_NAME_LENGTH) return { ok: false, error: `Keep the category to ${MAX_CATEGORY_NAME_LENGTH} characters.` };
  if (new Set(existingNames.map(sameName)).has(sameName(name))) return { ok: false, error: "That category already exists." };
  return { ok: true, name };
}

export function addCategory(customNames, value, builtInNames = CATEGORY_NAMES) {
  if (customNames.length >= MAX_CUSTOM_CATEGORIES) return { ok: false, error: `Keep custom categories to ${MAX_CUSTOM_CATEGORIES}.` };
  const checked = validateCategoryName(value, [...builtInNames, ...customNames]);
  if (!checked.ok) return checked;
  return { ok: true, categories: [...customNames, checked.name], name: checked.name };
}

export function parseCustomCategories(text, builtInNames = CATEGORY_NAMES) {
  if (text === null || text === undefined) return { ok: true, categories: [] };

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, reason: "The saved categories are not valid JSON." };
  }
  if (!Array.isArray(data)) return { ok: false, reason: "The saved categories are not a list." };
  if (data.length > MAX_CUSTOM_CATEGORIES) return { ok: false, reason: `The saved categories list has more than ${MAX_CUSTOM_CATEGORIES} entries.` };

  const categories = [];
  for (const value of data) {
    if (typeof value !== "string") return { ok: false, reason: "A saved category name is not text." };
    const checked = validateCategoryName(value, [...builtInNames, ...categories]);
    if (!checked.ok) return { ok: false, reason: checked.error };
    categories.push(checked.name);
  }
  return { ok: true, categories };
}

export function serializeCustomCategories(categories) {
  return JSON.stringify(categories);
}

function keyFor(name, used) {
  for (const char of name.toUpperCase()) {
    if (/^[A-Z0-9]$/.test(char) && !used.has(char)) {
      used.add(char);
      return char;
    }
  }
  for (const char of "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789") {
    if (!used.has(char)) {
      used.add(char);
      return char;
    }
  }
  return "?";
}

export function buildCategoryList(customNames = []) {
  const usedKeys = new Set(CATEGORIES.map((category) => category.key));
  return [
    ...CATEGORIES.map((category) => ({ ...category, custom: false })),
    ...customNames.map((name) => ({ name, key: keyFor(name, usedKeys), slug: "custom", custom: true })),
  ];
}

export function categoryNames(customNames = []) {
  return buildCategoryList(customNames).map((category) => category.name);
}
