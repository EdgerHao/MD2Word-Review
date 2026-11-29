// Parser: the dialects, nesting, threads, substitutions, malformed input and
// the offset lookups.
import assert from "node:assert/strict";
import {
  parse,
  parseCached,
  findCodeRegions,
  findChangeAt,
  nodeAtOffset,
  jumpTarget,
  changeJumpTargets,
  decodeEntities,
  contextSnippet,
} from "../src/core/parser.ts";

const D = "2026-11-29T10:00:00+08:00";
const ins = (t, a = "张三", d = D) => `<span class="insertion" author="${a}" date="${d}">${t}</span>`;
const del = (t, a = "张三", d = D) => `<span class="deletion" author="${a}" date="${d}">${t}</span>`;
const mark = (t) => `<span class="mark">${t}</span>`;
const ai = (t, a = "Claude") => `<span class="aitext" author="${a}" date="${D}">${t}</span>`;
const cs = (id, body, a = "李四") =>
  `<span class="comment-start" id="${id}" author="${a}" date="${D}">${body}</span>`;
const ce = (id) => `<span class="comment-end" id="${id}"></span>`;

const kindsOf = (parsed) => parsed.all.map((n) => n.kind);
const shapeOf = (parsed) =>
  parsed.all.map((n) => `${n.kind}[${n.from},${n.to}) parent=${n.parent} kids=${n.children.join(",")}`);

/** Every node's payload must be exactly the source between its bounds. */
function assertPayloads(parsed) {
  for (const n of parsed.all) {
    assert.equal(parsed.source.slice(n.innerFrom, n.innerTo), n.text, `${n.kind}: payload bounds`);
  }
}

// ---------------------------------------------------------------- six kinds
{
  const src = `A${ins("新增")}B${del("删除")}C${mark("高亮")}D${ai("AI 文本")}E${cs(3, "批注")}锚定${ce(3)}F`;
  const p = parse(src);
  assert.deepEqual(kindsOf(p), ["addition", "deletion", "highlight", "aitext", "comment"]);
  assert.deepEqual(p.topLevel, [0, 1, 2, 3, 4]);
  assertPayloads(p);
  assert.equal(p.all[0].text, "新增");
  assert.equal(p.all[0].metaAuthor, "张三");
  assert.equal(p.all[0].metaDate, D);
  assert.equal(p.all[0].dialect, "rvm");
  assert.equal(p.all[0].raw, `<span class="insertion" author="张三" date="${D}">`);
  assert.equal(p.all[2].metaAuthor, null, "highlight carries no author by default");
  assert.equal(p.all[3].kind, "aitext");
  assert.equal(p.all[4].id, "3");
  assert.equal(p.all[4].text, "批注");
  assert.equal(p.all[4].metaAuthor, "李四");
  assert.equal(src.slice(p.all[4].startTo, p.all[4].endFrom), "锚定");
  assert.equal(p.all[4].endRaw, ce(3));
  assert.equal(p.threads.length, 1);
  assert.deepEqual(p.threads[0].comments, [4]);
  assert.equal(p.threads[0].anchorFrom, p.all[4].startTo);
  assert.equal(p.threads[0].anchorTo, p.all[4].endFrom);
  assert.deepEqual(p.problems, []);
}

