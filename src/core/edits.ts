// Source edits and the safety net that applies them.
//
// Every operation returns SourceEdits; the caller writes them back through
// the editor or the vault. Each edit can carry anchors — `expected`, the text
// that must be at `[from, to)`, and optionally `before`, the text right ahead
// of `from`. Before anything is written, `rebaseEdits` checks each edit
// against the *current* document, so an edit computed from a parse that has
// gone stale (the user typed, an agent rewrote the file) is either relocated
// to the one place it still fits or dropped — never applied blind.
//
// Adapted from obsidian-track-changes (MIT).

export interface SourceEdit {
  from: number;
  to: number;
  insert: string;
  /** Substring expected at `[from, to)`. */
  expected?: string;
  /** Substring expected immediately before `from`. Lets an edit relocate when its offsets drifted. */
  before?: string;
}

/** Apply edits to a source string. Edits must not overlap. */
export function applyEdits(source: string, edits: SourceEdit[]): string {
  const sorted = [...edits].sort((a, b) => b.from - a.from || b.to - a.to);
  for (let i = 0; i < sorted.length - 1; i++) {
    if (sorted[i + 1].to > sorted[i].from) throw new Error("applyEdits: overlapping edits");
    // Touching zero-width inserts at the same spot would swap order; forbid to keep output deterministic.
    if (sorted[i + 1].to === sorted[i].from && sorted[i].from === sorted[i].to && sorted[i].from === sorted[i + 1].from) {
      throw new Error("applyEdits: two insertions at the same position");
    }
  }
  let out = source;
  for (const e of sorted) {
    out = out.slice(0, e.from) + e.insert + out.slice(e.to);
  }
  return out;
}

const REBASE_WINDOW = 200;
/** Anchors longer than this are only verified in place, never searched for. */
const REBASE_SEARCH_LIMIT = 400;

/**
 * Rebase an edit against the current document. When the anchors still match
 * the edit is returned as is. When they do not, only an edit with a `before`
 * anchor may relocate, and only to a single unambiguous match within a small
 * window; otherwise it fails closed (null).
 */
export function rebaseEdit(currentDoc: string, edit: SourceEdit): SourceEdit | null {
  if (edit.expected === undefined && edit.before === undefined) return edit;

  const expected = edit.expected ?? "";
  const before = edit.before ?? "";
  const currentExpected = currentDoc.slice(edit.from, edit.to);
  const currentBefore = before === "" ? "" : currentDoc.slice(Math.max(0, edit.from - before.length), edit.from);
  if (currentExpected === expected && currentBefore === before) return edit;

  if (edit.before === undefined) return null;
  const needle = before + expected;
  if (needle === "" || needle.length > REBASE_SEARCH_LIMIT) return null;

  const searchStart = Math.max(0, edit.from - before.length - REBASE_WINDOW);
  const searchEnd = Math.min(currentDoc.length, edit.from + REBASE_WINDOW + needle.length);
  const window = currentDoc.slice(searchStart, searchEnd);

  let matches = 0;
  let first = -1;
  let idx = window.indexOf(needle);
  while (idx !== -1) {
    if (matches === 0) first = idx;
    matches++;
    if (matches > 1) break;
    idx = window.indexOf(needle, idx + 1);
  }
  if (matches !== 1) return null;

  const newFrom = searchStart + first + before.length;
  return { ...edit, from: newFrom, to: newFrom + expected.length };
}

/** Rebase a list of edits; returns the survivors and the number that could not be placed. */
export function rebaseEdits(currentDoc: string, edits: SourceEdit[]): { edits: SourceEdit[]; dropped: number } {
  const out: SourceEdit[] = [];
  let dropped = 0;
  for (const e of edits) {
    const r = rebaseEdit(currentDoc, e);
    if (r) out.push(r);
    else dropped++;
  }
  return { edits: out, dropped };
}
