// Writer and actions: the strings the plugin writes, and every way a mark is
// resolved, removed, replied to and finalized — plus the round trip through a
// real Pandoc when one is available (env PANDOC, or `pandoc` on PATH).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "../src/core/parser.ts";
import { applyEdits, rebaseEdit, rebaseEdits } from "../src/core/edits.ts";
import {
  commentEnd,
  commentStart,
  escapeAttr,
  escapeMarkupText,
  escapePlain,
  formatDate,
  nextCommentId,
  sanitizeAuthorName,
  stamp,
  UNKNOWN_AUTHOR,
  wrapInsertion,
} from "../src/core/writer.ts";
import {
  appendReplyEdits,
  commentOnChangeEdits,
  DEFAULT_FINALIZE,
  deleteCommentEdits,
  deleteThreadEdits,
  editCommentEdit,
  finalizeEdits,
  renderClean,
  resolveAllEdits,
  resolveChangeEdits,
  resolveRange,
  summarizeFinalize,
  unwrapEdit,
} from "../src/core/actions.ts";

const D = "2026-11-29T10:00:00+08:00";
const Z = { author: "张三", date: D };
const L = { author: "李四", date: D };
const ins = (t) => wrapInsertion(t, Z);
const del = (t) => `<span class="deletion" author="张三" date="${D}">${t}</span>`;
const mark = (t) => `<span class="mark">${t}</span>`;
const ai = (t) => `<span class="aitext" author="Claude" date="${D}">${t}</span>`;
const cs = (id, body, a = L) => commentStart(id, body, a);
const ce = (id) => commentEnd(id);
const kinds = (p) => p.all.map((n) => n.kind);

/** Run an action that takes the parse result plus extra arguments. */
const act = (fn) => (src, ...args) => applyEdits(src, fn(parse(src), ...args));

// ---------------------------------------------------------------- writer
{
  assert.equal(escapeAttr('a "b" <c> & d'), "a &quot;b&quot; &lt;c&gt; &amp; d");
  assert.equal(escapePlain("a < b && c > d"), "a &lt; b &amp;&amp; c &gt; d");
  assert.equal(escapeMarkupText("a < b && c > d"), "a &lt; b &amp;&amp; c &gt; d");
  assert.equal(escapeMarkupText("CO<sub>2</sub> 与 *R*<sub>o</sub>"), "CO<sub>2</sub> 与 *R*<sub>o</sub>");
  assert.equal(escapeMarkupText("已转义 &lt; 与 &amp; 和 &#169;"), "已转义 &lt; 与 &amp; 和 &#169;");
  assert.equal(escapeMarkupText("`a < b && c > d` 之后 < x"), "`a < b && c > d` 之后 &lt; x");
  assert.equal(escapeMarkupText("[@k1] [[双链]] ![图](x.png) <!-- 注释 -->"), "[@k1] [[双链]] ![图](x.png) <!-- 注释 -->");
  assert.equal(escapeMarkupText("引用 [@zhang2020; @li2021]"), "引用 [@zhang2020; @li2021]");
  // A known inline tag is kept as markup; anything that merely looks like a tag is escaped,
  // because Pandoc would drop it as raw HTML together with the text inside.
  assert.equal(escapeMarkupText("<未闭合 <span class=\"x\">"), "&lt;未闭合 <span class=\"x\">");
  assert.equal(escapeMarkupText("<https://example.com> 之后"), "<https://example.com> 之后");
  assert.equal(escapeMarkupText("x<y 且 z>w"), "x&lt;y 且 z&gt;w");
  assert.equal(escapeMarkupText("温度<i 且 压力>j"), "温度&lt;i 且 压力&gt;j");
  assert.equal(escapeMarkupText("<custom data-x=\"1\">"), "&lt;custom data-x=\"1\"&gt;");
  assert.equal(escapeMarkupText("<SUB>大写</SUB> 与 </br>"), "<SUB>大写</SUB> 与 </br>");
  assert.equal(wrapInsertion("新增 a < b", Z), `<span class="insertion" author="张三" date="${D}">新增 a &lt; b</span>`);
  assert.equal(wrapInsertion("新增 <b>粗</b>", Z), `<span class="insertion" author="张三" date="${D}">新增 <b>粗</b></span>`);

  const t = new Date(2026, 10, 29, 10, 0, 0);
  assert.equal(formatDate("date", t), "2026-11-29");
  assert.match(formatDate("datetime", t), /^2026-11-29T10:00:00(?:Z|[+-]\d{2}:\d{2})$/);

  assert.equal(sanitizeAuthorName("  张三\n "), "张三");
  assert.equal(sanitizeAuthorName('J. "Joe" O\'Neil'), 'J. "Joe" O\'Neil');
  assert.deepEqual(stamp("", "date", t), { author: null, date: "2026-11-29" });
  assert.deepEqual(stamp(" 张三 ", "date", t), { author: "张三", date: "2026-11-29" });

  assert.equal(nextCommentId([]), "1");
  assert.equal(nextCommentId(["1", "7", "3"]), "8");
  assert.equal(nextCommentId(["abc", "12"]), "13");
  assert.equal(cs("5", '说 <明> & "理"'), `<span class="comment-start" id="5" author="李四" date="${D}">说 &lt;明&gt; &amp; "理"</span>`);
  assert.equal(ce("5"), '<span class="comment-end" id="5"></span>');
  // A comment always carries an author, so Pandoc never writes an invalid comments.xml.
  assert.equal(commentStart("1", "x", { author: null, date: null }), `<span class="comment-start" id="1" author="${UNKNOWN_AUTHOR}">x</span>`);

  // What the writer produces is what the parser reads back.
  const round = parse(`a${ins("新增")}b${del("删除")}c${mark("高亮")}d${ai("AI")}e${cs("3", "批注")}锚${ce("3")}f`);
  assert.deepEqual(kinds(round), ["addition", "deletion", "highlight", "aitext", "comment"]);
  assert.deepEqual(round.problems, []);
}

