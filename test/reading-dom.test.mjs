// Reading mode against a real (lightweight) DOM. The post-processor is pure
// DOM code, so it is run here on sections built the way Obsidian builds them —
// a paragraph is `<div class="el-p"><p>…</p></div>`, a list and a table are
// trees of blocks — and the shape of the result is compared exactly.
//
// The case that matters most is a comment that runs over blocks: it may begin
// in one paragraph and end in another, or span list items and table rows.
// Nothing it covers may be moved out of its block.
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";

import { authorHueIndex } from "../src/core/authors.ts";
import { parse } from "../src/core/parser.ts";
import { makeReadingPostProcessor } from "../src/reading.ts";
import { setLanguage } from "../src/i18n/t.ts";

const D = "2026-11-29T10:00:00+08:00";
const JIA = "审阅者甲";
const LI = "李四";
const WANG = "王五";
const ZHAO = "赵六";

const span = (kind, who, body) => `<span class="${kind}" author="${who}" date="${D}">${body}</span>`;
const ins = (who, body) => span("insertion", who, body);
const del = (who, body) => span("deletion", who, body);
const ai = (body) => span("aitext", "Claude", body);
const mark = (body) => `<span class="mark">${body}</span>`;
const cs = (id, who, body) => `<span class="comment-start" id="${id}" author="${who}" date="${D}">${body}</span>`;
const ce = (id) => `<span class="comment-end" id="${id}"></span>`;

// ---------------------------------------------------------------- the DOM Obsidian hands over

const { document } = parseHTML("<html><body></body></html>");
globalThis.document = document;
// Obsidian's global helper, which the sources use instead of `document.createElement`.
globalThis.createSpan = (options) => {
  const el = document.createElement("span");
  for (const cls of (options?.cls ?? "").split(/\s+/)) {
    if (cls) el.classList.add(cls);
  }
  if (typeof options?.text === "string") el.textContent = options.text;
  return el;
};

/**
 * Obsidian keeps `class` and `id` on a rendered span, but strips the review
 * attributes. Only a well-formed attribute is stripped — one whose value holds
 * neither a quote nor an angle bracket — so that markup broken by hand reaches
 * the DOM parser the way Obsidian's would.
 */
const inline = (text) => text.replace(/ (?:author|date)="[^"<>]*"/g, "");

/** The markup of one section: a block of lines without a blank line in it. */
function blockMarkup(lines) {
  const head = lines[0];
  if (/^#{1,6} /.test(head)) {
    const level = head.match(/^#+/)[0].length;
    return `<div class="el-h${level}"><h2>${inline(head.replace(/^#+ /, ""))}</h2></div>`;
  }
  if (head.startsWith("|")) {
    const rows = lines.filter((l) => !/^\|\s*-{3,}/.test(l));
    const cells = (l) => l.replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => inline(c.trim()));
    const headRow = `<tr>${cells(rows[0]).map((c) => `<th>${c}</th>`).join("")}</tr>`;
    const bodyRows = rows.slice(1).map((r) => `<tr>${cells(r).map((c) => `<td>${c}</td>`).join("")}</tr>`);
    return `<div class="el-table"><table><thead>${headRow}</thead><tbody>${bodyRows.join("")}</tbody></table></div>`;
  }
  if (head.startsWith("- ")) {
    const items = lines.map((l) => `<li data-line="0"><span class="list-bullet"></span>${inline(l.slice(2))}</li>`);
    return `<div class="el-ul"><ul class="has-list-bullet">${items.join("")}</ul></div>`;
  }
  return `<div class="el-p"><p dir="auto">${lines.map(inline).join("<br>")}</p></div>`;
}

/** Every section of a note as `{ markup, lineStart, lineEnd }`. */
function sectionsOf(source) {
  const lines = source.split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i].trim() === "") {
      i++;
      continue;
    }
    const start = i;
    while (i < lines.length && lines[i].trim() !== "") i++;
    out.push({ markup: blockMarkup(lines.slice(start, i)), lineStart: start, lineEnd: i - 1 });
  }
  return out;
}

function toElement(markup) {
  const holder = document.createElement("div");
  holder.innerHTML = markup;
  return holder.firstElementChild;
}

