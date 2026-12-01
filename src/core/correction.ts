// Correction mode (FR-15): keep RVM markup valid while the user edits around
// it. An edit that would cut through a tag is adjusted so the whole tag goes
// with it, rather than leaving a half-written mark in the document.
// Pure logic, no Obsidian.

import { parse } from "./parser.ts";
import { tagSegments } from "./authoring.ts";
import type { EditOp } from "./tracking.ts";

export interface CorrectionResult {
  op: EditOp;
  /** Tag spans the edit touched, after adjustment. */
  touched: Array<{ lo: number; hi: number }>;
  adjusted: boolean;
}

interface TagSpan {
  lo: number;
  hi: number;
}

/** Every tag segment in the document, as plain source spans. */
function allTags(source: string): TagSpan[] {
  const parsed = parse(source);
  const out: TagSpan[] = [];
  for (const node of parsed.all) {
    for (const s of tagSegments(node)) out.push({ lo: s.lo, hi: s.hi });
  }
  return out.sort((a, b) => a.lo - b.lo);
}

/** The tags an edit range `[from,to)` intersects. */
export function intersectingTags(source: string, from: number, to: number): TagSpan[] {
  return allTags(source).filter((t) => t.lo < to && from < t.hi);
}

/**
 * Adjust a deletion so it never leaves a half-written tag behind. If the
 * range cuts a tag, extend it to cover the whole tag. The caller then applies
 * the adjusted edit; a whole mark disappears cleanly instead of a fragment.
 */
export function correctEdit(source: string, op: EditOp): CorrectionResult {
  const touched = intersectingTags(source, op.from, op.to);
  if (touched.length === 0) return { op, touched: [], adjusted: false };

  let from = op.from;
  let to = op.to;
  for (const t of touched) {
    from = Math.min(from, t.lo);
    to = Math.max(to, t.hi);
  }
  return {
    op: { from, to, insert: op.insert },
    touched: touched.map((t) => ({ lo: t.lo, hi: t.hi })),
    adjusted: from !== op.from || to !== op.to,
  };
}