// ---------------------------------------------------------------- accept / reject single changes
{
  const resolve = act((p, node, action = "accept") => resolveChangeEdits(p, node, action));
  const first = (src, kind) => parse(src).all.find((n) => n.kind === kind);

  assert.equal(resolve(`a${ins("新")}b`, first(`a${ins("新")}b`, "addition")), "a新b");
  assert.equal(resolve(`a${ins("新")}b`, first(`a${ins("新")}b`, "addition"), "reject"), "ab");
  assert.equal(resolve(`a${del("旧")}b`, first(`a${del("旧")}b`, "deletion")), "ab");
  assert.equal(resolve(`a${del("旧")}b`, first(`a${del("旧")}b`, "deletion"), "reject"), "a旧b");

  const sub = `a${del("旧")}${ins("新")}b`;
  assert.equal(kinds(parse(sub))[0], "substitution");
  assert.equal(resolve(sub, first(sub, "substitution")), "a新b");
  assert.equal(resolve(sub, first(sub, "substitution"), "reject"), "a旧b");

  // The rest of the note is copied byte for byte.
  const busy = `前文 <span class="x">保持</span> &amp; 原样\n\na${ins("新")}b\n\n![[图片.png]] [@k1] 结束`;
  assert.equal(resolve(busy, first(busy, "addition")), busy.replace(ins("新"), "新"));

  // Content keeps its markup: entities, subscripts, citations, links, code.
  const rich = `a${ins("CO<sub>2</sub> 与 [@k1] 及 [链](u) 和 `code` &lt; 和 &lt;b&gt;")}b`;
  assert.equal(resolve(rich, first(rich, "addition")), "aCO<sub>2</sub> 与 [@k1] 及 [链](u) 和 `code` &lt; 和 &lt;b&gt;b");

  // Leading and trailing spaces inside a mark survive.
  const spaced = `前${ins(" 新增 ")}后`;
  assert.equal(resolve(spaced, first(spaced, "addition")), "前 新增 后");

  // Nested changes resolve the same way as their parent.
  const nested = `x${ins(`a${del("b")}c`)}y`;
  assert.equal(resolve(nested, first(nested, "addition")), "xacy");
  assert.equal(resolve(nested, first(nested, "addition"), "reject"), "xy");

  // PM-dialect marks resolve with the same functions.
  const pmSrc = `a[旧]{.deletion author="张三" date="${D}"}[新]{.insertion author="张三" date="${D}"}b`;
  assert.equal(resolve(pmSrc, first(pmSrc, "substitution")), "a新b");
  const pmHl = `a[D]{.mark}b`;
  assert.equal(act((p) => [unwrapEdit(p.all[0])])(pmHl), "aDb");
}

