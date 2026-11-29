// Keep the cursor out of the markup the editor hides.
//
// A hidden tag still occupies document positions. Left alone, the arrow keys
// would step through every character of a 70-character tag the user cannot
// see. This filter watches selection changes made from the keyboard and moves
// a cursor that landed inside hidden markup to the edge it was heading for.

import { Annotation, EditorSelection, EditorState, type Extension, type Transaction } from "@codemirror/state";
import { editorLivePreviewField } from "obsidian";

import { parseCached } from "../core/parser.ts";
import { hiddenRanges, type LayoutOptions } from "./decorations.ts";

const SKIPPED = Annotation.define<boolean>();

export interface CursorSkipOptions {
  revealChanges: () => boolean;
  revealComments: () => boolean;
}

/**
 * Move `pos` out of any hidden range it is in. `dir` is +1 when the cursor
 * travels forward, -1 when it travels backward, 0 to pick the nearer edge.
 */
export function skipHidden(hidden: Array<[number, number]>, pos: number, dir: 1 | -1 | 0): number {
  for (let guard = 0; guard < 64; guard++) {
    // Binary search for the last range that starts before `pos`.
    let lo = 0;
    let hi = hidden.length - 1;
    let hit: [number, number] | null = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (hidden[mid][0] < pos) {
        if (pos < hidden[mid][1]) {
          hit = hidden[mid];
          break;
        }
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (!hit) return pos;
    if (dir === 0) pos = pos - hit[0] <= hit[1] - pos ? hit[0] : hit[1];
    else pos = dir > 0 ? hit[1] : hit[0];
  }
  return pos;
}

export function layoutOf(state: EditorState, o: CursorSkipOptions): LayoutOptions {
  return {
    livePreview: state.field(editorLivePreviewField, false) === true,
    revealChanges: o.revealChanges(),
    revealComments: o.revealComments(),
  };
}

export function cursorSkipExtension(options: CursorSkipOptions): Extension {
  return EditorState.transactionFilter.of((tr: Transaction) => {
    if (tr.docChanged || !tr.selection || tr.annotation(SKIPPED)) return tr;
    const before = tr.startState.selection;
    const after = tr.selection;
    if (before.eq(after)) return tr;
    const layout = layoutOf(tr.startState, options);
    if (!layout.livePreview) return tr;

    const parsed = parseCached(tr.startState.doc.toString());
    const sel = before.ranges;
    const hidden = hiddenRanges(
      parsed,
      (from, to) => sel.some((r) => r.from <= to && r.to >= from),
      layout,
    );
    if (hidden.length === 0) return tr;

    const fromPointer = tr.isUserEvent("select.pointer");
    let changed = false;
    const ranges = after.ranges.map((range, i) => {
      const previous = sel[Math.min(i, sel.length - 1)] ?? range;
      // Which way is the cursor going? A pointer has no direction: take the nearer edge.
      const dir: 1 | -1 | 0 = fromPointer ? 0 : range.head < previous.head ? -1 : 1;
      const head = skipHidden(hidden, range.head, dir);
      const anchor = range.anchor === range.head ? head : skipHidden(hidden, range.anchor, dir);
      if (head === range.head && anchor === range.anchor) return range;
      changed = true;
      return EditorSelection.range(anchor, head);
    });
    if (!changed) return tr;
    return [
      tr,
      {
        selection: EditorSelection.create(ranges, after.mainIndex),
        annotations: SKIPPED.of(true),
        scrollIntoView: tr.scrollIntoView,
      },
    ];
  });
}
