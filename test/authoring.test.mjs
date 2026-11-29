// Creating marks (with every guard), the actions at the cursor, and the
// pending counts.
import assert from "node:assert/strict";
import { parse } from "../src/core/parser.ts";
import { applyEdits } from "../src/core/edits.ts";
import { buildAuthoring, containerAt, positionInTag } from "../src/core/authoring.ts";
import { editsAtCursor } from "../src/core/cursor.ts";
import { pendingCount, summarizeSource, sortRows, filterRows, totals } from "../src/core/pending.ts";
import { stamp } from "../src/core/writer.ts";

const D = "2026-11-29T10:00:00+08:00";
const Z = { author: "张三", date: D };
const OPT = { stamp: Z, highlightStamp: false };
const DATED = new Date(2026, 10, 29, 10, 0, 0);
const tag = (cls, body) => `<span class="${cls}" author="张三" date="${D}">${body}</span>`;
const ins = (t) => tag("insertion", t);
const del = (t) => tag("deletion", t);
const mark = (t) => `<span class="mark">${t}</span>`;
const cs = (id, body) => `<span class="comment-start" id="${id}" author="李四" date="${D}">${body}</span>`;
const ce = (id) => `<span class="comment-end" id="${id}"></span>`;
const mine = (id) => cs(id, "").replace('author="李四"', 'author="张三"');

/** Run an authoring action on a source and return `{ result, text }`. */
const run = (src, from, to, kind, opt = OPT) => {
  const result = buildAuthoring(parse(src), from, to, kind, opt);
  return { result, text: result.ok ? applyEdits(src, result.edits) : src };
};
const at = (src, needle, occurrence = 0) => {
  let i = -1;
  for (let k = 0; k <= occurrence; k++) i = src.indexOf(needle, i + 1);
  assert.ok(i >= 0, `needle "${needle}" is in the source`);
  return [i, i + needle.length];
};

// ---------------------------------------------------------------- the six kinds
{
  assert.equal(stamp("张三", "date", DATED).date, "2026-11-29");
  // deletion
  let r = run("a旧b", 1, 2, "deletion");
  assert.equal(r.text, `a${del("旧")}b`);
  assert.equal(r.result.cursor, 1 + del("旧").length, "the cursor lands after the mark");
  // highlight has no attributes unless asked
  assert.equal(run("a旧b", 1, 2, "highlight").text, `a${mark("旧")}b`);
  assert.equal(run("a旧b", 1, 2, "highlight", { stamp: Z, highlightStamp: true }).text, `a<span class="mark" author="张三" date="${D}">旧</span>b`);
  // AI text
  assert.equal(run("a旧b", 1, 2, "aitext").text, `a<span class="aitext" author="张三" date="${D}">旧</span>b`);
  // substitution: the old text as a deletion, then an empty insertion for the new one
  r = run("a旧b", 1, 2, "substitution");
  assert.equal(r.text, `a${del("旧")}${ins("")}b`);
  assert.equal(r.text.slice(r.result.cursor - 1, r.result.cursor + 7), `>${ins("").slice(-7)}`, "the cursor is inside the empty insertion");
  // addition at a cursor
  r = run("ab", 1, 1, "addition");
  assert.equal(r.text, `a${ins("")}b`);
  assert.equal(r.text.slice(r.result.cursor - 1, r.result.cursor + 7), `>${ins("").slice(-7)}`);
  // comment on a selection
  r = run("a旧b", 1, 2, "comment");
  assert.equal(r.text, `a${mine("1")}旧${ce("1")}b`);
  assert.equal(r.text[r.result.cursor - 1] + r.text.slice(r.result.cursor, r.result.cursor + 7), "></span>", "the cursor is in the empty body");
  // comment at a cursor: a zero-width pair
  assert.equal(run("ab", 1, 1, "comment").text, `a${mine("1")}${ce("1")}b`);
  // ids continue after the existing ones
  assert.equal(run(`x${cs("7", "有")}y${ce("7")}z`, 0, 0, "comment").text, `${mine("8")}${ce("8")}x${cs("7", "有")}y${ce("7")}z`);

  // Whatever is produced parses back without problems.
  for (const [src, from, to, kind] of [
    ["a旧b", 1, 2, "deletion"], ["a旧b", 1, 2, "highlight"], ["a旧b", 1, 2, "aitext"],
    ["a旧b", 1, 2, "substitution"], ["ab", 1, 1, "addition"], ["a旧b", 1, 2, "comment"], ["ab", 1, 1, "comment"],
  ]) {
    const out = run(src, from, to, kind);
    assert.deepEqual(parse(out.text).problems, [], out.text);
  }
}

