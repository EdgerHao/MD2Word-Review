// Data model shared by the parser, the actions, the editor and the panels.
//
// A parsed document is a forest of review marks. `all` lists every mark in
// document order (nested ones included); `nodes` lists only the top-level
// marks, which are mutually non-overlapping — that is the invariant the
// review panel, the accept/reject-all commands and the vault index rely on.

export type Dialect = "rvm" | "pm";

/** What becomes of a change when it is resolved. */
export type Resolution = "accept" | "reject";

export type ChangeKind = "addition" | "deletion" | "substitution";

export type NodeKind = ChangeKind | "highlight" | "aitext" | "comment";

export interface BaseNode {
  kind: NodeKind;
  dialect: Dialect;
  /** Offset of the first character of the mark (the `<` or `[` of its opening construct). */
  from: number;
  /** Offset just past the last character of the mark. */
  to: number;
  /** Source text of the mark's opening element. */
  raw: string;
  /** `author` attribute, decoded; null when absent or empty. */
  metaAuthor: string | null;
  /** `date` attribute as written; null when absent. Display-only. */
  metaDate: string | null;
  /** Every attribute except `class`, keys lowercased, values decoded. */
  metaAttrs: Record<string, string>;
  /** Offset where the payload text starts. */
  innerFrom: number;
  /** Offset where the payload text ends. */
  innerTo: number;
  /** Payload text, verbatim from the source. */
  text: string;
  /** Index in `all` of the mark whose payload contains this one; -1 at top level. */
  parent: number;
  /** Indexes in `all` of the marks directly inside this one, in document order. */
  children: number[];
}

export interface AdditionNode extends BaseNode {
  kind: "addition";
}

export interface DeletionNode extends BaseNode {
  kind: "deletion";
}

/**
 * Not a construct of its own: a deletion element immediately followed by an
 * insertion element with the same author. `innerFrom`/`innerTo` bound the old
 * text, `newFrom`/`newTo` the new text, `junction` is where the two elements
 * meet.
 */
export interface SubstitutionNode extends BaseNode {
  kind: "substitution";
  oldText: string;
  newText: string;
  newFrom: number;
  newTo: number;
  junction: number;
}

export interface HighlightNode extends BaseNode {
  kind: "highlight";
}

export interface AitextNode extends BaseNode {
  kind: "aitext";
}

/**
 * A comment is one message. Its two elements are separate: the start element
 * `[from, startTo)` carries the body, the end element `[endFrom, to)` closes
 * the range. Everything in between is the commented text.
 */
export interface CommentNode extends BaseNode {
  kind: "comment";
  /** Decimal string pairing the two elements. */
  id: string;
  /** Offset just past the start element's `</span>`. */
  startTo: number;
  /** Offset of the end element's `<`. */
  endFrom: number;
  /** Source text of the end element. */
  endRaw: string;
}

export type ReviewNode =
  | AdditionNode
  | DeletionNode
  | SubstitutionNode
  | HighlightNode
  | AitextNode
  | CommentNode;

export type ChangeNode = AdditionNode | DeletionNode | SubstitutionNode;

/** A root comment plus its replies: comments commenting the exact same range. */
export interface Thread {
  /** Indexes in `all`: the root first, then the replies in document order. */
  comments: number[];
  /** Envelope of every comment element of the thread. */
  from: number;
  to: number;
  /** The commented range: `[startTo of the comments, endFrom of the comments)`. */
  anchorFrom: number;
  anchorTo: number;
  /** Index of a highlight that covers exactly the anchor range, or null. */
  anchorHighlight: number | null;
  /** Index of the change whose payload holds the whole thread, or null. */
  hostChange: number | null;
}

export interface ParseResult {
  source: string;
  /** Every mark, nested ones included, in document order. */
  all: ReviewNode[];
  /** Indexes in `all` of the top-level marks (mutually non-overlapping). */
  topLevel: number[];
  /** Indexes in `all` of every change, nested ones included. */
  changes: number[];
  /** Indexes in `all` of every comment. */
  comments: number[];
  /** Comment threads, in document order. */
  threads: Thread[];
  /** For each index in `all`, the thread it belongs to, or -1. */
  commentThread: number[];
  /** Problems found while parsing; see lint.ts for the full check. */
  problems: ParseProblem[];
}

export interface ParseProblem {
  message: string;
  from: number;
  to: number;
}

export function isChange(node: ReviewNode): node is ChangeNode {
  return node.kind === "addition" || node.kind === "deletion" || node.kind === "substitution";
}

export function isComment(node: ReviewNode): node is CommentNode {
  return node.kind === "comment";
}