// ---------------------------------------------------------------- substitution = adjacent del + ins of the same author
{
  const p = parse(`前${del("旧")}中间${ins("新")}后`);
  assert.deepEqual(kindsOf(p), ["deletion", "addition"], "separated elements stay separate");

  const q = parse(`前${del("旧", "张三")}${ins("新", "张三")}后`);
  assert.deepEqual(kindsOf(q), ["substitution"]);
  const s = q.all[0];
  assert.equal(s.oldText, "旧");
  assert.equal(s.newText, "新");
  assert.equal(q.source.slice(s.innerFrom, s.innerTo), "旧");
  assert.equal(q.source.slice(s.newFrom, s.newTo), "新");
  assert.equal(q.source.slice(s.junction - 7, s.junction), "</span>");
  assert.equal(q.source.slice(s.from, s.to), del("旧", "张三") + ins("新", "张三"));

  const r = parse(`前${del("旧", "甲")}${ins("新", "乙")}后`);
  assert.deepEqual(kindsOf(r), ["deletion", "addition"], "different authors do not merge");

  const both = parse(`${del("a")}${ins("b")}${del("c")}${ins("d")}`);
  assert.deepEqual(kindsOf(both), ["substitution", "substitution"], "two back-to-back pairs");

  const chain = parse(`${del("a")}${del("b")}${ins("c")}`);
  assert.deepEqual(chain.all.map((n) => n.kind), ["deletion", "substitution"]);

  // A pair nested inside an insertion merges as well.
  const nested = parse(`x${ins(`a${del("旧")}${ins("新")}b`)}y`);
  assert.deepEqual(kindsOf(nested), ["addition", "substitution"]);
  assert.equal(nested.all[1].parent, 0);
  assert.deepEqual(nested.all[0].children, [1]);
}

// ---------------------------------------------------------------- nesting
{
  // A comment wrapping an insertion: the thread is not hosted by the change.
  const a = parse(`X${cs(1, "说明")}${ins("新增")}Y${ce(1)}Z`);
  assert.deepEqual(kindsOf(a), ["comment", "addition"]);
  assert.equal(a.all[1].parent, 0);
  assert.deepEqual(a.all[0].children, [1]);
  assert.deepEqual(a.threads[0].comments, [0]);
  assert.equal(a.threads[0].hostChange, null);
  assert.equal(a.threads[0].anchorHighlight, null);

  // A comment inside an insertion: the thread is hosted by the change.
  const b = parse(`X${ins(`前${cs(2, "理由")}文字${ce(2)}后`)}Y`);
  assert.deepEqual(kindsOf(b), ["addition", "comment"]);
  assert.equal(b.all[1].parent, 0);
  assert.equal(b.threads[0].hostChange, 0);
  assert.deepEqual(b.all[0].children, [1]);

  // A comment inside the new part of a substitution is hosted by it.
  const b2 = parse(`X${del("旧")}${ins(`新${cs(6, "为什么")}文字${ce(6)}`)}Y`);
  assert.deepEqual(kindsOf(b2), ["substitution", "comment"]);
  assert.equal(b2.threads[0].hostChange, 0);
  assert.deepEqual(b2.all[0].children, [1]);

  // A highlight exactly covering a comment's range is the thread's anchor.
  const c = parse(`X${cs(4, "看这里")}${mark("这一句")}${ce(4)}Y`);
  assert.deepEqual(kindsOf(c), ["comment", "highlight"]);
  assert.equal(c.threads[0].anchorHighlight, 1);

  // A highlight that only partly overlaps the range is a plain child.
  const d = parse(`X${cs(5, "看这里")}前${mark("这一句")}后${ce(5)}Y`);
  assert.equal(d.threads[0].anchorHighlight, null);
  assert.equal(d.all[1].parent, 0);

  // Deep nesting.
  const e = parse(`x${ins(`a${del("b")}c`)}y`);
  assert.deepEqual(kindsOf(e), ["addition", "deletion"]);
  assert.equal(e.all[1].parent, 0);
  assert.equal(e.all[0].parent, -1);
  assert.deepEqual(e.topLevel, [0]);

  // A thread inside a comment.
  const f = parse(`x${cs(1, "外")}${cs(2, "内")}${ins("文字")}${ce(2)}${ce(1)}y`);
  assert.deepEqual(kindsOf(f), ["comment", "comment", "addition"]);
  assert.equal(f.all[1].parent, 0, "the inner thread's root is a child of the outer comment");
  assert.equal(f.all[2].parent, 1);
  assert.equal(f.threads.length, 2);
}

