// The editor side of tracking mode: a transaction filter that turns the user's
// plain edits into RVM marks before they reach the document. The pure text
// rewrite lives in core/tracking.ts; here we turn the result back into a
// minimal change so undo history stays transaction-by-transaction.

import { Annotation, EditorSelection, EditorState, type Extension, type Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { editorLivePreviewField } from "obsidian";

import { trackEdit, type EditOp } from "../core/tracking.ts";
import { copyText } from "../core/clipboard.ts";
import { correctEdit } from "../core/correction.ts";
import { stamp } from "../core/writer.ts";
import type { DateStyle } from "../core/writer.ts";

const TRACKED = Annotation.define<boolean>();

export interface TrackingOptions {
  /** True when tracking is on for the file this editor is showing. */
  enabled: (state: EditorState) => boolean;
  /** Correct edits that would cut a tag (FR-15), applied when tracking is off. */
  correction: () => boolean;
  localAuthorName: () => string;
  dateStyle: () => DateStyle;
}

/** The single change an edit describes, from CodeMirror's change set, or null. */
function editOf(tr: Transaction): EditOp | null {
  if (tr.changes.empty) return null;
  let from = Infinity;
  let to = -1;
  let inserted = "";
  // Changes are sorted; concatenate their inserts in document order.
  tr.changes.iterChanges((a, b, _a2, _b2, insert) => {
    from = Math.min(from, a);
    to = Math.max(to, b);
    inserted += insert.toString();
  });
  if (to < 0) return null;
  return { from, to, insert: inserted };
}

/** The common prefix/suffix of two strings — enough to turn a rewrite into one change. */
function diffRange(before: string, after: string): { from: number; to: number; insert: string } {
  let p = 0;
  const min = Math.min(before.length, after.length);
  while (p < min && before.charCodeAt(p) === after.charCodeAt(p)) p++;
  let s = 0;
  while (
    s < min - p &&
    before.charCodeAt(before.length - 1 - s) === after.charCodeAt(after.length - 1 - s)
  ) s++;
  return { from: p, to: before.length - s, insert: after.slice(p, after.length - s) };
}

/**
 * Filter that rewrites user edits as tracked changes when tracking is on.
 * Only genuine text-input, paste and delete events are transformed; undo,
 * plugin writes (annotated) and other programmatic changes pass through.
 */
export function trackingExtension(options: TrackingOptions): Extension {
  return EditorState.transactionFilter.of((tr: Transaction) => {
    if (tr.annotation(TRACKED) || !tr.docChanged) return tr;
    const isDelete = tr.isUserEvent("delete");
    const input = tr.isUserEvent("input") || tr.isUserEvent("paste") || isDelete || tr.isUserEvent("input.composition");
    if (!input) return tr;
    const source0 = tr.startState.doc.toString();
    // With tracking off, correction mode keeps a deletion from cutting a tag.
    if (!options.enabled(tr.startState)) {
      if (!options.correction() || !isDelete) return tr;
      const op0 = editOf(tr);
      if (!op0) return tr;
      const fixed = correctEdit(source0, op0);
      if (!fixed.adjusted) return tr;
      return { changes: { from: fixed.op.from, to: fixed.op.to, insert: fixed.op.insert }, annotations: TRACKED.of(true) };
    }
    // Tracking is an editor-only feature.
    if (tr.startState.field(editorLivePreviewField, false) !== true) return tr;

    const op = editOf(tr);
    if (!op) return tr;
    const source = tr.startState.doc.toString();
    const st = stamp(options.localAuthorName(), options.dateStyle());
    const result = trackEdit(source, op, st, options.localAuthorName());
    if (result.source === source) {
      // A no-op in the markup sense (e.g. typing in a deletion) — absorb the edit.
      return [];
    }

    const change = diffRange(source, result.source);
    return {
      changes: change,
      selection: EditorSelection.cursor(result.cursor),
      annotations: TRACKED.of(true),
      scrollIntoView: true,
    };
  });
}

/** Annotation value plugin-originated writes attach so they bypass the filter. */
export const trackedBypass = TRACKED.of(true);

/** Copy selected text as it reads after accepting all changes (FR-16). */
export function cleanCopyExtension(enabled: () => boolean): Extension {
  return EditorView.domEventHandlers({
    copy(event, view) {
      if (!enabled()) return false;
      const sel = view.state.selection.main;
      if (sel.empty) return false;
      const text = view.state.doc.sliceString(sel.from, sel.to);
      if (!/<span class="(?:insertion|deletion|comment-start|comment-end|mark|aitext)"/.test(text)) return false;
      event.clipboardData?.setData("text/plain", copyText(text));
      event.preventDefault();
      return true;
    },
  });
}

/** Exposed for tests: the rewrite of one edit, with a fixed stamp. */
export function trackedSource(source: string, op: EditOp, author: string, dateStyle: DateStyle): string {
  return trackEdit(source, op, stamp(author, dateStyle), author).source;
}
