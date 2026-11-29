// Test runner: every test/*.test.mjs is a plain Node script that throws on
// failure. They import the TypeScript sources directly (Node >= 22.6 strips
// types natively), so there is no build step before `npm test`.
import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const only = process.argv[2];
const files = readdirSync(here)
  .filter((f) => f.endsWith(".test.mjs") && (!only || f.includes(only)))
  .sort();

let failed = 0;
for (const f of files) {
  const started = Date.now();
  const result = spawnSync(process.execPath, ["--import", path.join(here, "preload.mjs"), path.join(here, f)], { stdio: "inherit" });
  const ms = Date.now() - started;
  if (result.status === 0) {
    console.log(`  ✓ ${f} (${ms} ms)`);
  } else {
    failed++;
    console.error(`  ✗ ${f} — exit ${result.status}`);
  }
}
console.log(`${files.length - failed}/${files.length} test files passed`);
process.exit(failed ? 1 : 0);
