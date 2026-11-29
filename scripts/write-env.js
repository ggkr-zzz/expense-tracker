#!/usr/bin/env node
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const output = resolve(root, "public/js/env.js");
const pin = process.env.EXPENSE_TRACKER_PIN;
const env = typeof pin === "string" ? { ACCESS_PIN: pin } : {};

await mkdir(dirname(output), { recursive: true });
await writeFile(output, `window.EXPENSE_TRACKER_ENV = Object.freeze(${JSON.stringify(env)});\n`);
