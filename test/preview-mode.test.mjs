// The three preview modes and their cycling rule — pure logic, no Obsidian.
import assert from "node:assert/strict";
import { coerceMode, cycleMode, PREVIEW_MODES } from "../src/preview-mode.ts";

assert.deepEqual(PREVIEW_MODES, ["all", "accept", "reject"]);
assert.equal(cycleMode("all"), "accept");
assert.equal(cycleMode("accept"), "reject");
assert.equal(cycleMode("reject"), "all");
// A full loop returns to the start.
let m = "all";
for (let i = 0; i < PREVIEW_MODES.length; i++) m = cycleMode(m);
assert.equal(m, "all");

// Persisted values are coerced; anything else falls back to the default.
assert.equal(coerceMode("all"), "all");
assert.equal(coerceMode("accept"), "accept");
assert.equal(coerceMode("reject"), "reject");
assert.equal(coerceMode("garbage"), "accept");
assert.equal(coerceMode(undefined), "accept");
assert.equal(coerceMode(null), "accept");
assert.equal(coerceMode("reject", "all"), "reject");
assert.equal(coerceMode(0, "accept"), "accept");
