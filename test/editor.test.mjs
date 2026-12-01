// The editor layer: which tags are hidden, where the cursor may not rest,
// and what decorations get built for a document. Uses a real CodeMirror 6
// EditorState with a stubbed `editorLivePreviewField`.
import assert from "node:assert/strict";
import { EditorState, RangeSet } from "@codemirror/state";
import { editorLivePreviewField } from "obsidian";

import { parse } from "../src/core/parser.ts";
import { hiddenRanges, hiddenTags, reviewDecorations } from "../src/editor/decorations.ts";
import { skipHidden } from "../src/editor/cursor-skip.ts";
import { tagSegments } from "../src/core/authoring.ts";

const D = "2026-11-29T10:00:00+08:00";
const ins = (t) => `<span class="insertion" author="审阅者甲" date="${D}">${t}</span>`;
const del = (t) => `<span class="deletion" author="审阅者甲" date="${D}">${t}</span>`;
const mark = (t) => `<span class="mark">${t}</span>`;
const cs = (id, body) => `<span class="comment-start" id="${id}" author="李四" date="${D}">${body}</span>`;
const ce = (id) => `<span class="comment-end" id="${id}"></span>`;

const DOC = `页岩的润湿性受有机质控制，${del("这一点非常重要")}。${ins("（存疑）")}已有研究表明${mark("接触角随 TOC 升高而增大")}，其机理${del("与干酪根类型有关")}${ins("尚不明确")}。\n\n${cs("1", "这里的引用需要核对。")}第二段：化学式${ce("1")}\n\n第三段，<span class="aitext" author="Claude" date="${D}">AI 写的句子</span>${cs("2", "批注。")}放在这里${ce("2")}。`;
const parsed = parse(DOC);
assert.deepEqual(parsed.problems, []);

const never = () => false;
const always = () => true;
const lp = (livePreview, revealChanges = false, revealComments = false) => ({ livePreview, revealChanges, revealComments });
const node = (kind, nth = 0) => parsed.all.filter((n) => n.kind === kind)[nth];

// ---------------------------------------------------------------- which tags are hidden
{
  const deletion = node("deletion");
  // Live Preview, "reveal at cursor" off: every tag of a change is hidden.
  assert.deepEqual(hiddenTags(deletion, never, lp(true)), [true, true]);
  // Source mode: nothing is hidden; the tags are merely tinted.
  assert.deepEqual(hiddenTags(deletion, never, lp(false)), [false, false]);
  // Reveal on: hidden only while the cursor is elsewhere.
  assert.deepEqual(hiddenTags(deletion, never, lp(true, true)), [true, true]);
  assert.deepEqual(hiddenTags(deletion, always, lp(true, true)), [false, false]);
  // Reveal applies to changes only. A highlight's tags stay hidden whatever the cursor does.
  assert.deepEqual(hiddenTags(node("highlight"), always, lp(true, true)), [true, true]);
  // A comment's elements are considered one at a time.
  const comment = node("comment");
  assert.deepEqual(hiddenTags(comment, always, lp(true, false, false)), [true, true]);
  assert.deepEqual(hiddenTags(comment, always, lp(true, false, true)), [false, false]);
  assert.deepEqual(hiddenTags(comment, (from, to) => from === comment.from, lp(true, false, true)), [false, true]);
}

// ---------------------------------------------------------------- hidden ranges
{
  const all = hiddenRanges(parsed, never, lp(true));
  assert.ok(all.length > 0);
  // Sorted, every range non-empty, and each one exactly a tag segment of some mark.
  for (let i = 0; i < all.length; i++) {
    assert.ok(all[i][1] > all[i][0], "non-empty");
    if (i > 0) assert.ok(all[i][0] >= all[i - 1][0], "sorted");
  }
  const segments = parsed.all.flatMap((n) => tagSegments(n)).map((s) => `${s.lo}:${s.hi}`);
  for (const [lo, hi] of all) assert.ok(segments.includes(`${lo}:${hi}`), `hidden range ${lo}:${hi} is a tag segment`);
  // "Reveal at cursor" covers changes and comments only: the tags of a highlight or
  // of an AI-text mark stay hidden whatever the cursor does.
  const alwaysHidden = parsed.all
    .filter((n) => n.kind === "highlight" || n.kind === "aitext")
    .flatMap((n) => tagSegments(n))
    .map((seg) => [seg.lo, seg.hi])
    .sort((x, y) => x[0] - y[0]);
  assert.deepEqual(hiddenRanges(parsed, always, lp(true, true, true)), alwaysHidden);
  // Source mode hides nothing.
  assert.deepEqual(hiddenRanges(parsed, never, lp(false)), []);
}