/** Every piece of text in `root`: the text nodes that say something, wherever they are. */
const textsIn = (root) =>
  [root, ...root.querySelectorAll("*")]
    .flatMap((el) => [...el.childNodes])
    .filter((n) => n.nodeType === 3 && n.textContent.trim() !== "")
    .map((n) => n.textContent);

/** Text of `root` that lies inside a comment's start element — a comment's own text. */
const commentTextsIn = (root) => [...root.querySelectorAll("span.comment-start")].flatMap((el) => textsIn(el));

/**
 * Run the post-processor over every section of `source` and return the
 * resulting elements. Nothing may be logged while it runs, and no text may
 * disappear except the text of a comment.
 */
function render(source, options = {}, markups = null) {
  const post = makeReadingPostProcessor(() => ({ showComments: true, mode: "accept", localAuthorName: "", ...options }));
  const logged = [];
  const { error, warn } = console;
  console.error = (...args) => logged.push(["error", ...args]);
  console.warn = (...args) => logged.push(["warn", ...args]);
  const sections = markups ?? sectionsOf(source).map((s) => s.markup);
  const ranges = sectionsOf(source).map((s) => [s.lineStart, s.lineEnd]);
  const out = [];
  try {
    sections.forEach((markup, i) => {
      const el = toElement(markup);
      const before = textsIn(el);
      const mayGo = new Set(commentTextsIn(el));
      post(el, { getSectionInfo: () => (options.noSource ? null : { text: source, lineStart: ranges[i][0], lineEnd: ranges[i][1] }) });
      const after = new Set(textsIn(el));
      for (const text of before) {
        if (!after.has(text)) assert.ok(mayGo.has(text), `a text that is not a comment's disappeared: "${text}"`);
      }
      out.push(el);
    });
  } finally {
    console.error = error;
    console.warn = warn;
  }
  assert.deepEqual(logged, [], "nothing is logged while rendering");
  return out;
}

// ---------------------------------------------------------------- what a rendered section looks like

const SHOWN = new Set(["insertion", "deletion", "mark", "aitext", "comment-start", "comment-end"]);
const isShown = (cls) => cls.startsWith("mwr-") || cls.startsWith("el-") || SHOWN.has(cls);

/** A section as a short string: tags, the classes that matter, the author's hue, the hover text. */
function shape(node) {
  if (node.nodeType === 3) return node.textContent;
  if (node.nodeType !== 1 || node.classList.contains("list-bullet")) return "";
  const classes = [...node.classList].filter((c) => isShown(c) || c === "mwr-comment-cell");
  const name = node.localName + (classes.length ? `.${classes.join(".")}` : "");
  let open = `<${name}`;
  if (node.hasAttribute("data-mwr-hue")) open += `[hue=${node.getAttribute("data-mwr-hue")}]`;
  if (node.hasAttribute("title")) open += `[title=${node.getAttribute("title")}]`;
  const inner = [...node.childNodes].map(shape).join("");
  return inner === "" ? `${open}/>` : `${open}>${inner}</${node.localName}>`;
}

// ---------------------------------------------------------------- expected markup, written the same way

const WHEN = "2026-11-29 10:00";
const hue = (who) => authorHueIndex(who);
const iconAt = (who) => `<span.mwr-rm-comment[hue=${hue(who)}]/>`;
const tintedBy = (inner, who) => `<span.mwr-comment-anchor[hue=${hue(who)}]>${inner}</span>`;
const cellTintedBy = (inner, who) => `<td.mwr-comment-cell[hue=${hue(who)}]>${inner}</td>`;
/** A change as rendered: `hidden` in the accepted and rejected previews, `struck` when everything is shown. */
const changed = (kind, who, text, state = "") => {
  const extra = state === "hidden" ? ".mwr-rm-hidden" : state === "struck" ? ".mwr-rm-deletion" : "";
  return `<span.${kind}${extra}.mwr-rm[hue=${hue(who)}][title=${who} · ${WHEN}]>${text}</span>`;
};
const added = (who, text) => changed("insertion", who, text);
const removed = (who, text) => changed("deletion", who, text, "hidden");
const HIGHLIGHT = `<span.mark.mwr-rm[title=You]>需重点控制温度与压力条件</span>`;