// ---------------------------------------------------------------- highlights and AI text
{
  const strip = act((p, n) => [unwrapEdit(n)]);
  assert.equal(strip(`a${mark("高亮")}b`, parse(`a${mark("高亮")}b`).all[0]), "a高亮b");
  assert.equal(strip(`a${ai("AI")}b`, parse(`a${ai("AI")}b`).all[0]), "aAIb");
}

// ---------------------------------------------------------------- comments: nested and wrapping
{
  const resolve = act((p, node, action = "accept") => resolveChangeEdits(p, node, action));

  // A comment inside an insertion explains it: resolving the insertion takes it along.
  const inside = `x${ins(`前${cs("2", "理由")}文字${ce("2")}后`)}y`;
  {
    const p = parse(inside);
    const change = p.all.find((n) => n.kind === "addition");
    assert.equal(p.threads[0].hostChange, p.all.indexOf(change));
    assert.equal(resolve(inside, change), "x前文字后y");
    assert.equal(resolve(inside, change, "reject"), "xy");
  }

  // A comment wrapped exactly around a change is attached to it as well.
  const wrapped = `x${cs("1", "为什么")}${del("旧")}${ins("新")}${ce("1")}y`;
  {
    const p = parse(wrapped);
    const change = p.all.find((n) => n.kind === "substitution");
    assert.equal(p.threads[0].hostChange, p.all.indexOf(change));
    assert.equal(resolve(wrapped, change), "x新y");
    assert.equal(resolve(wrapped, change, "reject"), "x旧y");
  }

  // A comment that merely contains a change stays; its range shrinks with the change.
  const around = `x${cs("1", "备注")}前${ins("新")}后${ce("1")}y`;
  {
    const p = parse(around);
    assert.equal(p.threads[0].hostChange, null);
    const change = p.all.find((n) => n.kind === "addition");
    assert.equal(resolve(around, change), `x${cs("1", "备注")}前新后${ce("1")}y`);
    assert.equal(resolve(around, change, "reject"), `x${cs("1", "备注")}前后${ce("1")}y`);
    assert.equal(parse(resolve(around, change, "reject")).threads.length, 1);
  }

  // A thread wrapped exactly around a change is that change's rationale, replies or not: it goes with it.
  const wrappedThread = `x${cs("1", "甲")}${cs("2", "乙")}${del("旧")}${ce("1")}${ce("2")}y`;
  {
    const p = parse(wrappedThread);
    assert.equal(p.threads.length, 1);
    assert.equal(p.threads[0].comments.length, 2);
    const change = p.all.find((n) => n.kind === "deletion");
    assert.equal(p.threads[0].hostChange, p.all.indexOf(change));
    assert.equal(resolve(wrappedThread, change), "xy");
    assert.equal(resolve(wrappedThread, change, "reject"), "x旧y");
  }

  // A thread whose range is wider than the change merely contains it, and stays.
  const widerThread = `x${cs("1", "甲")}${cs("2", "乙")}${del("旧")}后${ce("1")}${ce("2")}y`;
  {
    const p = parse(widerThread);
    assert.equal(p.threads[0].hostChange, null);
    assert.equal(
      resolve(widerThread, p.all.find((n) => n.kind === "deletion")),
      `x${cs("1", "甲")}${cs("2", "乙")}后${ce("1")}${ce("2")}y`,
    );
  }

  // Two comments on a highlighted sentence share the anchor.
  const anchoredPair = `x${cs("1", "甲")}${cs("2", "乙")}${mark("这一句")}${ce("1")}${ce("2")}y`;
  {
    const p = parse(anchoredPair);
    assert.equal(p.threads[0].comments.length, 2);
    assert.equal(p.threads[0].anchorHighlight, p.all.findIndex((n) => n.kind === "highlight"));
    assert.equal(act((_p, ti) => deleteThreadEdits(_p, ti))(anchoredPair, 0), "x这一句y");
  }
}