// ---------------------------------------------------------------- the cursor never rests inside hidden markup
{
  const hidden = hiddenRanges(parsed, never, lp(true));
  const deletion = node("deletion");
  const [open, close] = tagSegments(deletion);
  const body = deletion.innerFrom;
  // Walking right from the start of the open tag lands in the text, not inside the tag.
  assert.equal(skipHidden(hidden, open.lo + 1, 1), open.hi);
  // Walking left from just after the close tag lands at the end of the text.
  assert.equal(skipHidden(hidden, close.hi - 1, -1), close.lo);
  // Walking left out of the text skips the open tag whole.
  assert.equal(skipHidden(hidden, body - 1, -1), open.lo);
  // Positions on the boundary and in plain text stay where they are.
  assert.equal(skipHidden(hidden, open.lo, 1), open.lo);
  assert.equal(skipHidden(hidden, body, -1), body);
  assert.equal(skipHidden(hidden, close.hi, -1), close.hi);
  assert.equal(skipHidden(hidden, 0, 1), 0);
  // Without a direction, the nearer edge wins.
  assert.equal(skipHidden(hidden, open.lo + 1, 0), open.lo);
  assert.equal(skipHidden(hidden, open.hi - 1, 0), open.hi);
  // Two adjacent hidden ranges are crossed in one step.
  const substitution = node("substitution");
  const mid = tagSegments(substitution)[1];
  assert.equal(skipHidden(hidden, mid.lo + 1, 1), mid.hi);
  assert.equal(skipHidden(hidden, mid.hi - 1, -1), mid.lo);
}

// ---------------------------------------------------------------- the decorations that get built
{
  const options = {
    onOpenPanel: () => {},
    shouldOpenPanel: () => false,
    highlightChangedChars: () => true,
    revealChanges: () => false,
    revealComments: () => false,
    localAuthorName: () => "我",
  };
  const build = (livePreview) => {
    const ext = reviewDecorations(options);
    const state = EditorState.create({ doc: DOC, extensions: [editorLivePreviewField.of(livePreview), ext[0], ext[1], ext[2]] });
    const set = state.field(ext[0]);
    const marks = [];
    const points = [];
    RangeSet.spans([set], 0, DOC.length, {
      span(from, to, active) {
        for (const d of active) marks.push({ from, to, cls: d.spec.class ?? "" });
      },
      point(from, to, deco) {
        // Nothing is rendered here, so a widget is identified by its class rather than its DOM.
        points.push({ at: from, cls: deco.widget ? deco.widget.constructor.name : "" });
      },
    });
    return { marks, points };
  };

  const lpSet = build(true);
  const cls = (c) => lpSet.marks.filter((m) => m.cls.split(" ").includes(c));
  // Every tag is hidden in Live Preview.
  const tagCount = parsed.all.flatMap((n) => tagSegments(n)).length;
  // One hide mark per tag segment — except that a replacement's middle segment
  // (the deletion's close tag and the insertion's open tag) is split at the junction,
  // so that the arrow on the junction is not hidden with it.
  const substitutions = parsed.all.filter((n) => n.kind === "substitution").length;
  assert.equal(cls("mwr-hide").length, tagCount + substitutions, "one hide mark per tag segment, the replacement's middle segment split");
  assert.equal(cls("mwr-tag").length, 0, "no tinted tags in Live Preview");
  // The text of each mark carries its operation class and the author's hue.
  assert.equal(cls("mwr-addition").length, 1);
  assert.equal(cls("mwr-deletion").length, 1);
  assert.equal(cls("mwr-highlight").length, 1);
  assert.equal(cls("mwr-aitext").length, 1);
  assert.equal(cls("mwr-sub-old").length, 1);
  assert.equal(cls("mwr-sub-new").length, 1);
  assert.ok(cls("mwr-addition")[0].from < cls("mwr-addition")[0].to, "a mark is never empty");
  // One chip per thread, standing where the commented text begins.
  assert.deepEqual(lpSet.points.filter((p) => p.cls.includes("Chip")).map((p) => p.at), parsed.threads.map((t) => t.anchorFrom));
  // One arrow per replacement, exactly on the junction, and no hidden tag covers it.
  const substitution = node("substitution");
  const arrows = lpSet.points.filter((p) => p.cls.includes("Arrow"));
  assert.equal(arrows.length, 1);
  assert.equal(arrows[0].at, substitution.junction);
  for (const m of cls("mwr-hide")) assert.ok(!(m.from < substitution.junction && substitution.junction < m.to), "the arrow is not inside a hidden tag");
  // A chip is never inside a hidden tag either.
  for (const p of lpSet.points.filter((p) => p.cls.includes("Chip"))) {
    for (const m of cls("mwr-hide")) assert.ok(!(m.from < p.at && p.at < m.to), "the chip is not inside a hidden tag");
  }
  // The commented text is tinted, one range per thread.
  assert.deepEqual(
    cls("mwr-comment-anchor").map((m) => [m.from, m.to]),
    parsed.threads.map((t) => [t.anchorFrom, t.anchorTo]),
  );
  // In Source mode nothing is hidden and there are no chips or arrows — only tinted tags.
  const src = build(false);
  assert.equal(src.marks.filter((m) => m.cls.split(" ").includes("mwr-hide")).length, 0);
  assert.equal(src.points.length, 0);
  assert.ok(src.marks.filter((m) => m.cls.split(" ").includes("mwr-tag")).length > 0);
}