// A note with every kind of mark, including a comment that runs over three paragraphs.
const NOTE = [
  "## 3.2 润湿性演化特征",
  "",
  `页岩的润湿性受有机质控制${del(JIA, "，这一点非常重要")}${ins(JIA, "，其机理与干酪根类型和热成熟度有关")}。${cs(1, LI, "建议补充 TOC 与接触角的交会图作为证据")}${cs(2, JIA, "好的，已在本节末尾补了交会图")}已有研究表明两者呈负相关${ce(1)}${ce(2)}${cs(3, JIA, "这里补一句实验条件")}${ce(3)}，接触角随 TOC 升高而增大。`,
  "",
  `实验中${cs(4, WANG, "这一句要保留，审稿人会看")}${mark("需重点控制温度与压力条件")}${ce(4)}；${del(JIA, "另有一句")}${ai("由 AI 起草的表述放在这里")}。${cs(5, ZHAO, "跨段批注：从上一段开始，到这里结束")}这一处文字被批注范围覆盖，`,
  "",
  "第二段的中间部分也在批注范围内，没有起止标签。",
  "",
  `批注到这里结束${ce(5)}。`,
  "",
  `| 样品 | ${del(JIA, "孔隙度 (%)")}${ins(JIA, "接触角 (°)")} |`,
  "| --- | --- |",
  `| A35 | ${del(JIA, "72")}${ins(JIA, "75")} |`,
  "",
  `- ${del(JIA, "列表项里的删除")}也要看`,
].join("\n");
assert.deepEqual(parse(NOTE).problems, [], "the note's markup is well formed");

setLanguage("en");

// ---------------------------------------------------------------- every kind of mark, in place
{
  const s = render(NOTE);
  assert.equal(s.length, 7, "heading, four paragraphs, a table, a list");
  assert.equal(shape(s[0]), "<div.el-h2><h2>3.2 润湿性演化特征</h2></div>", "a section without marks is left alone");

  // A thread with a reply is one tint and one icon; a zero-width comment is an icon alone.
  assert.equal(
    shape(s[1]),
    "<div.el-p.mwr-view-accept><p>页岩的润湿性受有机质控制" +
      removed(JIA, "，这一点非常重要") +
      added(JIA, "，其机理与干酪根类型和热成熟度有关") +
      "。" +
      iconAt(LI) +
      tintedBy("已有研究表明两者呈负相关", LI) +
      iconAt(JIA) +
      "，接触角随 TOC 升高而增大。</p></div>",
  );

  // Where the long comment begins. Its text stays inside the paragraph it belongs to:
  // one `<p>` before, one `<p>` after.
  assert.equal(
    shape(s[2]),
    "<div.el-p.mwr-view-accept><p>实验中" +
      iconAt(WANG) +
      tintedBy(HIGHLIGHT, WANG) +
      "；" +
      removed(JIA, "另有一句") +
      `<span.aitext.mwr-rm[hue=${hue("Claude")}][title=Claude · ${WHEN}]>由 AI 起草的表述放在这里</span>` +
      "。" +
      iconAt(ZHAO) +
      tintedBy("这一处文字被批注范围覆盖，", ZHAO) +
      "</p></div>",
  );
  assert.equal(s[2].querySelectorAll("p").length, 1, "the paragraph is not split where the comment begins");

  // A paragraph that lies inside the comment's range is tinted whole.
  assert.equal(shape(s[3]), `<div.el-p.mwr-comment-anchor[hue=${hue(ZHAO)}]><p>第二段的中间部分也在批注范围内，没有起止标签。</p></div>`);

  // Where the long comment ends: the text before the end element is tinted, and the
  // full stop that follows it stays on the same line.
  assert.equal(shape(s[4]), `<div.el-p.mwr-view-accept><p>${tintedBy("批注到这里结束", ZHAO)}。</p></div>`);
  assert.equal(s[4].querySelectorAll("p").length, 1, "the paragraph is not split where the comment ends");

  assert.equal(
    shape(s[5]),
    "<div.el-table.mwr-view-accept><table><thead><tr><th>样品</th><th>" +
      removed(JIA, "孔隙度 (%)") +
      added(JIA, "接触角 (°)") +
      "</th></tr></thead><tbody><tr><td>A35</td><td>" +
      removed(JIA, "72") +
      added(JIA, "75") +
      "</td></tr></tbody></table></div>",
  );
  assert.equal(shape(s[6]), `<div.el-ul.mwr-view-accept><ul><li>${removed(JIA, "列表项里的删除")}也要看</li></ul></div>`);

  // No comment body is part of the text. A deletion is still in the document, only hidden.
  const text = s.map((el) => el.textContent).join("\n");
  for (const gone of ["建议补充", "好的，已在本节末尾", "这里补一句实验条件", "审稿人会看", "跨段批注"]) {
    assert.ok(!text.includes(gone), `"${gone}" is not part of the text`);
  }
  const deletions = s.flatMap((el) => [...el.querySelectorAll("span.deletion")]);
  assert.equal(deletions.length, 5, "two paragraphs, two table cells, one list item");
  for (const deletion of deletions) assert.ok(deletion.classList.contains("mwr-rm-hidden"), `"${deletion.textContent}" is hidden`);
  assert.ok(text.includes("，其机理与干酪根类型和热成熟度有关"));
}

