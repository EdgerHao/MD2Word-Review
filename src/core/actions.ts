// Actions: everything that resolves, removes or adds review marks, expressed
// as pure functions from a parse result to SourceEdits.
//
// One engine drives it all — `renderChildren` re-emits a range of the
// document with every mark inside it rewritten according to a `ResolvePlan`.
// Accepting one change, accepting everything, accepting whatever lies in a
// selection and finalizing a note are the same walk with different plans and
// ranges. Text outside the marks that are actually resolved is copied
// verbatim, so an operation never reformats prose it does not touch.
//
// The accept/reject semantics follow Word:
//   addition    accept → keep the text   reject → remove it
//   deletion    accept → remove it       reject → keep the text
//   substitution accept → new text       reject → old text

import type {
  AitextNode,
  ChangeNode,
  CommentNode,
  HighlightNode,
  ParseResult,
  Resolution,
  ReviewNode,
} from "./model.ts";
import { isChange } from "./model.ts";
import type { SourceEdit } from "./edits.ts";
import { commentEnd, commentStart, escapePlain, nextCommentId } from "./writer.ts";
import type { Stamp } from "./writer.ts";

// ---------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------

export interface ResolvePlan {
  /** What happens to a change reached by the walk. */
  change(node: ChangeNode): Resolution;
  /** Whether a highlight loses its wrapper. */
  stripHighlight(node: HighlightNode): boolean;
  /** Whether an AI-text mark loses its wrapper. */
  stripAitext(node: AitextNode): boolean;
  /**
   * Whether a comment's two elements are removed. `inChange` is true when the
   * comment sits inside a change that is being resolved — such comments
   * explain that change and normally go with it.
   */
  stripComment(node: CommentNode, inChange: boolean): boolean;
}

/** Resolving a change: everything nested in it resolves the same way and its comments go with it. */
export function cascade(action: Resolution, opts: { stripCommentsEverywhere?: boolean } = {}): ResolvePlan {
  return {
    change: () => action,
    stripHighlight: () => false,
    stripAitext: () => false,
    stripComment: (_node, inChange) => opts.stripCommentsEverywhere === true || inChange,
  };
}

export interface FinalizeOptions {
  additions: Resolution;
  deletions: Resolution;
  substitutions: Resolution;
  stripHighlights: boolean;
  stripAitext: boolean;
  stripComments: boolean;
}

/** The usual reading of "finalize": keep what was written, keep the original where it was cut, drop every discussion. */
export const DEFAULT_FINALIZE: FinalizeOptions = {
  additions: "accept",
  deletions: "reject",
  substitutions: "reject",
  stripHighlights: true,
  stripAitext: true,
  stripComments: true,
};

export function finalizePlan(opts: FinalizeOptions): ResolvePlan {
  return {
    change: (node) => {
      switch (node.kind) {
        case "addition":
          return opts.additions;
        case "deletion":
          return opts.deletions;
        case "substitution":
          return opts.substitutions;
      }
    },
    stripHighlight: () => opts.stripHighlights,
    stripAitext: () => opts.stripAitext,
    stripComment: () => opts.stripComments,
  };
}

// ---------------------------------------------------------------------------
// The rendering engine
// ---------------------------------------------------------------------------