// ---------------------------------------------------------------- an empty insertion keeps a visible marker
{
  const doc = `前文${ins("")}后文`;
  const options = {
    onOpenPanel: () => {},
    shouldOpenPanel: () => false,
    highlightChangedChars: () => false,
    revealChanges: () => false,
    revealComments: () => false,
    localAuthorName: () => "",
  };
  const ext = reviewDecorations(options);
  const state = EditorState.create({ doc, extensions: [editorLivePreviewField.of(true), ext[0]] });
  const set = state.field(ext[0]);
  const points = [];
  RangeSet.spans([set], 0, doc.length, { span() {}, point(from, to, deco) { if (deco.widget) points.push(from); } });
  assert.deepEqual(points, [parse(doc).all[0].innerFrom], "the marker sits between the two tags");
}

// ---------------------------------------------------------------- a comment that runs over paragraphs
{
  const doc = `甲${cs("1", "跨段")}乙\n\n第二段。\n\n第三段${ce("1")}丁`;
  const parsed = parse(doc);
  assert.deepEqual(parsed.problems, []);
  const options = {
    onOpenPanel: () => {},
    shouldOpenPanel: () => false,
    highlightChangedChars: () => false,
    revealChanges: () => false,
    revealComments: () => false,
    localAuthorName: () => "",
  };
  const ext = reviewDecorations(options);
  const state = EditorState.create({ doc, extensions: [editorLivePreviewField.of(true), ext[0], ext[1], ext[2]] });
  const set = state.field(ext[0]);
  const tints = [];
  const chips = [];
  RangeSet.spans([set], 0, doc.length, {
    span(from, to, active) {
      if (active.some((d) => d.spec.class === "mwr-comment-anchor")) tints.push([from, to]);
    },
    point(from, to, deco) {
      if (deco.widget?.constructor.name.includes("Chip")) chips.push(from);
    },
  });
  assert.deepEqual(chips, [parsed.threads[0].anchorFrom], "one chip, where the commented text begins");
  // The tint reaches every line from the comment's first to its last, the blank lines in between included.
  const lines = Array.from({ length: state.doc.lines }, (_, i) => state.doc.line(i + 1));
  assert.equal(lines.length, 5);
  for (const line of lines) {
    // A blank line is covered through the line break that ends it.
    const end = line.to > line.from ? line.to : line.from + 1;
    assert.ok(tints.some(([a, b]) => a < end && b > line.from), `line ${line.number} is tinted`);
  }
  // Nothing outside: the text before the start and after the end is not.
  assert.ok(!tints.some(([a]) => a < parsed.threads[0].anchorFrom), "the tint begins after the last start element");
  assert.ok(!tints.some(([, b]) => b > parsed.threads[0].anchorTo), "the tint ends before the first end element");
}

console.log("editor.test.mjs ok");
