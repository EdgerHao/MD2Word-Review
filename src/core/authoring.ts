// Creating marks: pure functions that turn "mark this range as X" into edits,
// with the guards that keep the resulting markup valid. No Obsidian imports.

import type { CommentNode, ParseResult, ReviewNode } from "./model.ts";
import { findCodeRegions } from "./parser.ts";
import type { SourceEdit } from "./edits.ts";
import { CLOSE_TAG, attributes, commentEnd, commentStart, escapeMarkupText, nextCommentId, openTag, type Stamp } from "./writer.ts";

export type AuthoringKind = "addition" | "deletion" | "substitution" | "highlight" | "aitext" | "comment";

/** Why a mark could not be created. The interface turns these into sentences. */
export type Refusal =
  | "inCode"
  | "inTag"
  | "overlapsMark"
  | "inDeletion"
  | "crossesBlocks"
  | "blockSyntax"
  | "tablePipes"
  | "needsSelection"
  | "needsCursor";

export type AuthoringResult =
  | { ok: true; edits: SourceEdit[]; cursor: number | null }
  | { ok: false; refusal: Refusal };

/** Lines that open a new Markdown block — a mark around one would break the block. */
export const BLOCK_MARKER_RE = /^ {0,3}(#{1,6}[ \t]|[-*+][ \t]|\d+[.)][ \t]|>|```|~~~|\|)/;

interface Span {
  lo: number;
  hi: number;
}

/** The stretches of text a mark holds: its payload, or for a comment the text it comments. */
export function contentSegments(node: ReviewNode): Span[] {
  switch (node.kind) {
    case "comment":
      return [{ lo: node.startTo, hi: node.endFrom }];
    case "substitution":
      return [
        { lo: node.innerFrom, hi: node.innerTo },
        { lo: node.newFrom, hi: node.newTo },
      ];
    default:
      return [{ lo: node.innerFrom, hi: node.innerTo }];
  }
}

/** The stretches of markup (tags, a comment's body) that make up a mark. */
export function tagSegments(node: ReviewNode): Span[] {
  switch (node.kind) {
    case "comment":
      return [
        { lo: node.from, hi: node.startTo },
        { lo: node.endFrom, hi: node.to },
      ];
    case "substitution":
      return [
        { lo: node.from, hi: node.innerFrom },
        { lo: node.innerTo, hi: node.newFrom },
        { lo: node.newTo, hi: node.to },
      ];
    default:
      return [
        { lo: node.from, hi: node.innerFrom },
        { lo: node.innerTo, hi: node.to },
      ];
  }
}

const within = (pos: number, s: Span): boolean => pos >= s.lo && pos <= s.hi;

/** True when `pos` falls inside markup — a tag, a comment body — where a cursor must not be left. */
export function positionInTag(parsed: ParseResult, pos: number): boolean {
  for (const node of parsed.all) {
    if (node.from >= pos || pos >= node.to) continue;
    for (const s of tagSegments(node)) {
      if (pos > s.lo && pos < s.hi) return true;
    }
  }
  return false;
}

/** The innermost node whose text content holds `pos`, or null. */
export function containerAt(parsed: ParseResult, pos: number): ReviewNode | null {
  let best: ReviewNode | null = null;
  for (const node of parsed.all) {
    if (contentSegments(node).some((s) => within(pos, s))) {
      if (!best || node.from >= best.from) best = node;
    }
  }
  return best;
}

/** Whether `pos` sits in text that is marked as deleted — a deletion, or the old half of a substitution. */
function inDeletedText(node: ReviewNode | null, pos: number): boolean {
  if (!node) return false;
  if (node.kind === "deletion") return true;
  return node.kind === "substitution" && pos >= node.innerFrom && pos <= node.innerTo;
}

/** Whether `pos` sits in text that is marked as inserted. */
function inInsertedText(node: ReviewNode | null, pos: number): boolean {
  if (!node) return false;
  if (node.kind === "addition") return true;
  return node.kind === "substitution" && pos >= node.newFrom && pos <= node.newTo;
}

export interface AuthoringOptions {
  stamp: Stamp;
  /** Whether new highlights carry author and date (then the export needs the filter). */
  highlightStamp: boolean;
  /** The text of a new comment. Empty leaves a body to type into. */
  commentBody?: string;
}

const ANCHOR_CONTEXT = 40;

function insertAt(source: string, pos: number, text: string): SourceEdit {
  return { from: pos, to: pos, insert: text, expected: "", before: source.slice(Math.max(0, pos - ANCHOR_CONTEXT), pos) };
}

/**
 * Build the edits that create a mark of `kind` at `[from, to)`. `cursor` in
 * the result is where the cursor belongs afterwards, in the coordinates of
 * the edited document — inside an empty addition, in the body of a new
 * comment, at the end of everything else. `null` means "leave it where it is".
 */
export function buildAuthoring(
  parsed: ParseResult,
  from: number,
  to: number,
  kind: AuthoringKind,
  options: AuthoringOptions,
): AuthoringResult {
  const source = parsed.source;
  const hasSelection = from < to;

  if (!hasSelection && kind !== "addition" && kind !== "comment") return { ok: false, refusal: "needsSelection" };
  if (hasSelection && kind === "addition") return { ok: false, refusal: "needsCursor" };

  // Not in code: a selection may contain a whole code span, but not cut into one.
  for (const [a, b] of findCodeRegions(source)) {
    const hits = hasSelection ? a < to && b > from : a <= from && from < b;
    if (hits && !(hasSelection && a >= from && b <= to)) return { ok: false, refusal: "inCode" };
  }

  // Neither edge may fall inside existing markup.
  if (positionInTag(parsed, from) || positionInTag(parsed, to)) return { ok: false, refusal: "inTag" };

  // Existing marks: one that lies wholly in the selection is simply nested.
  // Otherwise the new range must sit inside one of its text segments.
  for (const node of parsed.all) {
    const relevant = hasSelection ? node.from < to && node.to > from : node.from < from && from < node.to;
    if (!relevant) continue;
    if (hasSelection && node.from >= from && node.to <= to) continue;
    if (!contentSegments(node).some((s) => from >= s.lo && to <= s.hi)) return { ok: false, refusal: "overlapsMark" };
  }

  const holder = containerAt(parsed, from);

  if (hasSelection) {
    const selected = source.slice(from, to);
    if (/\r?\n[ \t]*\r?\n/.test(selected)) return { ok: false, refusal: "crossesBlocks" };
    const lines = selected.split(/\r?\n/);
    const lineStart = source.lastIndexOf("\n", from - 1) + 1;
    const startsLine = source.slice(lineStart, from).trim() === "";
    if ((startsLine && BLOCK_MARKER_RE.test(lines[0])) || lines.slice(1).some((l) => BLOCK_MARKER_RE.test(l))) {
      return { ok: false, refusal: "blockSyntax" };
    }
    if (selected.includes("|")) return { ok: false, refusal: "tablePipes" };
  }

  // Nothing new can be written into text that is already marked as deleted.
  if (inDeletedText(holder, from) && kind !== "highlight" && kind !== "comment") {
    return { ok: false, refusal: "inDeletion" };
  }

  const { stamp } = options;
  const selected = hasSelection ? source.slice(from, to) : "";
  const wrap = (text: string, from_: number, to_: number): SourceEdit => ({ from: from_, to: to_, insert: text, expected: source.slice(from_, to_) });

  switch (kind) {
    case "addition": {
      // Typing inside an insertion just extends it: nothing to add.
      if (inInsertedText(holder, from)) return { ok: true, edits: [], cursor: null };
      const open = openTag("insertion", attributes(stamp));
      return { ok: true, edits: [insertAt(source, from, open + CLOSE_TAG)], cursor: from + open.length };
    }
    case "deletion": {
      const text = openTag("deletion", attributes(stamp)) + escapeMarkupText(selected) + CLOSE_TAG;
      return { ok: true, edits: [wrap(text, from, to)], cursor: from + text.length };
    }
    case "highlight": {
      const open = openTag("mark", options.highlightStamp ? attributes(stamp) : "");
      const text = open + escapeMarkupText(selected) + CLOSE_TAG;
      return { ok: true, edits: [wrap(text, from, to)], cursor: from + text.length };
    }
    case "aitext": {
      const text = openTag("aitext", attributes(stamp)) + escapeMarkupText(selected) + CLOSE_TAG;
      return { ok: true, edits: [wrap(text, from, to)], cursor: from + text.length };
    }
    case "substitution": {
      const deletion = openTag("deletion", attributes(stamp)) + escapeMarkupText(selected) + CLOSE_TAG;
      const insertionOpen = openTag("insertion", attributes(stamp));
      return {
        ok: true,
        edits: [wrap(deletion + insertionOpen + CLOSE_TAG, from, to)],
        cursor: from + deletion.length + insertionOpen.length,
      };
    }
    case "comment": {
      const id = nextCommentId(parsed.comments.map((i) => (parsed.all[i] as CommentNode).id));
      const start = commentStart(id, options.commentBody ?? "", stamp);
      const end = commentEnd(id);
      // The cursor goes inside the empty body, between the start element's two tags.
      const inBody = from + start.length - CLOSE_TAG.length;
      if (!hasSelection) return { ok: true, edits: [insertAt(source, from, start + end)], cursor: inBody };
      return { ok: true, edits: [insertAt(source, to, end), insertAt(source, from, start)], cursor: inBody };
    }
  }
}

/** The innermost node of `kind` whose extent holds `offset` (ends inclusive), or null. */
export function nodeOfKindAt<K extends ReviewNode["kind"]>(
  parsed: ParseResult,
  offset: number,
  kind: K,
): Extract<ReviewNode, { kind: K }> | null {
  let best: ReviewNode | null = null;
  for (const node of parsed.all) {
    if (node.kind !== kind) continue;
    if (node.from <= offset && offset <= node.to && (!best || node.from >= best.from)) best = node;
  }
  return best as Extract<ReviewNode, { kind: K }> | null;
}

/** The line number (1-based) of an offset. */
export function lineNumberOf(source: string, offset: number): number {
  let line = 1;
  const end = Math.min(offset, source.length);
  for (let i = 0; i < end; i++) {
    if (source.charCodeAt(i) === 10) line++;
  }
  return line;
}