// ---------------------------------------------------------------- a comment that begins in a list item
{
  const source = [`- 第一项${cs(1, LI, "从这里到下一段")}`, "- 第二项", "- 第三项", "", `后一段${ce(1)}。`].join("\n");
  assert.deepEqual(parse(source).problems, []);
  const s = render(source);
  const items = s[0].querySelector("ul").querySelectorAll("li");
  // The items after the first lie inside the range: each is tinted where it is.
  assert.equal(
    shape(s[0]),
    `<div.el-ul.mwr-view-accept><ul><li>第一项${iconAt(LI)}</li>` +
      `<li.mwr-comment-anchor[hue=${hue(LI)}]>第二项</li>` +
      `<li.mwr-comment-anchor[hue=${hue(LI)}]>第三项</li></ul></div>`,
  );
  assert.equal(items.length, 3, "still three items");
  for (const item of items) assert.equal(item.parentNode.localName, "ul", "no item is nested inside another, or inside a span");
  assert.equal(s[0].querySelectorAll("span li, span ul").length, 0, "no span wraps an item or the list");
  // The comment ends in the paragraph that follows.
  assert.equal(shape(s[1]), `<div.el-p.mwr-view-accept><p>${tintedBy("后一段", LI)}。</p></div>`);
}

// ---------------------------------------------------------------- a comment from one list item to another
{
  const source = [`- 第一项${cs(1, LI, "第二、三项都在范围内")}从这里`, "- 第二项", `- 第三项到这里${ce(1)}为止`].join("\n");
  assert.deepEqual(parse(source).problems, []);
  const s = render(source);
  assert.equal(
    shape(s[0]),
    `<div.el-ul.mwr-view-accept><ul><li>第一项${iconAt(LI)}${tintedBy("从这里", LI)}</li>` +
      `<li.mwr-comment-anchor[hue=${hue(LI)}]>第二项</li>` +
      `<li>${tintedBy("第三项到这里", LI)}为止</li></ul></div>`,
  );
  assert.equal(s[0].querySelector("ul").children.length, 3);
}

// ---------------------------------------------------------------- a comment across table rows
{
  // A row is painted over by its cells, so the row keeps its own look and its cells take the tint.
  const source = [`| a | b${cs(1, LI, "下面一行整行都在范围内")} |`, "| --- | --- |", "| c | d |", `| e${ce(1)} | f |`].join("\n");
  const s = render(source);
  assert.equal(
    shape(s[0]),
    "<div.el-table.mwr-view-accept><table><thead><tr><th>a</th><th>" +
      "b" +
      iconAt(LI) +
      `</th></tr></thead><tbody><tr>${cellTintedBy("c", LI)}${cellTintedBy("d", LI)}</tr>` +
      `<tr><td>${tintedBy("e", LI)}</td><td>f</td></tr></tbody></table></div>`,
  );
  assert.equal(s[0].querySelectorAll("tr").length, 3, "the table keeps its rows");
  assert.equal(s[0].querySelector("table").querySelectorAll("span.mwr-comment-anchor > tr, span.mwr-comment-anchor > td").length, 0);
  assert.equal(s[0].querySelectorAll("tr.mwr-comment-anchor").length, 0, "a row is never tinted itself");
}

