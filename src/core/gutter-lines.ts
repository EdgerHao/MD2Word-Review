// Which lines carry which marks — shared by the gutter markers. Pure logic.

import { parse } from "./parser.ts";
import type { ChangeNode, CommentNode } from "./model.ts";

export interface LineMarks {
  /** Lines (0-based) with at least one change, to their change node indexes. */
  changes: Map<number, number[]>;
  /** Lines (0-based) with a comment start, to the thread's first comment index. */
  comments: Map<number, number[]>;
}

/** Group marks by the line their payload starts on. */
export function lineMarks(source: string): LineMarks {
  const parsed = parse(source);
  const changes = new Map<number, number[]>();
  const comments = new Map<number, number[]>();
  const lineAt = (offset: number): number => {
    let n = 0;
    for (let i = 0; i < offset && i < source.length; i++) if (source.charCodeAt(i) === 10) n++;
    return n;
  };
  parsed.changes.forEach((idx) => {
    const node = parsed.all[idx] as ChangeNode;
    const line = lineAt(node.innerFrom);
    const list = changes.get(line) ?? [];
    list.push(idx);
    changes.set(line, list);
  });
  parsed.comments.forEach((idx) => {
    const node = parsed.all[idx] as CommentNode;
    if (parsed.threads[parsed.commentThread[idx]]?.comments[0] !== idx) return; // replies with their root
    const line = lineAt(node.from);
    const list = comments.get(line) ?? [];
    list.push(idx);
    comments.set(line, list);
  });
  return { changes, comments };
}

/** True when the source has no marks worth showing a gutter for. */
export function isEmptyMarks(source: string): boolean {
  const m = lineMarks(source);
  return m.changes.size === 0 && m.comments.size === 0;
}