// ---------------------------------------------------------------- threads
{
  const src = `前${cs(1, "第一条")}${cs(2, "回复")}${cs(3, "再回复")}范围${ce(1)}${ce(2)}${ce(3)}后`;
  const p = parse(src);
  assert.equal(p.all.length, 3);
  assert.equal(p.threads.length, 1, "same range → one thread");
  assert.deepEqual(p.threads[0].comments, [0, 1, 2]);
  assert.deepEqual(p.commentThread, [0, 0, 0]);
  assert.equal(p.all[1].parent, -1, "a reply is a sibling of its root");
  assert.equal(p.all[2].parent, -1);
  assert.equal(p.threads[0].from, p.all[0].from);
  assert.equal(p.threads[0].to, p.all[2].to);
  assert.deepEqual(p.all[0].text.split(""), [..."第一条"]);
  assert.equal(p.all[2].metaAuthor, "李四");

  // Zero-width thread.
  const z = parse(`前${cs(7, "零宽")}${ce(7)}后`);
  assert.equal(z.threads[0].anchorFrom, z.threads[0].anchorTo);

  // A comment spanning two paragraphs.
  const m = parse(`一${cs(8, "跨段")}段\n\n二段${ce(8)}\n\n三`);
  assert.equal(m.all.length, 1);
  assert.equal(m.all[0].kind, "comment");
  assert.equal(m.all[0].parent, -1);
  assert.equal(m.threads[0].anchorTo - m.threads[0].anchorFrom, "段\n\n二段".length);
}

// ---------------------------------------------------------------- a thread as it comes back from Word
{
  // Pandoc nests the end elements of two comments on the same range.
  const outer = '<span class="comment-end" id="1"><span class="comment-end" id="2"></span></span>';
  const nested = `x${cs(1, "甲")}${cs(2, "乙")}文字${outer}y`;
  const p = parse(nested);
  assert.deepEqual(p.problems, []);
  assert.equal(p.all.length, 2);
  assert.equal(p.threads.length, 1, "still one thread");
  assert.deepEqual(p.threads[0].comments, [0, 1]);
  assert.equal(nested.slice(p.threads[0].anchorFrom, p.threads[0].anchorTo), "文字");
  assert.equal(p.all[0].endFrom, nested.indexOf(outer));
  assert.equal(p.all[0].to, nested.indexOf("y"));
  assert.equal(p.all[1].endFrom, nested.indexOf(outer) + outer.indexOf("<span", 1), "the inner end element");
  assert.ok(p.all[1].to < p.all[0].to, "the inner end element closes first");
  assert.equal(p.all[1].from, 1 + cs(1, "甲").length, "but its start element is the second one in the row");
}

// ---------------------------------------------------------------- code regions and frontmatter are literal
{
  const src = [
    "---",
    `note: ${ins("属性里")}`,
    "---",
    "",
    "```md",
    ins("代码块里"),
    "```",
    "",
    `行内代码 \`${ins("行内")}\` 之后 ${ins("行外")}`,
    "",
    "    " + ins("缩进代码"),
    "",
    `结尾 ${cs(1, "批注")}x${ce(1)}`,
  ].join("\n");
  const p = parse(src);
  const texts = p.all.filter((n) => n.kind === "addition").map((n) => n.text);
  assert.deepEqual(texts, ["行外"]);
  assert.equal(p.threads.length, 1);

  // A lone backtick is literal and does not swallow the rest of the line.
  const lone = parse(`a \` b ${ins("仍然有效")}`);
  assert.deepEqual(lone.all.map((n) => n.text), ["仍然有效"]);

  const regions = findCodeRegions("x `a<b` y\n\n```js\nlet a = 1;\n```\n");
  assert.equal(regions.length, 2);
}