// ---------------------------------------------------------------- accept all / reject all / selection
{
  const open = cs("1", "批注");
  const close = ce("1");
  const src = [
    `一${ins("新")}段，${del("旧")}文字，${mark("高亮")}，${ai("AI")}。`,
    `二${open}范围${close}结束`,
    `三${del("旧")}${ins("新")}尾。`,
  ].join("\n\n");
  const p = parse(src);
  assert.deepEqual(p.problems, [], "the fixture is well-formed");

  const accepted = applyEdits(src, resolveAllEdits(p, "accept"));
  assert.equal(accepted, `一新段，文字，${mark("高亮")}，${ai("AI")}。\n\n二${open}范围${close}结束\n\n三新尾。`);
  const rejected = applyEdits(src, resolveAllEdits(p, "reject"));
  assert.equal(rejected, `一段，旧文字，${mark("高亮")}，${ai("AI")}。\n\n二${open}范围${close}结束\n\n三旧尾。`);
  // Comments and highlights survive both; resolving again changes nothing.
  assert.deepEqual(resolveAllEdits(parse(accepted), "accept"), []);
  assert.deepEqual(resolveAllEdits(parse(rejected), "reject"), []);

  // With the option on, comments go too.
  const swept = applyEdits(src, resolveAllEdits(p, "accept", null, { stripComments: true }));
  assert.equal(swept, `一新段，文字，${mark("高亮")}，${ai("AI")}。\n\n二范围结束\n\n三新尾。`);

  // Only the top-level marks inside the selection are touched.
  const third = src.indexOf("\n\n三") + 2;
  assert.ok(third > 1, "the third paragraph is found");
  assert.equal(applyEdits(src, resolveAllEdits(p, "reject", [third, src.length])), src.slice(0, third) + "三旧尾。");

  // A selection that cuts into a change resolves nothing there.
  const at = src.indexOf("新");
  assert.deepEqual(resolveAllEdits(p, "accept", [at, at + 1]), []);

  // A hosted thread goes with its change under accept-all, a free thread does not.
  const hosted = `a${del("旧")}${ins(`新${cs("5", "为何")}字${ce("5")}`)}b${cs("6", "自由")}x${ce("6")}`;
  assert.equal(applyEdits(hosted, resolveAllEdits(parse(hosted), "accept")), `a新字b${cs("6", "自由")}x${ce("6")}`);
}

