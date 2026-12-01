// Tracking mode: ordinary edits become RVM marks. Covers input, backspace,
// replacement, paste, lists, own-insertion editing and deletion-mark guards.
import assert from "node:assert/strict";
import { trackEdit } from "../src/core/tracking.ts";
import { parse } from "../src/core/parser.ts";

const STAMP = { author: "Dr.Hao", date: "2026-12-01" };
const MINE = "Dr.Hao";
const track = (src, op, author = MINE) => trackEdit(src, op, STAMP, author);
const ins = (t) => `<span class="insertion" author="Dr.Hao" date="2026-12-01">${t}</span>`;
const del = (t) => `<span class="deletion" author="Dr.Hao" date="2026-12-01">${t}</span>`;

// ---------------------------------------------------------------- pure insertion
{
  const r = track("甲乙。", { from: 1, to: 1, insert: "新增" });
  assert.equal(r.source, `甲${ins("新增")}乙。`);
  assert.equal(r.cursor, 1 + ins("新增").length);
  assert.equal(r.plain, false);
  assert.deepEqual(parse(r.source).problems, []);
}

// ---------------------------------------------------------------- IME / multi-char input stays one mark
{
  const r = track("", { from: 0, to: 0, insert: "中文输入" });
  assert.equal(r.source, ins("中文输入"));
  assert.equal(parse(r.source).all.filter((n) => n.kind === "addition").length, 1);
}

// ---------------------------------------------------------------- backspace: keep the text, wrap as deletion
{
  const r = track("甲乙丙。", { from: 1, to: 2, insert: "" });
  assert.equal(r.source, `甲${del("乙")}丙。`);
  assert.equal(r.cursor, 1 + del("乙").length);
  assert.deepEqual(parse(r.source).problems, []);
}

// ---------------------------------------------------------------- replacement: deletion + insertion
{
  const r = track("甲乙丙。", { from: 1, to: 2, insert: "新" });
  assert.equal(r.source, `甲${del("乙")}${ins("新")}丙。`);
  assert.deepEqual(parse(r.source).problems, []);
  const parsed = parse(r.source);
  assert.equal(parsed.changes.length, 1, "adjacent deletion+insertion is one substitution");
}

// ---------------------------------------------------------------- paste over a selection
{
  const r = track("甲乙丙。", { from: 1, to: 3, insert: "替换内容" });
  assert.equal(r.source, `甲${del("乙丙")}${ins("替换内容")}。`);
  assert.deepEqual(parse(r.source).problems, []);
}

// ---------------------------------------------------------------- typing inside my own insertion extends it, no nesting
{
  const src = `甲${ins("新增")}乙。`;
  const at = src.indexOf("新增") + 2;
  const r = track(src, { from: at, to: at, insert: "内容" });
  assert.equal(r.source, `甲${ins("新增内容")}乙。`);
  assert.equal(r.plain, true);
  assert.deepEqual(parse(r.source).problems, []);
}

// ---------------------------------------------------------------- backspace inside my own insertion shrinks it
{
  const src = `甲${ins("新增")}乙。`;
  const at = src.indexOf("新增") + 1;
  const r = track(src, { from: at, to: at + 1, insert: "" });
  // The deletion of "增" leaves "新" inside the mark.
  assert.equal(r.source, `甲${ins("新")}乙。`);
  assert.equal(r.plain, true);
}

// ---------------------------------------------------------------- an insertion with no author is still mine
{
  const src = '甲<span class="insertion" date="2026-12-01">新增</span>乙。';
  const at = src.indexOf("新增") + 2;
  const r = track(src, { from: at, to: at, insert: "内容" }, "");
  assert.equal(r.source, '甲<span class="insertion" date="2026-12-01">新增内容</span>乙。');
  assert.equal(r.plain, true);
}

// ---------------------------------------------------------------- editing another author's insertion is tracked
{
  const src = `<span class="insertion" author="李四" date="2026-12-01">李四写的</span>。`;
  const at = src.indexOf("李四写的") + 2;
  const r = track(src, { from: at, to: at, insert: "X" });
  assert.ok(r.source.includes("X"));
  assert.equal(r.plain, false, "not my mark → a new tracked insertion");
}

// ---------------------------------------------------------------- typing inside a deletion mark has no effect
{
  const src = `甲${del("删除")}乙。`;
  const at = src.indexOf("删除") + 1;
  const r = track(src, { from: at, to: at, insert: "X" });
  assert.equal(r.source, src);
  assert.equal(r.plain, false);
  const r2 = track(src, { from: at, to: at + 1, insert: "" });
  assert.equal(r2.source, src);
}

// ---------------------------------------------------------------- backspace over a deletion mark skips it
{
  // The editor-side cursor rules skip the span; here we only assert the core
  // does not nest a new deletion when the range is inside the existing one.
  const src = `甲${del("删除")}乙。`;
  const a = src.indexOf("删除");
  const r = track(src, { from: a, to: a + 2, insert: "" });
  assert.equal(r.source, src);
}

// ---------------------------------------------------------------- multi-line input: only text, not list markers
{
  const r = track("甲", { from: 1, to: 1, insert: "\n- 列表项\n第二行" });
  assert.ok(r.source.includes("\n- " + ins("列表项") + "\n"));
  assert.ok(r.source.includes(ins("第二行")));
  assert.ok(!r.source.includes("- " + ins("列表项").replace("<", "")), "list marker is outside the mark");
  assert.deepEqual(parse(r.source).problems, []);
}

// ---------------------------------------------------------------- deletion across a newline keeps the newline plain
{
  // Deleting "乙\n" wraps only the text, leaving the newline as ordinary text.
  const r = track("甲乙\n丙丁", { from: 1, to: 3, insert: "" });
  assert.equal(r.source, `甲${del("乙")}\n丙丁`);
  assert.deepEqual(parse(r.source).problems, []);
}

// ---------------------------------------------------------------- no-op
{
  const r = track("甲乙", { from: 1, to: 1, insert: "" });
  assert.equal(r.source, "甲乙");
  assert.equal(r.plain, true);
}