// ---------------------------------------------------------------- Pandoc bracketed spans (read-only dialect)
{
  const src =
    `A[旧]{.deletion author="张三" date="${D}"}[新]{.insertion author="张三" date="${D}"}` +
    `C[D]{.mark}E[批注]{.comment-start id="9" author="李四" date="${D}"}锚[]{.comment-end id="9"}F`;
  const p = parse(src);
  assert.deepEqual(kindsOf(p), ["substitution", "highlight", "comment"]);
  assert.ok(p.all.every((n) => n.dialect === "pm"));
  assert.equal(p.all[0].oldText, "旧");
  assert.equal(p.all[0].newText, "新");
  assert.equal(p.all[0].metaAuthor, "张三");
  assert.equal(p.all[2].id, "9");
  assert.equal(p.all[2].metaAuthor, "李四");
  assert.equal(src.slice(p.all[2].startTo, p.all[2].endFrom), "锚");
  assertPayloads(p);

  assert.deepEqual(
    parse(`A[新增]{.insertion author="张三"}[删除]{.deletion author="张三"}C`).all.map((n) => n.kind),
    ["addition", "deletion"],
    "addition then deletion is not a substitution",
  );
  const r = parse(`A[引用见 [@k1] 与 [链接](u)]{.insertion author="张三"}B`);
  assert.equal(r.all[0].text, "引用见 [@k1] 与 [链接](u)");
  // What Pandoc does not treat as a tracked change is not a mark here either.
  const notMark = parse(`A[普通]{.other}B[两个类]{.insertion .other}C[无属性]{.insertion .x}D`);
  assert.deepEqual(notMark.all, []);
  // A bare word in the attribute block is a key with an empty value (Pandoc's rule), so the class list is still one.
  const bare = parse(`A[文字]{.insertion foo}B`);
  assert.equal(bare.all[0].kind, "addition");
  assert.deepEqual(bare.all[0].metaAttrs, { foo: "" });
}

// ---------------------------------------------------------------- malformed input never throws and never invents marks
{
  const cases = {
    "unclosed across a blank line": `a <span class="insertion" author="张三" date="${D}">没闭合\n\nb </span> c`,
    "unclosed at end of file": `a <span class="insertion" author="张三" date="${D}">没闭合`,
    "unterminated comment start": `a <span class="comment-start" id="1" author="李四" date="${D}">无终点 b`,
    "orphan comment end": `a ${ce(4)} b`,
    "repeated ids pair in order": `a ${cs(1, "甲")}x${ce(1)} b ${cs(1, "乙")}y${ce(1)} c`,
    "extra class": `a <span class="insertion foo">x</span> b`,
    "crossing ranges": `a ${ins(`x${cs(1, "甲")}y`)}z${ce(1)}c`,
    "plain span around a mark": `a <span class="x">${ins("里面")}</span> b`,
    "plain span before a mark": `a <span class="x">p</span>${ins("后面")} b`,
    "bare angle brackets": `a < b && c > d ${ins("有效")}`,
    "self-closing span": `a <span class="insertion"/> b`,
    "uppercase tag": `a <SPAN CLASS="insertion">大写</SPAN> b`,
    "html comment hiding a tag": `a <!-- ${ins("注释里")} --> ${ins("注释外")}`,
    autolink: `a <https://example.com> ${ins("链接后")}`,
    "empty string": "",
    "only text": "没有任何标记的普通段落。",
    "stray close only": "a </span> b",
  };
  const expected = {
    "unclosed across a blank line": [],
    "unclosed at end of file": [],
    "unterminated comment start": [],
    "orphan comment end": [],
    "repeated ids pair in order": ["comment", "comment"],
    "extra class": [],
    "crossing ranges": ["addition"],
    "plain span around a mark": ["addition"],
    "plain span before a mark": ["addition"],
    "bare angle brackets": ["addition"],
    "self-closing span": [],
    "uppercase tag": ["addition"],
    "html comment hiding a tag": ["addition"],
    autolink: ["addition"],
    "empty string": [],
    "only text": [],
    "stray close only": [],
  };
  for (const [name, src] of Object.entries(cases)) {
    const p = parse(src);
    assert.deepEqual(kindsOf(p), expected[name], `${name}\n${shapeOf(p).join("\n")}`);
    assertPayloads(p);
    for (const node of p.all) {
      assert.equal(src.slice(node.from, node.to).length, node.to - node.from);
    }
  }
  const clean = [
    "plain span around a mark",
    "bare angle brackets",
    "repeated ids pair in order",
    "autolink",
    "self-closing span",
    "uppercase tag",
    "html comment hiding a tag",
    "stray close only",
  ];
  const dirty = [
    "unclosed across a blank line",
    "unclosed at end of file",
    "unterminated comment start",
    "orphan comment end",
    "crossing ranges",
  ];
  for (const name of clean) assert.deepEqual(parse(cases[name]).problems, [], name);
  for (const name of dirty) assert.ok(parse(cases[name]).problems.length > 0, name);

  // Repeated ids pair in order: two distinct threads.
  assert.equal(parse(cases["repeated ids pair in order"]).threads.length, 2);
}

