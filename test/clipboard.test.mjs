// Clipboard / clean-copy helpers.
import assert from "node:assert/strict";
import { copyText, diffToMarks } from "../src/core/clipboard.ts";
import { parse } from "../src/core/parser.ts";

const STAMP = { author: "Dr.Hao", date: "2026-12-01" };

// copyText = the accepted reading, no tags and no comment bodies.
{
  const src = '甲<span class="deletion" author="A" date="2026-01-01">旧</span><span class="insertion" author="A" date="2026-01-01">新</span>乙<span class="comment-start" id="1" author="A" date="2026-01-01">批注正文</span>丙<span class="comment-end" id="1"></span>。';
  assert.equal(copyText(src), "甲新乙丙。");
}

// diff of a replacement: common text stays plain, changed runs become marks.
{
  const out = diffToMarks("甲乙丙丁", "甲X丙丁", STAMP);
  assert.equal(out, '甲<span class="deletion" author="Dr.Hao" date="2026-12-01">乙</span><span class="insertion" author="Dr.Hao" date="2026-12-01">X</span>丙丁');
  assert.deepEqual(parse(out).problems, []);
}

// A fully different short string degrades to whole deletion + whole insertion.
{
  const out = diffToMarks("甲乙", "丙丁", STAMP);
  assert.ok(out.includes('deletion"') && out.includes('insertion"'));
  assert.deepEqual(parse(out).problems, []);
}

// No change produces no marks.
{
  assert.equal(diffToMarks("甲乙", "甲乙", STAMP), "甲乙");
}

// Empty old = pure insertion; empty new = pure deletion.
{
  assert.equal(diffToMarks("", "新", STAMP), '<span class="insertion" author="Dr.Hao" date="2026-12-01">新</span>');
  assert.equal(diffToMarks("旧", "", STAMP), '<span class="deletion" author="Dr.Hao" date="2026-12-01">旧</span>');
}