// ---------------------------------------------------------------- what is kept as markup
{
  const [a, b] = at("前 a < b && c > d 后 CO<sub>2</sub> [@k1]", "a < b && c > d");
  assert.equal(run("前 a < b && c > d 后 CO<sub>2</sub> [@k1]", a, b, "deletion").text, `前 ${del("a &lt; b &amp;&amp; c &gt; d")} 后 CO<sub>2</sub> [@k1]`);
}

// ---------------------------------------------------------------- guards
{
  const refuse = (src, from, to, kind, refusal) => {
    const r = run(src, from, to, kind);
    assert.equal(r.result.ok, false, `${refusal}: ${src.slice(from, to)} [${from},${to})`);
    assert.equal(r.result.refusal, refusal);
  };
  refuse("ab", 1, 1, "deletion", "needsSelection");
  refuse("ab", 1, 1, "substitution", "needsSelection");
  refuse("ab", 1, 1, "highlight", "needsSelection");
  refuse("ab", 0, 1, "addition", "needsCursor");
  refuse("a `code` b", 3, 5, "deletion", "inCode");
  refuse("a `code` b", 2, 2, "addition", "inCode");
  refuse("第一段\n\n第二段", 2, 5, "deletion", "crossesBlocks");
  refuse("- 列表项文字", 0, 3, "deletion", "blockSyntax");
  refuse("## 标题文字", 0, 3, "deletion", "blockSyntax");
  refuse("> 引用文字", 0, 2, "deletion", "blockSyntax");
  refuse("第一行\n- 第二行像列表", 1, 9, "deletion", "blockSyntax");
  {
    const table = "| a | b |\n| - | - |\n| 1 | 2 |";
    refuse(table, 0, 10, "deletion", "blockSyntax", "a selection that starts at the row begins with the table pipe");
    const [c, d] = at(table, "1 | 2");
    refuse(table, c, d, "deletion", "tablePipes", "spans two cells");
  }

  // A cursor inside a tag or a comment body is refused; one in the text is fine.
  const marked = `a${ins("新")}b${cs("1", "批")}x${ce("1")}c`;
  const p = parse(marked);
  const insertion = p.all[0];
  refuse(marked, insertion.from + 2, insertion.from + 2, "addition", "inTag");
  assert.equal(positionInTag(p, insertion.innerFrom), false, "right after the open tag is text");
  const comment = p.all[1];
  refuse(marked, comment.innerFrom + 1, comment.innerFrom + 1, "addition", "inTag", "inside a comment body");
  refuse(marked, comment.endFrom + 2, comment.endFrom + 2, "addition", "inTag");
  assert.equal(run(marked, comment.startTo, comment.startTo, "addition").text, marked.replace("x", `${ins("")}x`), "the commented text accepts a new mark");

  // Partial overlap with a mark is refused; whole containment is fine either way.
  refuse(marked, 1, insertion.innerTo, "deletion", "overlapsMark");
  refuse(marked, insertion.innerFrom + 1, insertion.to + 1, "deletion", "overlapsMark");
  const nested = run(marked, 0, insertion.to + 1, "highlight");
  assert.equal(nested.text, `${mark(`a${ins("新")}b`)}${cs("1", "批")}x${ce("1")}c`);
  const inner = run(marked, insertion.innerFrom, insertion.innerTo, "highlight");
  assert.equal(inner.text, `a${ins(mark("新"))}b${cs("1", "批")}x${ce("1")}c`);

  // Typing inside an insertion extends it; nothing is added.
  assert.deepEqual(run(marked, insertion.innerFrom + 1, insertion.innerFrom + 1, "addition").result, { ok: true, edits: [], cursor: null });
  // Nothing new goes into deleted text, except a highlight or a comment.
  const deleted = `a${del("旧")}b`;
  const [lo, hi] = at(deleted, "旧");
  refuse(deleted, lo, lo, "addition", "inDeletion");
  refuse(deleted, lo, hi, "substitution", "inDeletion");
  refuse(deleted, lo, hi, "deletion", "inDeletion");
  assert.equal(run(deleted, 1, deleted.length - 1, "highlight").text, `a${mark(del("旧"))}b`);
  assert.equal(run(deleted, 1, deleted.length - 1, "comment").text, `a${mine("1")}${del("旧")}${ce("1")}b`);

  // A selection may contain a whole code span.
  assert.equal(run("a `code` b", 2, 9, "highlight").text, `a ${mark("`code` ")}b`);
  // A list item is markable once the bullet is left out.
  assert.equal(run("- 列表项文字", 2, 5, "deletion").text, `- ${del("列表项")}文字`);
  // A selection inside one table cell.
  const table = "| a | b |\n| - | - |\n| 旧值 | 2 |";
  const [c, d] = at(table, "旧值");
  assert.equal(run(table, c, d, "deletion").text, table.replace("旧值", del("旧值")));

  // containerAt tells which mark's text holds a position.
  assert.equal(containerAt(p, insertion.innerFrom + 1), insertion);
  assert.equal(containerAt(p, comment.startTo), comment, "the commented text belongs to the comment");
  assert.equal(containerAt(p, 0), null);
}

