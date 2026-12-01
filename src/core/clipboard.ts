// Clipboard and clean-copy helpers (FR-16/17/18). Pure text logic.

import { parse } from "./parser.ts";
import { renderClean } from "./actions.ts";
import { diffChars } from "./diff.ts";
import { escapeMarkupText, escapeAttr, openTag, CLOSE_TAG, type Stamp } from "./writer.ts";

/** The selection as it reads once everything is accepted — no tags, no comment bodies. */
export function copyText(source: string): string {
  return renderClean(parse(source), "accept");
}

/** Build the RVM text for replacing `old` with `new`: deleted runs then inserted runs. */
export function diffToMarks(old: string, next: string, stamp: Stamp): string {
  const attrs = stamp.author ? ` author="${escapeAttr(stamp.author)}"` : "";
  const date = stamp.date ? ` date="${escapeAttr(stamp.date)}"` : "";
  const tag = (kind: string): string => openTag(kind, `${attrs}${date}`);
  const runs = diffChars(old, next);
  let out = "";
  // oldRuns and newRuns are aligned at their common runs; walk them together
  // so a deletion and its replacement insertion come out adjacent.
  const n = Math.max(runs.oldRuns.length, runs.newRuns.length);
  for (let i = 0; i < n; i++) {
    const o = runs.oldRuns[i];
    const w = runs.newRuns[i];
    if (o && !o.changed) { out += escapeMarkupText(o.text); continue; }
    if (o && o.changed) out += tag("deletion") + escapeMarkupText(o.text) + CLOSE_TAG;
    if (w && w.changed) out += tag("insertion") + escapeMarkupText(w.text) + CLOSE_TAG;
  }
  return out;
}

