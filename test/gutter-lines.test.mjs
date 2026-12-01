// Gutter line grouping — pure logic.
import assert from "node:assert/strict";
import { lineMarks, isEmptyMarks } from "../src/core/gutter-lines.ts";

const D = "2026-12-01";
const ins = (t) => `<span class="insertion" author="A" date="${D}">${t}</span>`;
const del = (t) => `<span class="deletion" author="A" date="${D}">${t}</span>`;
const cs = (id, b) => `<span class="comment-start" id="${id}" author="A" date="${D}">${b}</span>`;
const ce = (id) => `<span class="comment-end" id="${id}"></span>`;

const src = `第一行${ins("新增")}。\n\n第二行${del("删除")}。\n\n第三行${cs("1", "批注")}正文${ce("1")}。`;
const m = lineMarks(src);
assert.equal(m.changes.get(0)?.length, 1, "line 0 has an insertion");
assert.equal(m.changes.get(2)?.length, 1, "line 2 has a deletion");
assert.equal(m.comments.get(4)?.length, 1, "line 4 has a comment");
assert.equal(m.changes.size, 2);
assert.equal(m.comments.size, 1);
assert.equal(isEmptyMarks(src), false);
assert.equal(isEmptyMarks("普通文字。"), true);

// A reply on the same range is not a separate gutter comment.
const withReply = `甲${cs("1", "批注")}${cs("2", "回复")}乙${ce("1")}${ce("2")}。`;
assert.equal(lineMarks(withReply).comments.get(0)?.length, 1, "one thread, one marker");
