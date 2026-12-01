// Turning ordinary edits into tracked changes. Pure text logic, no Obsidian:
// given a document and one edit (CodeMirror's {from, to, insert} shape), produce
// the document with the edit expressed as RVM marks, plus where the cursor
// should land. The editor layer turns the resulting text back into a minimal
// change set before dispatching, so undo still works transaction by transaction.

import { parse } from "./parser.ts";
import { escapeMarkupText, type Stamp } from "./writer.ts";
import type { ParseResult, ReviewNode } from "./model.ts";

export interface EditOp {
  from: number;
  to: number;
  insert: string;
}

export interface TrackedResult {
  source: string;
  /** Offset in the new source where the caret should be. */
  cursor: number;
  /** True when the edit was absorbed by an existing mark and left the text otherwise alone. */
  plain: boolean;
}

interface TrackContext {
  parsed: ParseResult;
  stamp: Stamp;
  /** The name treated as "me" when deciding whether an insertion is my own. */
  localAuthor: string;
}

const startTag = (kind: string, stamp: Stamp): string => {
  const attrs: string[] = [];
  if (stamp.author) attrs.push(`author="${escapeAttr(stamp.author)}"`);
  if (stamp.date) attrs.push(`date="${escapeAttr(stamp.date)}"`);
  return `<span class="${kind}"${attrs.length ? " " + attrs.join(" ") : ""}>`;
};
const escapeAttr = (v: string): string =>
  v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A node that covers `[from,to)` strictly inside its payload (so the edit is within the mark). */
function nodeCovering(ctx: TrackContext, from: number, to: number): ReviewNode | null {
  for (const idx of ctx.parsed.changes) {
    const n = ctx.parsed.all[idx];
    if (n.innerFrom <= from && to <= n.innerTo) return n;
  }
  return null;
}

/** True when `node` was authored by the current user. A mark with no author is
 * one the plugin wrote for the local user (stamp() omits an empty name), so it
 * counts as mine too. */
function isMine(ctx: TrackContext, node: ReviewNode): boolean {
  const a = node.metaAuthor;
  if (a === null) return true; // written with an empty local name
  return ctx.localAuthor !== "" && a === ctx.localAuthor;
}

/** Split text into lines, keeping each line's terminator with it. */
function lines(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") {
      out.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) out.push(text.slice(start));
  return out;
}

/** The part of a line that is not Markdown structure (leading list marker, quote, heading). */
function splitLine(line: string): { prefix: string; text: string; terminator: string } {
  let terminator = "";
  let body = line;
  if (body.endsWith("\n")) {
    terminator = "\n";
    body = body.slice(0, -1);
  }
  const m = /^(\s*(?:[-*+]\s+|\d+[.)]\s+|>\s*|#{1,6}\s+)?)/.exec(body);
  const prefix = m ? m[1] : "";
  return { prefix, text: body.slice(prefix.length), terminator };
}

/** Wrap inserted text as one insertion per line, never covering a block marker. */
function wrapInput(text: string, stamp: Stamp): string {
  let out = "";
  for (const line of lines(text)) {
    const { prefix, text: body, terminator } = splitLine(line);
    out += prefix + (body ? startTag("insertion", stamp) + escapeMarkupText(body) + "</span>" : "") + terminator;
  }
  return out;
}

/** Wrap deleted text as deletions, leaving newlines as ordinary text. */
function wrapRemoval(text: string, stamp: Stamp): string {
  let out = "";
  for (const line of lines(text)) {
    const { prefix, text: body, terminator } = splitLine(line);
    out += prefix + (body ? startTag("deletion", stamp) + escapeMarkupText(body) + "</span>" : "") + terminator;
  }
  return out;
}

/**
 * Rewrite `op` as tracked changes. The returned source is the whole document
 * after the edit; `cursor` is an offset in it.
 */
export function trackEdit(source: string, op: EditOp, stamp: Stamp, localAuthor = ""): TrackedResult {
  const ctx: TrackContext = { parsed: parse(source), stamp, localAuthor };
  const deleted = source.slice(op.from, op.to);
  const inserted = op.insert;

  // --- A deletion (backspace / delete) of text inside my own insertion:
  // ordinary editing — shrink that insertion, do not nest marks.
  if (deleted && !inserted) {
    const node = nodeCovering(ctx, op.from, op.to);
    if (node && node.kind === "addition" && isMine(ctx, node)) {
      const next = source.slice(0, op.from) + source.slice(op.to);
      return { source: next, cursor: op.from, plain: true };
    }
    // Inside a deletion mark: the edit has no visible effect — keep the text.
    if (node && node.kind === "deletion") {
      return { source, cursor: op.to, plain: false };
    }
    // Otherwise track the deletion, keeping the original text wrapped.
    const wrapped = wrapRemoval(deleted, stamp);
    const next = source.slice(0, op.from) + wrapped + source.slice(op.to);
    return { source: next, cursor: op.from + wrapped.length, plain: false };
  }

  // --- A pure insertion.
  if (!deleted && inserted) {
    const node = nodeCovering(ctx, op.from, op.from);
    if (node && node.kind === "addition" && isMine(ctx, node)) {
      // Extend my own insertion: insert the plain text inside its payload.
      const next = source.slice(0, op.from) + inserted + source.slice(op.from);
      return { source: next, cursor: op.from + inserted.length, plain: true };
    }
    if (node && node.kind === "deletion") {
      return { source, cursor: op.from, plain: false };
    }
    const wrapped = wrapInput(inserted, stamp);
    const next = source.slice(0, op.from) + wrapped + source.slice(op.from);
    return { source: next, cursor: op.from + wrapped.length, plain: false };
  }

  // --- A replacement (typing over a selection, or paste over one).
  if (deleted && inserted) {
    const node = nodeCovering(ctx, op.from, op.to);
    if (node && node.kind === "addition" && isMine(ctx, node)) {
      const next = source.slice(0, op.from) + inserted + source.slice(op.to);
      return { source: next, cursor: op.from + inserted.length, plain: true };
    }
    if (node && node.kind === "deletion") {
      return { source, cursor: op.to, plain: false };
    }
    const wrapped = wrapRemoval(deleted, stamp) + wrapInput(inserted, stamp);
    const next = source.slice(0, op.from) + wrapped + source.slice(op.to);
    return { source: next, cursor: op.from + wrapped.length, plain: false };
  }

  // No-op edit.
  return { source, cursor: op.from, plain: true };
}