// ---------------------------------------------------------------- comment operations
{
  // Delete one message.
  const one = `a${cs("1", "甲")}x${ce("1")}b`;
  assert.equal(act((p) => deleteCommentEdits(p.all[0]))(one), "axb");

  // Delete a thread with an anchor highlight: the highlight goes, the text stays.
  const anchored = `a${cs("1", "看")}${cs("2", "嗯")}${mark("这一句")}${ce("1")}${ce("2")}b`;
  const p = parse(anchored);
  assert.equal(p.threads[0].anchorHighlight, p.all.findIndex((n) => n.kind === "highlight"));
  assert.equal(act((_p, ti) => deleteThreadEdits(_p, ti))(anchored, 0), "a这一句b");

  // Deleting one message of a thread keeps the others and the anchor highlight.
  assert.equal(act((_p) => deleteCommentEdits(_p.all[1]))(anchored), `a${cs("1", "看")}${mark("这一句")}${ce("1")}b`);

  // Edit a body.
  assert.equal(act((_p) => [editCommentEdit(_p.all[0], "新 <内容> & 更长")])(one), `a${cs("1", "新 <内容> & 更长")}x${ce("1")}b`);

  // Reply: the new message shares the range and the thread stays contiguous.
  const replied = act((_p, ti) => appendReplyEdits(_p, ti, "回复", Z))(one, 0);
  assert.equal(replied, `a${cs("1", "甲")}${cs("2", "回复", Z)}x${ce("1")}${ce("2")}b`);
  assert.equal(parse(replied).threads[0].comments.length, 2);
  assert.equal(parse(replied).all[1].metaAuthor, "张三");

  // Twice more, on a zero-width thread.
  const zero = `a${cs("5", "零")}${ce("5")}b`;
  const z1 = act((_p, ti) => appendReplyEdits(_p, ti, "一", Z))(zero, 0);
  assert.equal(z1, `a${cs("5", "零")}${cs("6", "一", Z)}${ce("5")}${ce("6")}b`);
  assert.equal(parse(z1).threads[0].comments.length, 2);
  const z2 = act((_p, ti) => appendReplyEdits(_p, ti, "二", L))(z1, 0);
  assert.equal(z2, `a${cs("5", "零")}${cs("6", "一", Z)}${cs("7", "二", L)}${ce("5")}${ce("6")}${ce("7")}b`);
  assert.equal(parse(z2).threads[0].comments.length, 3);

  // In the nested form a document brings back from Word, deleting one message
  // takes only that message's tags; the other message survives intact.
  const nestedEnds = `a${cs("1", "甲")}${cs("2", "乙")}x<span class="comment-end" id="1"><span class="comment-end" id="2"></span></span>b`;
  {
    const p = parse(nestedEnds);
    assert.equal(p.threads[0].comments.length, 2);
    const deleteOuter = act((_p) => deleteCommentEdits(_p.all[0]))(nestedEnds);
    assert.equal(deleteOuter, `a${cs("2", "乙")}x${ce("2")}b`);
    const deleteInner = act((_p) => deleteCommentEdits(_p.all[1]))(nestedEnds);
    assert.equal(deleteInner, `a${cs("1", "甲")}x${ce("1")}b`);
    assert.equal(act((_p, ti) => deleteThreadEdits(_p, ti))(nestedEnds, 0), "axb");
    // A reply appends after the outermost end element and the thread stays whole.
    const replied = act((_p, ti) => appendReplyEdits(_p, ti, "丙", Z))(nestedEnds, 0);
    assert.equal(
      replied,
      `a${cs(1, "甲")}${cs(2, "乙")}${cs("3", "丙", Z)}x<span class="comment-end" id="1"><span class="comment-end" id="2"></span></span>${ce("3")}b`,
    );
    assert.equal(parse(replied).threads[0].comments.length, 3);
    assert.deepEqual(parse(replied).problems, []);
  }

  // Comment on a change wraps the change.
  const sub = `a${del("旧")}${ins("新")}b`;
  const withNote = act((_p) => commentOnChangeEdits(_p, _p.all[0], "说明", L))(sub);
  assert.equal(withNote, `a${cs("1", "说明")}${del("旧")}${ins("新")}${ce("1")}b`);
  assert.equal(parse(withNote).threads[0].hostChange, parse(withNote).all.findIndex((n) => n.kind === "substitution"));
}

// ---------------------------------------------------------------- finalize and clean copy
{
  const src = `一${ins("新")}${del("旧")}，${mark("高亮")}，${ai("AI")}。\n\n二${cs("1", "批注")}x${ce("1")}y`;
  const p = parse(src);
  const summary = summarizeFinalize(p, DEFAULT_FINALIZE);
  assert.deepEqual(summary, {
    additionsAccepted: 1,
    additionsRejected: 0,
    deletionsAccepted: 0,
    deletionsRejected: 1,
    substitutionsAccepted: 0,
    substitutionsRejected: 0,
    highlights: 1,
    aitext: 1,
    comments: 1,
  });
  // Defaults keep what was written, keep the original where it was cut, and drop every discussion.
  assert.equal(applyEdits(src, finalizeEdits(p, DEFAULT_FINALIZE)), "一新旧，高亮，AI。\n\n二xy");
  const keep = { ...DEFAULT_FINALIZE, stripHighlights: false, stripAitext: false };
  assert.equal(applyEdits(src, finalizeEdits(p, keep)), `一新旧，${mark("高亮")}，${ai("AI")}。\n\n二xy`);
  assert.equal(renderClean(p, "accept"), "一新，高亮，AI。\n\n二xy");
  assert.equal(renderClean(p, "reject"), "一旧，高亮，AI。\n\n二xy");
  assert.deepEqual(finalizeEdits(parse("干净的文稿"), DEFAULT_FINALIZE), []);

  // A whole-paragraph insertion and a substitution.
  const whole = `${ins("整段新增")}\n\n甲${del("旧")}${ins("新")}乙`;
  assert.equal(
    applyEdits(whole, finalizeEdits(parse(whole), { ...DEFAULT_FINALIZE, substitutions: "accept" })),
    "整段新增\n\n甲新乙",
  );
}

