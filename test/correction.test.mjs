// Correction mode: edits that would cut a tag are extended to the whole tag.
import assert from "node:assert/strict";
import { correctEdit, intersectingTags } from "../src/core/correction.ts";

const D = "2026-12-01";
const ins = (t) => `<span class="insertion" author="Dr.Hao" date="${D}">${t}</span>`;
const src = `甲${ins("新增")}乙。`;

// An edit wholly inside the payload does not touch any tag.
assert.deepEqual(intersectingTags(src, src.indexOf("新增"), src.indexOf("新增") + 2), []);
assert.equal(correctEdit(src, { from: src.indexOf("新增"), to: src.indexOf("新增") + 1, insert: "" }).adjusted, false);

// A deletion that cuts the opening tag is extended to cover it entirely.
const openStart = src.indexOf('<span class="insertion"');
const cut = { from: openStart + 5, to: openStart + 12, insert: "" };
const fixed = correctEdit(src, cut);
assert.equal(fixed.adjusted, true);
assert.equal(fixed.op.from, openStart);
assert.ok(fixed.op.to >= src.indexOf(">") + 1, "covers the whole opening tag");
assert.ok(fixed.touched.length >= 1);

// A deletion spanning the payload and the closing tag extends past the tag.
const closeStart = src.indexOf("</span>");
const cut2 = { from: src.indexOf("新增") + 1, to: closeStart + 3, insert: "" };
const fixed2 = correctEdit(src, cut2);
assert.equal(fixed2.adjusted, true);
assert.ok(fixed2.op.to >= closeStart + "</span>".length, "covers the whole closing tag");

// An edit outside every mark is left alone.
const plain = "普通文字。";
assert.equal(correctEdit(plain, { from: 1, to: 2, insert: "X" }).adjusted, false);