/** First index in `kids` (sorted by position, siblings never overlap) whose node ends after `pos`. */
function lowerBoundByEnd(parsed: ParseResult, kids: number[], pos: number): number {
  let lo = 0;
  let hi = kids.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (parsed.all[kids[mid]].to <= pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The range of a node's content: its payload, or for a comment the text it comments. */
function contentRange(node: ReviewNode): [number, number] {
  if (node.kind === "comment") return [node.startTo, node.endFrom];
  if (node.kind === "substitution") return [node.innerFrom, node.newTo];
  return [node.innerFrom, node.innerTo];
}

/** Re-emit `source[a, b)`, a stretch inside `container` (-1 for the document), with marks resolved per `plan`. */
function renderChildren(
  parsed: ParseResult,
  container: number,
  a: number,
  b: number,
  plan: ResolvePlan,
  inChange: boolean,
): string {
  if (a >= b) return "";
  const src = parsed.source;
  const all = parsed.all;
  const kids = container === -1 ? parsed.topLevel : all[container].children;
  let out = "";
  let pos = a;
  for (let i = lowerBoundByEnd(parsed, kids, a); i < kids.length; i++) {
    const idx = kids[i];
    const child = all[idx];
    if (child.from >= b) break;
    const ti = parsed.commentThread[idx];
    // A reply is always drawn together with its root, never on its own.
    if (child.kind === "comment" && ti >= 0 && parsed.threads[ti].comments[0] !== idx) continue;
    if (child.from < a || child.to > b) {
      // Only part of it lies in the range: its own tags stay, what is inside is resolved.
      const inner = contentRange(child);
      const lo = Math.max(a, inner[0]);
      const hi = Math.min(b, inner[1]);
      if (lo < hi) {
        out += src.slice(pos, lo) + renderChildren(parsed, idx, lo, hi, plan, inChange || isChange(child));
        pos = hi;
      }
      continue;
    }
    if (child.kind === "comment" && ti >= 0) {
      const thread = parsed.threads[ti];
      if (thread.comments[0] !== idx) continue; // a reply is drawn with its root
      if (thread.to <= b) {
        out += src.slice(pos, child.from) + renderThread(parsed, ti, plan, inChange);
        pos = thread.to;
      } else {
        // The range cuts through the thread's elements: stop here and leave
        // the thread whole. Nothing beyond `b` may be copied out.
        break;
      }
      continue;
    }
    out += src.slice(pos, child.from) + renderNode(parsed, idx, plan, inChange);
    pos = child.to;
  }
  out += src.slice(pos, b);
  return out;
}

function renderThread(parsed: ParseResult, ti: number, plan: ResolvePlan, inChange: boolean): string {
  const thread = parsed.threads[ti];
  const rootIdx = thread.comments[0];
  const root = parsed.all[rootIdx] as CommentNode;
  const src = parsed.source;
  const inner = renderChildren(parsed, rootIdx, thread.anchorFrom, thread.anchorTo, plan, inChange);
  // A thread wrapped exactly around a change is that change's rationale as much as one
  // inside it: resolving everything resolves that change, and the thread goes with it.
  if (!plan.stripComment(root, inChange || thread.hostChange !== null)) {
    return src.slice(thread.from, thread.anchorFrom) + inner + src.slice(thread.anchorTo, thread.to);
  }
  return inner;
}

function renderNode(parsed: ParseResult, idx: number, plan: ResolvePlan, inChange: boolean): string {
  const node = parsed.all[idx];
  const src = parsed.source;
  switch (node.kind) {
    case "addition":
      return plan.change(node) === "accept"
        ? renderChildren(parsed, idx, node.innerFrom, node.innerTo, plan, true)
        : "";
    case "deletion":
      return plan.change(node) === "accept"
        ? ""
        : renderChildren(parsed, idx, node.innerFrom, node.innerTo, plan, true);
    case "substitution":
      return plan.change(node) === "accept"
        ? renderChildren(parsed, idx, node.newFrom, node.newTo, plan, true)
        : renderChildren(parsed, idx, node.innerFrom, node.innerTo, plan, true);
    case "highlight":
    case "aitext": {
      const strip = node.kind === "highlight" ? plan.stripHighlight(node) : plan.stripAitext(node);
      const inner = renderChildren(parsed, idx, node.innerFrom, node.innerTo, plan, inChange);
      return strip ? inner : src.slice(node.from, node.innerFrom) + inner + src.slice(node.innerTo, node.to);
    }
    case "comment": {
      // Reached here only for a root that renderChildren did not take itself.
      const ti = parsed.commentThread[idx];
      return ti >= 0 && parsed.threads[ti].comments[0] === idx
        ? renderThread(parsed, ti, plan, inChange)
        : src.slice(node.from, node.to);
    }
  }
}

/**
 * The edit that applies `plan` to `[from, to)`, or null when the plan changes
 * nothing there. Marks that only partly overlap the range keep their tags;
 * whatever lies inside them within the range is still resolved.
 */
export function resolveRange(parsed: ParseResult, from: number, to: number, plan: ResolvePlan): SourceEdit | null {
  if (from >= to) return null;
  const original = parsed.source.slice(from, to);
  const rendered = renderChildren(parsed, -1, from, to, plan, false);
  return rendered === original ? null : { from, to, insert: rendered, expected: original };
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

/** The thread attached to a change: hosted inside it, or wrapped exactly around it. */
export function attachedThread(parsed: ParseResult, changeIdx: number): number {
  for (let ti = 0; ti < parsed.threads.length; ti++) {
    if (parsed.threads[ti].hostChange === changeIdx) return ti;
  }
  return -1;
}

/** Index in `parsed.all` of the node at the same position with the same kind — nodes are matched by place, not by object identity. */
function indexInAll(parsed: ParseResult, node: ReviewNode): number {
  let lo = 0;
  let hi = parsed.all.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (parsed.all[mid].from < node.from) lo = mid + 1;
    else hi = mid - 1;
  }
  for (let i = lo; i < parsed.all.length && parsed.all[i].from === node.from; i++) {
    if (parsed.all[i].to === node.to && parsed.all[i].kind === node.kind) return i;
  }
  return -1;
}

/** Resolve one change; the thread attached to it goes with it. */
export function resolveChangeEdits(parsed: ParseResult, node: ChangeNode, action: Resolution): SourceEdit[] {
  const idx = indexInAll(parsed, node);
  let from = node.from;
  let to = node.to;
  const ti = idx >= 0 ? attachedThread(parsed, idx) : -1;
  if (ti >= 0) {
    from = Math.min(from, parsed.threads[ti].from);
    to = Math.max(to, parsed.threads[ti].to);
  }
  const plan: ResolvePlan = {
    change: () => action,
    stripHighlight: () => false,
    stripAitext: () => false,
    stripComment: () => true,
  };
  const edit = resolveRange(parsed, from, to, plan);
  return edit ? [edit] : [];
}

/**
 * The stretch of the document over which a top-level mark is resolved. A
 * comment thread is one unit: its root stands for the whole thread, over the
 * thread's extent — which reaches past the root's own end element when there
 * are replies — and a reply has no extent of its own.
 */
function extentOf(parsed: ParseResult, idx: number): [number, number] | null {
  const node = parsed.all[idx];
  if (node.kind !== "comment") return [node.from, node.to];
  const ti = parsed.commentThread[idx];
  if (ti < 0) return [node.from, node.to];
  const thread = parsed.threads[ti];
  return thread.comments[0] === idx ? [thread.from, thread.to] : null;
}

/** Resolve every change in the note (or in `[from, to)`); comments and highlights stay unless asked otherwise. */
export function resolveAllEdits(
  parsed: ParseResult,
  action: Resolution,
  range: [number, number] | null = null,
  opts: { stripComments?: boolean } = {},
): SourceEdit[] {
  const plan = cascade(action, { stripCommentsEverywhere: opts.stripComments === true });
  const [from, to] = range ?? [0, parsed.source.length];
  const edits: SourceEdit[] = [];
  for (const idx of parsed.topLevel) {
    const extent = extentOf(parsed, idx);
    if (!extent) continue;
    if (extent[1] <= from) continue;
    if (extent[0] >= to) break;
    // A top-level mark cut by the range is handled through its own extent.
    const lo = Math.max(from, extent[0]);
    const hi = Math.min(to, extent[1]);
    const edit = resolveRange(parsed, lo, hi, plan);
    if (edit) edits.push(edit);
  }
  return edits;
}

/** Whether the note (or range) holds any change. */
export function hasChangesInRange(parsed: ParseResult, from: number, to: number): boolean {
  return parsed.changes.some((i) => {
    const n = parsed.all[i];
    return n.from < to && n.to > from;
  });
}

// ---------------------------------------------------------------------------
// Highlights and AI-text marks
// ---------------------------------------------------------------------------

/** Take the wrapper off, content and nested marks untouched. */
export function unwrapEdit(node: HighlightNode | AitextNode): SourceEdit {
  return { from: node.from, to: node.to, insert: node.text, expected: node.raw + node.text + closeOf(node) };
}

function closeOf(node: ReviewNode): string {
  return node.dialect === "pm" ? "]{" + pmClass(node) + "}" : "</span>";
}

function pmClass(node: ReviewNode): string {
  switch (node.kind) {
    case "highlight":
      return ".mark";
    case "aitext":
      return ".aitext";
    default:
      return "";
  }
}

// ---------------------------------------------------------------------------
// Comments
// ---------------------------------------------------------------------------

/**
 * Remove one message: its start element whole, and the two tags of its end
 * element. Only the tags of the end element go, because in a document that
 * came back from Word the end elements of a thread are nested and may hold
 * other messages' ends.
 */
export function deleteCommentEdits(node: CommentNode): SourceEdit[] {
  const closeLen = node.endRaw.length - node.endRaw.lastIndexOf("</span>");
  const openLen = node.endRaw.indexOf(">") + 1;
  const tagsOnly = closeLen > 0 && openLen > 0 && node.endRaw.length - openLen - closeLen > 0;
  if (!tagsOnly) {
    return [
      { from: node.endFrom, to: node.to, insert: "", expected: node.endRaw },
      { from: node.from, to: node.startTo, insert: "", expected: node.raw },
    ];
  }
  return [
    { from: node.to - closeLen, to: node.to, insert: "", expected: node.endRaw.slice(-closeLen) },
    { from: node.endFrom, to: node.endFrom + openLen, insert: "", expected: node.endRaw.slice(0, openLen) },
    { from: node.from, to: node.startTo, insert: "", expected: node.raw },
  ];
}

/**
 * Remove a whole thread and, when it is the last thing holding it up, the
 * highlight it is anchored to. The text that was commented is never touched.
 */
export function deleteThreadEdits(parsed: ParseResult, ti: number): SourceEdit[] {
  const thread = parsed.threads[ti];
  const edits: SourceEdit[] = [];
  for (const idx of thread.comments) {
    edits.push(...deleteCommentEdits(parsed.all[idx] as CommentNode));
  }
  if (thread.anchorHighlight !== null) {
    edits.push(unwrapEdit(parsed.all[thread.anchorHighlight] as HighlightNode));
  }
  return edits;
}

/** Replace a comment's body. The text is escaped here — callers pass plain text. */
export function editCommentEdit(node: CommentNode, body: string): SourceEdit {
  return { from: node.innerFrom, to: node.innerTo, insert: escapePlain(body), expected: node.text };
}

const ANCHOR_CONTEXT = 40;

/**
 * Add a reply to a thread: a new comment on the same range. Its start element
 * goes after the last start element, its end element after the last end
 * element, which keeps the thread contiguous.
 */
export function appendReplyEdits(parsed: ParseResult, ti: number, body: string, stamp: Stamp): SourceEdit[] {
  const thread = parsed.threads[ti];
  const src = parsed.source;
  let lastStart = 0;
  let lastEnd = 0;
  for (const idx of thread.comments) {
    const c = parsed.all[idx] as CommentNode;
    lastStart = Math.max(lastStart, c.startTo);
    lastEnd = Math.max(lastEnd, c.to);
  }
  const id = nextCommentId(parsed.comments.map((i) => (parsed.all[i] as CommentNode).id));
  return [
    {
      from: lastEnd,
      to: lastEnd,
      insert: commentEnd(id),
      expected: "",
      before: src.slice(Math.max(0, lastEnd - ANCHOR_CONTEXT), lastEnd),
    },
    {
      from: lastStart,
      to: lastStart,
      insert: commentStart(id, body, stamp),
      expected: "",
      before: src.slice(Math.max(0, lastStart - ANCHOR_CONTEXT), lastStart),
    },
  ];
}

/** Comment on a change by wrapping a new thread exactly around it. */
export function commentOnChangeEdits(
  parsed: ParseResult,
  node: ReviewNode,
  body: string,
  stamp: Stamp,
): SourceEdit[] {
  const src = parsed.source;
  const id = nextCommentId(parsed.comments.map((i) => (parsed.all[i] as CommentNode).id));
  return [
    {
      from: node.to,
      to: node.to,
      insert: commentEnd(id),
      expected: "",
      before: src.slice(Math.max(0, node.to - ANCHOR_CONTEXT), node.to),
    },
    {
      from: node.from,
      to: node.from,
      insert: commentStart(id, body, stamp),
      expected: "",
      before: src.slice(Math.max(0, node.from - ANCHOR_CONTEXT), node.from),
    },
  ];
}

// ---------------------------------------------------------------------------
// Finalize
// ---------------------------------------------------------------------------

export interface FinalizeSummary {
  additionsAccepted: number;
  additionsRejected: number;
  deletionsAccepted: number;
  deletionsRejected: number;
  substitutionsAccepted: number;
  substitutionsRejected: number;
  highlights: number;
  aitext: number;
  comments: number;
}

export function summarizeFinalize(parsed: ParseResult, opts: FinalizeOptions): FinalizeSummary {
  const s: FinalizeSummary = {
    additionsAccepted: 0,
    additionsRejected: 0,
    deletionsAccepted: 0,
    deletionsRejected: 0,
    substitutionsAccepted: 0,
    substitutionsRejected: 0,
    highlights: 0,
    aitext: 0,
    comments: 0,
  };
  for (const node of parsed.all) {
    switch (node.kind) {
      case "addition":
        if (opts.additions === "accept") s.additionsAccepted++;
        else s.additionsRejected++;
        break;
      case "deletion":
        if (opts.deletions === "accept") s.deletionsAccepted++;
        else s.deletionsRejected++;
        break;
      case "substitution":
        if (opts.substitutions === "accept") s.substitutionsAccepted++;
        else s.substitutionsRejected++;
        break;
      case "highlight":
        s.highlights++;
        break;
      case "aitext":
        s.aitext++;
        break;
      case "comment":
        s.comments++;
        break;
    }
  }
  return s;
}

/** Resolve everything in the note according to the options. One edit per top-level mark; a comment thread counts as one. */
export function finalizeEdits(parsed: ParseResult, opts: FinalizeOptions): SourceEdit[] {
  const plan = finalizePlan(opts);
  const edits: SourceEdit[] = [];
  for (const idx of parsed.topLevel) {
    const extent = extentOf(parsed, idx);
    if (!extent) continue;
    const edit = resolveRange(parsed, extent[0], extent[1], plan);
    if (edit) edits.push(edit);
  }
  return edits;
}

// ---------------------------------------------------------------------------
// Plain-text projections
// ---------------------------------------------------------------------------

/** The note as it reads once every change is accepted (or rejected) and the comments are gone — for "save a clean copy". */
export function renderClean(parsed: ParseResult, action: Resolution): string {
  return (
    renderChildren(parsed, -1, 0, parsed.source.length, finalizePlan({
      additions: action,
      deletions: action,
      substitutions: action,
      stripHighlights: true,
      stripAitext: true,
      stripComments: true,
    }), false)
  );
}