// ---------------------------------------------------------------- a thread with replies
{
  // With a reply the root's own end element lies inside the thread's extent. The thread is
  // still one unit: dealt with once, whole, from its root.
  const two = `甲${cs("1", "提问")}${cs("2", "回答", Z)}x${ce("1")}${ce("2")}y`;
  assert.equal(parse(two).threads[0].comments.length, 2);
  assert.equal(applyEdits(two, finalizeEdits(parse(two), DEFAULT_FINALIZE)), "甲xy", "finalize drops a thread that has replies");
  assert.equal(applyEdits(two, resolveAllEdits(parse(two), "accept", null, { stripComments: true })), "甲xy");
  assert.equal(renderClean(parse(two), "accept"), "甲xy");
  // Without "strip", accept-all leaves a free thread alone, replied or not.
  assert.equal(applyEdits(two, resolveAllEdits(parse(two), "accept")), two);

  // A change the replied thread is wrapped exactly around: one edit resolves the change and
  // takes the thread with it.
  const wrapped = `a${cs("1", "提问")}${cs("2", "回答", Z)}${del("旧")}${ins("新")}${ce("1")}${ce("2")}b`;
  assert.equal(applyEdits(wrapped, finalizeEdits(parse(wrapped), DEFAULT_FINALIZE)), "a旧b");
  assert.equal(applyEdits(wrapped, finalizeEdits(parse(wrapped), { ...DEFAULT_FINALIZE, substitutions: "accept" })), "a新b");
  assert.equal(applyEdits(wrapped, resolveAllEdits(parse(wrapped), "accept")), "a新b", "the hosted thread goes with its change");
  // The same with a single comment: accepting everything agrees with accepting the change on its own.
  const wrappedOnce = `a${cs("1", "提问")}${del("旧")}${ins("新")}${ce("1")}b`;
  assert.equal(applyEdits(wrappedOnce, resolveAllEdits(parse(wrappedOnce), "accept")), "a新b");
  assert.equal(applyEdits(wrappedOnce, resolveAllEdits(parse(wrappedOnce), "reject")), "a旧b");
  const once = parse(wrappedOnce);
  assert.equal(applyEdits(wrappedOnce, resolveChangeEdits(once, once.all[once.changes[0]], "accept")), "a新b");

  // A change inside a replied thread that is wider than the change: the thread merely contains it.
  const wider = `a${cs("1", "提问")}${cs("2", "回答", Z)}前${ins("新")}后${ce("1")}${ce("2")}b`;
  assert.equal(applyEdits(wider, finalizeEdits(parse(wider), DEFAULT_FINALIZE)), "a前新后b");
  assert.equal(applyEdits(wider, resolveAllEdits(parse(wider), "accept")), `a${cs("1", "提问")}${cs("2", "回答", Z)}前新后${ce("1")}${ce("2")}b`);

  // A replied thread inside a change resolves with it; the text it commented on stays.
  const inside = `a${ins(`前${cs("1", "提问")}${cs("2", "回答", Z)}字${ce("1")}${ce("2")}后`)}b`;
  assert.equal(applyEdits(inside, resolveAllEdits(parse(inside), "accept")), "a前字后b");
  assert.equal(applyEdits(inside, resolveAllEdits(parse(inside), "reject")), "ab");
  assert.equal(applyEdits(inside, finalizeEdits(parse(inside), DEFAULT_FINALIZE)), "a前字后b");
}

