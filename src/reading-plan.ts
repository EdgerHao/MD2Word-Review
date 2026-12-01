// Pure planning helpers for the reading-mode post-processor. Kept free of
// Obsidian imports so they can be tested in Node.
//
// Adapted from obsidian-track-changes (MIT).

import type { ParseResult, ReviewNode } from "./core/model.ts";

/**
 * The `[from, to)` character offsets in `source` of the inclusive line range
 * `[lineStart, lineEnd]`. The trailing newline of the last line is excluded.
 */
export function sectionCharRange(source: string, lineStart: number, lineEnd: number): [number, number] {
  let pos = 0;
  let line = 0;
  while (line < lineStart && pos <= source.length) {
    const nl = source.indexOf("\n", pos);
    if (nl === -1) return [source.length, source.length];
    pos = nl + 1;
    line++;
  }
  const from = pos;
  while (line <= lineEnd && pos < source.length) {
    const nl = source.indexOf("\n", pos);
    if (nl === -1) {
      pos = source.length;
      break;
    }
    pos = nl + 1;
    line++;
  }
  const to = pos > from && source[pos - 1] === "\n" ? pos - 1 : pos;
  return [from, to];
}

/**
 * The class of the *first* element a mark renders as. A replacement is two
 * elements (deletion, then insertion); a comment is two as well (start, end).
 * In both cases the second element is recognised by order, not by class.
 */
export function widgetClassOf(node: ReviewNode): string {
  switch (node.kind) {
    case "addition":
      return "insertion";
    case "deletion":
    case "substitution":
      return "deletion";
    case "highlight":
      return "mark";
    case "comment":
      return "comment-start";
    default:
      return node.kind;
  }
}

export interface MatchedMark<T> {
  element: T;
  node: ReviewNode;
}

/**
 * Pair rendered review elements with the marks they came from. Both lists are
 * in document order. One mark can render as two elements: a replacement
 * (deletion then insertion) and a comment (start then end). The second
 * element of such a pair is matched by order; anything that does not line up
 * is skipped. Returns the elements that found their mark.
 */
export function matchMarks<T>(elements: T[], classes: string[], nodes: ReviewNode[]): MatchedMark<T>[] {
  const out: MatchedMark<T>[] = [];
  let cursor = 0;
  // A replacement's insertion element must come right after its deletion element.
  let pendingInsertion: ReviewNode | null = null;
  // Comments on one range open in order and close in reverse order:
  //   <start A>…</><start B>…</> text <end A></><end B></>
  const openComments: ReviewNode[] = [];

  for (let i = 0; i < elements.length; i++) {
    const cls = classes[i];
    if (pendingInsertion && cls === "insertion") {
      out.push({ element: elements[i], node: pendingInsertion });
      pendingInsertion = null;
      continue;
    }
    pendingInsertion = null;
    // A comment's end element closes the comment that opened last.
    if (cls === "comment-end" && openComments.length > 0) {
      out.push({ element: elements[i], node: openComments.pop() as ReviewNode });
      continue;
    }
    // A comment's end element standing alone belongs to a comment that began earlier.
    const want = cls === "comment-end" ? "comment-start" : cls;
    let k = cursor;
    while (k < nodes.length && widgetClassOf(nodes[k]) !== want) k++;
    if (k >= nodes.length) continue;
    const node = nodes[k];
    out.push({ element: elements[i], node });
    if (node.kind === "substitution" && cls === "deletion") pendingInsertion = node;
    if (node.kind === "comment" && cls === "comment-start") openComments.push(node);
    cursor = k + 1;
  }
  return out;
}

/**
 * The marks a section has to know about, in document order: those that begin
 * inside it, plus a comment that began earlier and ends inside it.
 */
export function marksInRange(parsed: ParseResult, from: number, to: number): ReviewNode[] {
  const out: ReviewNode[] = [];
  for (const node of parsed.all) {
    if (node.from >= to) break;
    if (node.from >= from) out.push(node);
    else if (node.kind === "comment" && node.endFrom >= from && node.endFrom < to) out.push(node);
  }
  return out;
}

/**
 * The index of the comment thread whose commented text covers all of `[from, to)`, or -1.
 * Of nested threads the innermost one wins (it has the higher index).
 */
export function threadAround(parsed: ParseResult, from: number, to: number): number {
  return interiorThread(parsed, from, to);
}

/**
 * Like `threadAround`, but skips every thread in `handled` — those that have
 * an element in the section, and so are drawn from their own elements. A
 * section can hold a small thread and still lie inside a larger one.
 */
export function interiorThread(parsed: ParseResult, from: number, to: number, handled: ReadonlySet<number> = new Set()): number {
  let best = -1;
  for (let ti = 0; ti < parsed.threads.length; ti++) {
    if (handled.has(ti)) continue;
    const thread = parsed.threads[ti];
    if (thread.anchorFrom <= from && to <= thread.anchorTo) best = ti;
  }
  return best;
}
