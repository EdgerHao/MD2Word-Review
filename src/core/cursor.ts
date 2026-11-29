// Actions bound to the cursor: accept or reject whatever the cursor is on,
// remove a highlight, drop an AI-text mark, delete a comment. Pure functions.

import type { HighlightNode, ParseResult, Resolution } from "./model.ts";
import { findChangeAt } from "./parser.ts";
import { deleteCommentEdits, resolveChangeEdits, unwrapEdit } from "./actions.ts";
import { nodeOfKindAt } from "./authoring.ts";
import type { SourceEdit } from "./edits.ts";

export type CursorAction = "accept" | "reject" | "remove-highlight" | "strip-aitext" | "delete-comment";

export type CursorMiss = "noChange" | "anchoredHighlight" | "noHighlight" | "noAitext" | "noComment";

export type CursorResult = { edits: SourceEdit[] } | { none: CursorMiss };

/**
 * Edits for `action` at `offset` (ends inclusive), or the reason there are none.
 * Mirrors the panel: a highlight that anchors a thread is not removed on its
 * own, and deleting a thread's last message takes its anchor highlight along.
 */
export function editsAtCursor(parsed: ParseResult, offset: number, action: CursorAction): CursorResult {
  if (action === "accept" || action === "reject") {
    const change = findChangeAt(parsed, offset);
    if (!change) return { none: "noChange" };
    const resolution: Resolution = action;
    return { edits: resolveChangeEdits(parsed, change, resolution) };
  }
  if (action === "remove-highlight") {
    const highlight = nodeOfKindAt(parsed, offset, "highlight");
    if (!highlight) return { none: "noHighlight" };
    if (parsed.threads.some((t) => t.anchorHighlight === parsed.all.indexOf(highlight))) {
      return { none: "anchoredHighlight" };
    }
    return { edits: [unwrapEdit(highlight)] };
  }
  if (action === "strip-aitext") {
    const node = nodeOfKindAt(parsed, offset, "aitext");
    if (!node) return { none: "noAitext" };
    return { edits: [unwrapEdit(node)] };
  }
  const comment = nodeOfKindAt(parsed, offset, "comment");
  if (!comment) return { none: "noComment" };
  const edits = deleteCommentEdits(comment);
  const thread = parsed.threads[parsed.commentThread[parsed.all.indexOf(comment)]];
  if (thread && thread.comments.length === 1 && thread.anchorHighlight !== null) {
    edits.push(unwrapEdit(parsed.all[thread.anchorHighlight] as HighlightNode));
  }
  return { edits };
}