// ---------------------------------------------------------------- entities, spaces, single quotes
{
  const p = parse(`a <span class='deletion' author='O&#39;Neil &amp; Co' date='${D}'>x &lt; y &amp; z</span>b`);
  assert.equal(p.all[0].metaAuthor, "O'Neil & Co");
  assert.equal(decodeEntities(p.all[0].text), "x < y & z");
  assert.equal(decodeEntities("&#169; &#x1F600; &unknown; &amp"), "© 😀 &unknown; &amp");

  const spaces = parse(`前${ins(" 新增 ")}后`);
  assert.equal(spaces.all[0].text, " 新增 ");

  const multi = parse(`前${ins("第一行\n第二行")}后`);
  assert.equal(multi.all[0].text, "第一行\n第二行");
  assert.equal(multi.all[0].kind, "addition");

  const attrs = parse(`<span class="insertion" data-x="1" AUTHOR="大写键">t</span>`);
  assert.equal(attrs.all[0].metaAuthor, "大写键");
  assert.deepEqual(attrs.all[0].metaAttrs, { "data-x": "1", author: "大写键" });
}

// ---------------------------------------------------------------- lookups
{
  const src = `甲${ins("一")}乙${del("二")}${ins("三")}丙${cs(1, "批")}丁${ce(1)}戊`;
  const p = parse(src);
  assert.deepEqual(kindsOf(p), ["addition", "substitution", "comment"]);

  const first = p.all[0];
  assert.equal(nodeAtOffset(p, first.innerFrom + 1), first);
  assert.equal(nodeAtOffset(p, first.innerTo), first, "inside the close tag is still inside the mark");
  assert.equal(nodeAtOffset(p, first.to), null, "the close tag's end is outside the mark");
  assert.equal(nodeAtOffset(p, 0), null);
  assert.equal(findChangeAt(p, first.innerTo), first, "ends inclusive");
  assert.equal(findChangeAt(p, first.from), first);
  assert.equal(findChangeAt(p, p.all[1].innerFrom), p.all[1]);
  assert.equal(findChangeAt(p, p.all[2].innerFrom + 1), null, "inside a comment is not a change");

  const targets = changeJumpTargets(p);
  assert.equal(targets.length, 2);
  assert.equal(jumpTarget(targets, 0, "next"), targets[0]);
  assert.equal(jumpTarget(targets, targets[1], "next"), targets[0], "wraps around");
  assert.equal(jumpTarget(targets, targets[0], "previous"), targets[1]);
  assert.equal(jumpTarget([], 0, "next"), null);

  assert.equal(contextSnippet(src, first.from, first.to, 2), "甲一乙…");
  assert.ok(!contextSnippet(src, first.from, first.to, 200).includes("<span"));

  assert.equal(parseCached(src), parseCached(src), "parseCached returns the same object for the same source");
}

// ---------------------------------------------------------------- performance on a thesis-sized document
{
  let big = "";
  for (let i = 0; i < 2000; i++) {
    big += `第${i}段：${ins("新增内容" + i)}与${del("删除内容")}以及${cs(i % 300, "批注" + i)}锚定文字${ce(i % 300)}。\n\n`;
  }
  const started = performance.now();
  const p = parse(big);
  const ms = performance.now() - started;
  assert.ok(p.all.length > 5000, `expected thousands of marks, got ${p.all.length}`);
  assert.equal(p.problems.length, 0, "nothing malformed in a generated document");
  // Top-level marks never overlap.
  let lastEnd = -1;
  for (const idx of p.topLevel) {
    assert.ok(p.all[idx].from >= lastEnd, "top-level marks are disjoint and ordered");
    lastEnd = p.all[idx].to;
  }
  assert.ok(ms < 400, `parsing a ${big.length}-character document took ${ms.toFixed(0)} ms`);
}

console.log("parser.test.mjs ok");