// ---------------------------------------------------------------- a plan over a plain range
{
  const src = `a${ins("新")}b${del("旧")}c${mark("高亮")}d`;
  const stripAll = {
    change: () => "accept",
    stripHighlight: () => true,
    stripAitext: () => true,
    stripComment: () => true,
  };
  // The insertion is kept, the deletion dropped, the highlight unwrapped (its text stays).
  assert.equal(applyEdits(src, [resolveRange(parse(src), 0, src.length, stripAll)]), "a新bc高亮d");
  assert.equal(resolveRange(parse(src), 2, 5, stripAll), null, "no mark inside the range → no edit");
  // A range that ends inside a thread's elements leaves the thread whole and copies nothing twice.
  const threaded = `a${cs("1", "甲")}x${ce("1")}b`;
  const cut = resolveRange(parse(threaded), 0, threaded.length - 3, stripAll);
  assert.equal(cut, null);
}

// ---------------------------------------------------------------- rebase
{
  const edit = { from: 3, to: 4, insert: "X", expected: "旧" };
  assert.deepEqual(rebaseEdit("abc旧def", edit), edit, "anchors intact → unchanged");
  assert.equal(rebaseEdit("abc新def", edit), null, "anchor gone and nothing to relocate by → fail closed");
  const anchored = { from: 3, to: 4, insert: "X", expected: "旧", before: "bc" };
  assert.deepEqual(rebaseEdit("zzbc旧def", anchored), { ...anchored, from: 4, to: 5 }, "relocated by its context");
  assert.equal(rebaseEdit("bc旧bc旧", anchored), null, "ambiguous → fail closed");
  assert.deepEqual(rebaseEdits("abc旧def", [edit, anchored]), { edits: [edit, anchored], dropped: 0 });
  assert.deepEqual(rebaseEdits("abc新def", [edit, anchored]), { edits: [], dropped: 2 });
  assert.throws(() => applyEdits("abcdef", [{ from: 1, to: 4, insert: "" }, { from: 3, to: 5, insert: "" }]), /overlapping/);
  assert.equal(applyEdits("abcdef", [{ from: 1, to: 1, insert: "X" }, { from: 3, to: 4, insert: "Y" }]), "aXbcYef");
}