// ---------------------------------------------------------------- actions at the cursor
{
  const src = `甲${ins("新")}乙${del("旧")}丙${mark("高亮")}丁${cs("1", "批")}戊${ce("1")}己`;
  const p = parse(src);
  const posOf = (needle) => src.indexOf(needle);
  const apply = (offset, action) => {
    const r = editsAtCursor(p, offset, action);
    return r.edits ? applyEdits(src, r.edits) : r.none;
  };
  assert.equal(apply(posOf("新"), "accept"), src.replace(ins("新"), "新"));
  assert.equal(apply(posOf("新"), "reject"), src.replace(ins("新"), ""));
  assert.equal(apply(posOf("旧"), "accept"), src.replace(del("旧"), ""));
  assert.equal(apply(posOf("旧"), "reject"), src.replace(del("旧"), "旧"));
  assert.equal(apply(posOf("高亮"), "remove-highlight"), src.replace(mark("高亮"), "高亮"));
  assert.equal(apply(posOf("戊"), "delete-comment"), src.replace(cs("1", "批"), "").replace(ce("1"), ""));
  assert.equal(apply(posOf("甲"), "accept"), "noChange");
  assert.equal(apply(posOf("甲"), "remove-highlight"), "noHighlight");
  assert.equal(apply(posOf("甲"), "strip-aitext"), "noAitext");
  assert.equal(apply(posOf("甲"), "delete-comment"), "noComment");

  // An anchored highlight is not removed on its own; deleting the thread takes it along.
  const anchored = `甲${cs("1", "看")}${mark("这一句")}${ce("1")}乙`;
  const q = parse(anchored);
  assert.equal(editsAtCursor(q, anchored.indexOf("这一句"), "remove-highlight").none, "anchoredHighlight");
  assert.equal(applyEdits(anchored, editsAtCursor(q, anchored.indexOf("看"), "delete-comment").edits), "甲这一句乙");

  // A change with an attached thread takes the thread along.
  const withNote = `甲${cs("1", "为何")}${del("旧")}${ce("1")}乙`;
  assert.equal(applyEdits(withNote, editsAtCursor(parse(withNote), withNote.indexOf("旧"), "accept").edits), "甲乙");
}

// ---------------------------------------------------------------- pending counts
{
  const open = cs("1", "批");
  const close = ce("1");
  const src = [
    `一${ins("新")}${del("旧")}，${mark("高亮")}，<span class="aitext" author="Claude" date="${D}">AI</span>。`,
    `二${open}范围${close}结束`,
    `三${cs("2", "甲")}${mark("锚")}${ce("2")}，${cs("3", "为何")}${del("旧")}${ins("新")}${ce("3")}。`,
  ].join("\n\n");
  const s = summarizeSource(src);
  // changes: insertion, deletion, substitution
  // free threads: #1 and the highlight-anchored #2 — #3 is attached to the substitution
  // highlights: only the unanchored one; "锚" anchors thread #2
  assert.deepEqual(s, { suggestions: 3, comments: 2, highlights: 1 });
  assert.equal(pendingCount(s), 6);
  assert.deepEqual(summarizeSource("没有任何标记的普通笔记。"), { suggestions: 0, comments: 0, highlights: 0 });
  assert.deepEqual(summarizeSource(""), { suggestions: 0, comments: 0, highlights: 0 });

  const rows = sortRows([
    { path: "b.md", suggestions: 1, comments: 0, highlights: 0 },
    { path: "a.md", suggestions: 2, comments: 0, highlights: 0 },
    { path: "c.md", suggestions: 1, comments: 3, highlights: 0 },
  ]);
  assert.deepEqual(rows.map((r) => r.path), ["a.md", "c.md", "b.md"]);
  assert.deepEqual(filterRows(rows, "c"), [rows[1]]);
  assert.deepEqual(totals(rows), { files: 3, suggestions: 4, comments: 3, highlights: 0 });
}

console.log("authoring.test.mjs ok");