// ---------------------------------------------------------------- nested threads
{
  // A small thread inside a larger one, both in one paragraph.
  const nested = `x${cs(1, LI, "外层")}${cs(2, JIA, "内层")}B${ce(2)}C${ce(1)}y`;
  assert.equal(parse(nested).threads.length, 2);
  assert.equal(
    shape(render(nested)[0]),
    `<div.el-p.mwr-view-accept><p>x${iconAt(LI)}${tintedBy(`${iconAt(JIA)}${tintedBy("B", JIA)}C`, LI)}y</p></div>`,
  );

  // A thread of its own inside a paragraph that lies within a longer comment.
  const across = [`甲${cs(1, LI, "外层")}乙`, "", `丙${cs(2, JIA, "内层")}丁${ce(2)}戊`, "", `己${ce(1)}庚`].join("\n");
  const s = render(across);
  assert.equal(
    shape(s[1]),
    `<div.el-p.mwr-view-accept.mwr-comment-anchor[hue=${hue(LI)}]><p>丙${iconAt(JIA)}${tintedBy("丁", JIA)}戊</p></div>`,
  );
  assert.equal(shape(s[2]), `<div.el-p.mwr-view-accept><p>${tintedBy("己", LI)}庚</p></div>`);
}

// ---------------------------------------------------------------- a section that is flat inline content
{
  // Before Obsidian wrapped a paragraph's text in `<p>`, the section element held it directly.
  const source = `甲${cs(1, LI, "批注")}乙\n\n丙\n\n丁${ce(1)}戊`;
  const s = render(source, {}, [`<div class="el-p">甲${cs(1, LI, "批注")}乙</div>`, '<div class="el-p">丙</div>', `<div class="el-p">丁${ce(1)}戊</div>`]);
  assert.equal(shape(s[0]), `<div.el-p.mwr-view-accept>甲${iconAt(LI)}${tintedBy("乙", LI)}</div>`);
  assert.equal(shape(s[1]), `<div.el-p.mwr-comment-anchor[hue=${hue(LI)}]>丙</div>`);
  assert.equal(shape(s[2]), `<div.el-p.mwr-view-accept>${tintedBy("丁", LI)}戊</div>`);
}

// ---------------------------------------------------------------- the other previews and settings
{
  const oneLine = `甲${del(JIA, "旧")}${ins(JIA, "新")}。${cs(1, LI, "批注")}乙${ce(1)}`;

  // "Show everything": a deletion is struck through, not hidden.
  const all = render(oneLine, { mode: "all" });
  assert.equal(
    shape(all[0]),
    "<div.el-p.mwr-view-all><p>甲" + changed("deletion", JIA, "旧", "struck") + added(JIA, "新") + "。" + iconAt(LI) + tintedBy("乙", LI) + "</p></div>",
  );
  // "As if rejected": the insertion is hidden, and the deletion reads as the ordinary text it becomes.
  const rejected = render(oneLine, { mode: "reject" });
  assert.equal(
    shape(rejected[0]),
    "<div.el-p.mwr-view-reject><p>甲" + changed("deletion", JIA, "旧") + changed("insertion", JIA, "新", "hidden") + "。" + iconAt(LI) + tintedBy("乙", LI) + "</p></div>",
  );

  // Comments switched off: no icon and no tint, and the comment text is still not shown.
  const quiet = render(NOTE, { showComments: false });
  assert.equal(quiet.flatMap((el) => [...el.querySelectorAll(".mwr-rm-comment, .mwr-comment-anchor")]).length, 0);
  const text2 = quiet.map((el) => el.textContent).join("\n");
  assert.ok(!text2.includes("建议补充") && !text2.includes("跨段批注"));
  assert.ok(shape(quiet[2]).includes(HIGHLIGHT), "the highlight a comment was anchored on stays");

  // The interface language: a mark without an author is attributed to "you", in the user's language.
  const attributed = () => shape(render(`甲${mark("乙")}丙`)[0]);
  assert.equal(attributed(), '<div.el-p.mwr-view-accept><p>甲<span.mark.mwr-rm[title=You]>乙</span>丙</p></div>');
  setLanguage("zh-CN");
  try {
    assert.equal(attributed(), '<div.el-p.mwr-view-accept><p>甲<span.mark.mwr-rm[title=我]>乙</span>丙</p></div>');
  } finally {
    setLanguage("en");
  }
}