// ---------------------------------------------------------------- round trip through Pandoc
{
  const bin = [process.env.PANDOC, "pandoc"].filter(Boolean).find((candidate) => spawnSync(candidate, ["--version"]).status === 0);
  if (!bin) {
    console.log("  (pandoc not found — round-trip check skipped; set PANDOC to run it)");
  } else {
    console.log(`  round trip with ${spawnSync(bin, ["--version"], { encoding: "utf8" }).stdout.split("\n")[0]}`);
    const dir = mkdtempSync(path.join(tmpdir(), "mwr-"));
    try {
      const src = [
        `页岩润湿性受有机质控制${del("，这一点非常重要")}${ins("，其机理仍有争议")}。`,
        `已有研究证实两者负相关${cs("3", "建议补充交会图")}，接触角随 TOC 升高而增大${ce("3")}。`,
        `化学式${ins("CO<sub>2</sub> 与 *R*<sub>o</sub>")}以及 ${del("SO<sub>4</sub><sup>2-</sup>")}。`,
        `这里${mark("需要重点说明")}，另有${ai("AI 写的句子")}。`,
        `引用见 ${ins("[@zhang2020; @li2021]")}，链接 ${del("[文献](https://example.com)")}。`,
        `空格${ins(" 新增 ")}保留。`,
        `跨段批注${cs("9", "见下段")}开头\n\n继续到第二段<span class="comment-end" id="9"></span>结束。`,
        `回复线程${cs("10", "甲", L)}${cs("11", "乙", Z)}文字${ce("10")}${ce("11")}。`,
        `- 列表项 ${del("旧")} ${ins("新")}`,
        "| 样品 | 值 |\n| --- | --- |\n| A35 | " + ins("1.25") + " |",
        `## 标题 ${ins("标题内新增")}`,
        `<span class="insertion" author="张三" date="${D}">段首即新增：整段。</span>`,
      ].join("\n\n");
      const md = path.join(dir, "a.md");
      const docx = path.join(dir, "a.docx");
      const back = path.join(dir, "back.md");
      writeFileSync(md, src);
      // The same filter the real export chains use, so `<sub>`/`<sup>` survive the docx writer.
      const subSup = fileURLToPath(new URL("./fixtures/sub-sup.lua", import.meta.url));
      const toDocx = spawnSync(bin, [md, "-f", "markdown-subscript-superscript", "--lua-filter", subSup, "-t", "docx", "-o", docx], { encoding: "utf8" });
      assert.equal(toDocx.status, 0, toDocx.stderr);
      const toMd = spawnSync(bin, [docx, "-f", "docx", "-t", "gfm", "--track-changes=all", "--wrap=none", "-o", back], { encoding: "utf8" });
      assert.equal(toMd.status, 0, toMd.stderr);

      // The Word file holds real revisions and real comments, with authors and dates.
      const part = (name) => spawnSync("unzip", ["-p", docx, name], { encoding: "utf8", maxBuffer: 1 << 26 }).stdout;
      const document = part("word/document.xml");
      const comments = part("word/comments.xml");
      assert.ok(document.includes("<w:ins "), "insertions are tracked changes");
      assert.ok(document.includes("<w:del ") && document.includes("<w:delText"), "deletions are tracked changes");
      assert.ok(document.includes('w:author="张三"') && document.includes(`w:date="${D}"`), "author and date travel");
      assert.ok(document.includes('<w:commentRangeStart w:id="3"'), "comment 3 opens on its range");
      assert.ok(document.includes('<w:commentRangeEnd w:id="3"') && document.includes('<w:commentReference w:id="3"'), "and closes with a reference");
      assert.ok(comments.includes('w:author="李四"') && comments.includes(`w:date="${D}"`), "a comment carries its author and date");
      assert.ok(comments.includes("建议补充交会图") && comments.includes("见下段") && comments.includes("乙"), "comment bodies are in comments.xml");
      assert.equal((comments.match(/<w:comment /g) ?? []).length, 4, "four comments in all");
      assert.ok(/<w:highlight w:val="yellow"/.test(document), "the highlight is a Word highlight");
      assert.ok(!document.includes("<span"), "no markup leaks as text");
      assert.ok(!document.includes("&lt;span"), "no markup leaks as escaped text");

      // What comes back parses to the same marks: kinds, texts, authors, threads.
      // Highlights come back too (as `span.mark`); only AI text has no tracked-change
      // counterpart in Word and returns as plain text.
      const text = readFileSync(back, "utf8");
      const before = parse(src);
      const after = parse(text);
      assert.deepEqual(after.problems, [], text);
      const comparable = (n) => n.kind !== "aitext";
      // Pandoc moves spaces at a span's edge outside of it and escapes brackets; neither changes the mark.
      const norm = (s) => s.replace(/\\([[\]*_`~])/g, "$1").replace(/\s+/g, " ").trim();
      const shape = (p) =>
        p.all.filter(comparable).map((n) => [n.kind, norm(n.text), n.metaAuthor, n.kind === "comment" ? n.id : ""]);
      assert.deepEqual(shape(after), shape(before), text);
      const anchors = (p, s) => p.threads.map((t) => norm(s.slice(t.anchorFrom, t.anchorTo)));
      assert.deepEqual(anchors(after, text), anchors(before, src), text);
      assert.deepEqual(
        after.threads.map((t) => t.comments.length),
        before.threads.map((t) => t.comments.length),
        "threads come back as threads",
      );
      // Mark-for-mark, the canonical HTML is byte-identical.
      for (const n of before.all.filter(comparable)) {
        const raw = src.slice(n.from, n.innerFrom);
        assert.ok(text.includes(raw), `the opening tag of a ${n.kind} is reproduced verbatim: ${raw}`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

console.log("actions.test.mjs ok");
