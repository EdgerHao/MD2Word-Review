// Pairing rendered elements with their marks for reading mode, section by
// section — including the sections where a comment only begins or only ends.
import assert from "node:assert/strict";

import { parse } from "../src/core/parser.ts";
import { marksInRange, matchMarks, sectionCharRange, threadAround, widgetClassOf } from "../src/reading-plan.ts";

const D = "2026-11-29T10:00:00+08:00";
const ins = (t) => `<span class="insertion" author="审阅者甲" date="${D}">${t}</span>`;
const del = (t) => `<span class="deletion" author="审阅者甲" date="${D}">${t}</span>`;
const mark = (t) => `<span class="mark">${t}</span>`;
const cs = (id, body) => `<span class="comment-start" id="${id}" author="李四" date="${D}">${body}</span>`;
const ce = (id) => `<span class="comment-end" id="${id}"></span>`;

const TEXT = [
  `页岩的润湿性受有机质控制，${del("这一点非常重要")}。${ins("（存疑）")}已有研究表明，其机理${del("旧")}${ins("新")}。`,
  "",
  `${cs("1", "跨段批注")}第一段末。`,
  "",
  `中间段落有${mark("高亮")}。`,
  "",
  `最后一段${ce("1")}结尾，${ins("补充")}。`,
].join("\n");
const parsed = parse(TEXT);
assert.deepEqual(parsed.problems, []);

// ---------------------------------------------------------------- the class of a mark's first element
{
  const kind = (k) => widgetClassOf(parsed.all.find((n) => n.kind === k));
  assert.equal(kind("addition"), "insertion");
  assert.equal(kind("deletion"), "deletion");
  assert.equal(kind("substitution"), "deletion");
  assert.equal(kind("highlight"), "mark");
  assert.equal(kind("comment"), "comment-start");
}

// ---------------------------------------------------------------- section offsets
{
  const [a, b] = sectionCharRange(TEXT, 0, 0);
  assert.equal(TEXT.slice(a, b), TEXT.split("\n")[0]);
  const [c, d] = sectionCharRange(TEXT, 2, 2);
  assert.equal(TEXT.slice(c, d), TEXT.split("\n")[2]);
}

// ---------------------------------------------------------------- matching, section by section
{
  const classesOf = (line) => {
    const [from, to] = sectionCharRange(TEXT, line, line);
    return marksInRange(parsed, from, to).map((n) => ({ kind: n.kind, from: n.from }));
  };
  const pair = (line, classes) => {
    const [from, to] = sectionCharRange(TEXT, line, line);
    return matchMarks(classes.map((c) => `#${c}`), classes, marksInRange(parsed, from, to)).map((m) => `${m.element}→${m.node.kind}`);
  };

  // A paragraph with a change, a highlight and a replacement.
  assert.deepEqual(pair(0, ["deletion", "insertion", "deletion", "insertion"]), [
    "#deletion→deletion",
    "#insertion→addition",
    "#deletion→substitution",
    "#insertion→substitution",
  ]);
  // A comment that begins here: its end lies in a later section.
  assert.deepEqual(pair(2, ["comment-start"]), ["#comment-start→comment"]);
  // A section inside the comment's range, holding another mark.
  assert.deepEqual(pair(4, ["mark"]), ["#mark→highlight"]);
  assert.deepEqual(threadAround(parsed, ...sectionCharRange(TEXT, 4, 4)), 0, "the middle section lies inside the thread");
  assert.equal(threadAround(parsed, ...sectionCharRange(TEXT, 0, 0)), -1, "the first section does not");
  // The section where the comment ends: the comment is listed although it begins earlier.
  assert.deepEqual(pair(6, ["comment-end", "insertion"]), ["#comment-end→comment", "#insertion→addition"]);
  // Something that does not line up is skipped, and does not derail what follows.
  assert.deepEqual(pair(6, ["mark", "insertion"]), ["#insertion→addition"]);
  // A thread with a reply renders two starts and two ends, all for comments of one thread.
  const replied = parse(`a${cs("1", "甲")}${cs("2", "乙")}x${ce("1")}${ce("2")}b`);
  const all = ["comment-start", "comment-start", "comment-end", "comment-end"];
  assert.deepEqual(
    matchMarks(all.map((c) => `#${c}`), all, marksInRange(replied, 0, replied.source.length)).map((m) => m.node.kind),
    ["comment", "comment", "comment", "comment"],
  );
}

console.log("reading-plan.test.mjs ok");