// ---------------------------------------------------------------- when the elements do not line up
{
  // Without the source — a cell of a table in Live Preview, which Obsidian draws on its own —
  // the marks are read from their classes alone: the text reads as the chosen preview, and a
  // comment is an icon carrying its own text.
  const noSource = `甲${del(JIA, "旧")}${cs(1, LI, "批注")}乙${ce(1)}`;
  const hidden = render(noSource, { noSource: true });
  assert.equal(
    shape(hidden[0]),
    "<div.el-p.mwr-view-accept><p>甲<span.deletion.mwr-rm-hidden.mwr-rm>旧</span><span.mwr-rm-comment/><span.mwr-comment-anchor>乙</span></p></div>",
  );

  const cell = `甲${ins(JIA, "新")}${cs(1, LI, "说明")}乙${mark("丙")}${ce(1)}丁`;
  const drawn = render(cell, { noSource: true });
  assert.equal(
    shape(drawn[0]),
    "<div.el-p.mwr-view-accept><p>甲<span.insertion.mwr-rm>新</span><span.mwr-rm-comment/>" +
      '<span.mwr-comment-anchor>乙<span.mark.mwr-rm>丙</span></span>丁</p></div>',
    "no author, so no hue and no hover text on the marks themselves",
  );
  assert.equal(drawn[0].querySelector(".mwr-rm-comment").getAttribute("aria-label"), "说明", "the icon carries the comment's text");

  // The settings apply here as anywhere else.
  const quiet = render(cell, { noSource: true, showComments: false });
  assert.equal(
    shape(quiet[0]),
    "<div.el-p.mwr-view-accept><p>甲<span.insertion.mwr-rm>新</span><span.comment-start.mwr-rm-hidden>说明</span>乙<span.mark.mwr-rm>丙</span><span.comment-end.mwr-rm-hidden/>丁</p></div>",
  );
  const everything = render(noSource, { noSource: true, mode: "all" });
  assert.equal(
    shape(everything[0]),
    "<div.el-p.mwr-view-all><p>甲<span.deletion.mwr-rm-deletion.mwr-rm>旧</span><span.mwr-rm-comment/><span.mwr-comment-anchor>乙</span></p></div>",
  );

  // An end element that comes before its start element — markup broken by hand. Nothing is
  // lost, the comment's own text does not leak into what is read, and the rest of the
  // paragraph is left alone.
  const swapped = render(`甲${cs(1, LI, "批注")}乙${ce(1)}`, {}, [`<div class="el-p"><p>甲${ce(1)}${cs(1, LI, "批注")}乙</p></div>`]);
  assert.equal(shape(swapped[0]), `<div.el-p.mwr-view-accept><p>${tintedBy("甲", LI)}乙</p></div>`);

  // A comment element the source does not vouch for — no id, and a text that is no comment's —
  // is left in place: when markup was broken by hand, the browser may have nested ordinary
  // text inside such an element, and that text must not vanish on the word of a class alone.
  const stray = `<span class="comment-start">被误嵌进来的正文</span>`;
  const unknown = render(`甲${cs(1, LI, "批注")}乙${ce(1)}`, {}, [`<div class="el-p"><p>甲${cs(1, LI, "批注")}${ce(1)}${stray}乙</p></div>`]);
  assert.equal(shape(unknown[0]), `<div.el-p.mwr-view-accept><p>甲${iconAt(LI)}<span.comment-start>被误嵌进来的正文</span>乙</p></div>`);

  // Markup a hand or an agent broke: an attribute that never closes. Whatever the browser's
  // parser makes of it, the post-processor neither fails nor takes text with it.
  const broken = [
    '页岩的润湿性受有机质控制<span class="deletion" author="审阅者甲" date="2026-11-29T10:00:00+08:00>，这一点非常重要</span><span class="insertion" author="审阅者甲" date="2026-11-29T10:00:00+08:00>，其机理与干酪根类型和热成熟度有关</span>。',
    "",
    '已有研究表明<span class="comment-start" id="1" author="李四" date="2026-11-29T10:05:00+08:00>建议补充证据</span>两者呈负相关<span class="comment-end" id="1"></span>。',
  ].join("\n");
  const s3 = render(broken);
  assert.equal(s3.length, 2);
  assert.ok(s3[0].textContent.includes("页岩的润湿性受有机质控制"), "the text before the broken markup is untouched");
}

console.log("reading-dom.test.mjs ok");
