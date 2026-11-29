// Every interface string exists in both languages, and the dynamic keys the
// code builds at run time resolve. A missing key used to surface only as a
// TypeError deep inside the status bar.
import assert from "node:assert/strict";
import { allKeys, count, lookup, t, setLanguage } from "../src/i18n/t.ts";
import { describeSummary, describeTotals } from "../src/panel/summary.ts";

for (const language of ["en", "zh-CN"]) {
  const keys = allKeys();
  assert.ok(keys.length > 150, `${language}: the table has a full set of keys`);
  for (const key of keys) {
    const text = lookup(language, key);
    assert.equal(typeof text, "string", `${language}: ${key} is a string`);
    assert.ok(text.length > 0, `${language}: ${key} is not empty`);
    // Placeholders must be the same in both languages, or a `{n}` would leak untranslated.
    const vars = (name) => [...lookup(language, key).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
    assert.equal(vars(), [...lookup("en", key).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(","), `${language}: ${key} has the same placeholders`);
  }
  // Keys the code assembles at run time.
  for (const kind of ["Change", "Comment", "Highlight", "File"]) {
    for (const n of [0, 1, 2]) assert.ok(count(kind, n).includes(String(n)), `${language}: count(${kind}, ${n})`);
  }
  for (const action of ["accept", "reject"]) {
    for (const key of [`resolve.${action}`, `resolve.${action}All.title`, `action.${action}`]) lookup(language, key);
  }
  for (const kind of ["addition", "deletion", "substitution", "highlight", "aitext", "comment"]) {
    lookup(language, `refusal.${{ addition: "needsCursor", deletion: "needsSelection", substitution: "needsSelection", highlight: "needsSelection", aitext: "needsSelection", comment: "inTag" }[kind]}`);
  }
  for (const miss of ["noChange", "anchoredHighlight", "noHighlight", "noAitext", "noComment", "noChangesInNote", "noCommentsInNote", "noChangeInSelection"]) {
    lookup(language, `miss.${miss}`);
  }
  for (const kind of ["addition", "deletion", "substitution", "highlight", "aitext", "comment"]) {
    lookup(language, `cmd.${{ addition: "insertAddition", deletion: "markDeletion", substitution: "markSubstitution", highlight: "highlight", aitext: "aitext", comment: "comment" }[kind]}`);
  }
  assert.equal(describeTotals({ files: 1, suggestions: 1, comments: 0, highlights: 0 }).includes("1"), true);
  assert.ok(describeSummary({ suggestions: 0, comments: 2, highlights: 0 }).length > 0);
}

setLanguage("zh-CN");
assert.equal(count("File", 4), "4 个文件");
setLanguage("en");
assert.equal(count("File", 4), "4 files");
assert.equal(count("Change", 1), "1 change");
assert.ok(t("resolve.question", { Verb: "Accept", changes: "3 changes", name: "Note" }).includes("Accept 3 changes"));
console.log("i18n.test.mjs ok");
