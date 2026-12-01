// Gutter markers (FR-19): a diff strip on the left for changed lines and a
// comment icon on the right. Uses CodeMirror's standard gutter API so the
// markers follow the editor's own line layout and stay in step with scroll.

import { RangeSet, type Extension, type Range } from "@codemirror/state";
import { EditorView, gutter, GutterMarker, type ViewUpdate } from "@codemirror/view";

import { lineMarks } from "../core/gutter-lines.ts";
import { parse } from "../core/parser.ts";

export interface GutterOptions {
  show: () => boolean;
  /** Resolve every change that starts on the given line. */
  onLineAction: (view: EditorView, lineFrom: number, lineTo: number, action: "accept" | "reject") => void;
  onCommentClick: (view: EditorView, offset: number) => void;
}

class DiffMarker extends GutterMarker {
  private kinds: string;
  constructor(kinds: string) { super(); this.kinds = kinds; }
  override toDOM(): Node {
    const el = createSpan({ cls: "mwr-gutter-diff " + this.kinds, text: "●" });
    return el;
  }
}

class CommentMarker extends GutterMarker {
  private count: number;
  constructor(count: number) { super(); this.count = count; }
  override toDOM(): Node {
    return createSpan({ cls: "mwr-gutter-comment", text: this.count > 1 ? `💬${this.count}` : "💬" });
  }
}

/** Markers for the current view, keyed by line start. */
function markersOf(view: EditorView): { diff: RangeSet<GutterMarker>; comments: RangeSet<GutterMarker> } {
  const source = view.state.doc.toString();
  const marks = lineMarks(source);
  const parsed = parse(source);
  const diff: Range<GutterMarker>[] = [];
  const comments: Range<GutterMarker>[] = [];
  const addAtLine = (out: Range<GutterMarker>[], line: number, marker: GutterMarker): void => {
    const info = view.state.doc.line(Math.min(line + 1, view.state.doc.lines));
    out.push(marker.range(info.from));
  };
  for (const [line, idxs] of marks.changes) {
    const kinds = new Set(idxs.map((i) => {
      const n = parsed.all[i];
      return n.kind === "addition" ? "add" : n.kind === "deletion" ? "del" : "sub";
    }));
    addAtLine(diff, line, new DiffMarker([...kinds].sort().join(" ")));
  }
  for (const [line, idxs] of marks.comments) addAtLine(comments, line, new CommentMarker(idxs.length));
  return { diff: RangeSet.of(diff, true), comments: RangeSet.of(comments, true) };
}

/** The gutter extensions, wrapped so a settings toggle can reconfigure them. */
export function gutterExtensions(options: GutterOptions): Extension {
  const diff = gutter({
    class: "mwr-gutter-diff-wrap",
    side: "before",
    markers: (view) => markersOf(view).diff,
    domEventHandlers: {
      mousedown: (view, line, event) => {
        if (!options.show()) return false;
        const target = event.target as HTMLElement;
        if (!target.closest(".mwr-gutter-diff")) return false;
        event.preventDefault();
        const action = (event as MouseEvent).button === 2 ? "reject" : "accept";
        options.onLineAction(view, line.from, line.to, action);
        return true;
      },
    },
  });
  const comments = gutter({
    class: "mwr-gutter-comment-wrap",
    side: "after",
    markers: (view) => markersOf(view).comments,
    domEventHandlers: {
      mousedown: (view, line, event) => {
        if (!options.show()) return false;
        const target = event.target as HTMLElement;
        if (!target.closest(".mwr-gutter-comment")) return false;
        event.preventDefault();
        options.onCommentClick(view, line.from);
        return true;
      },
    },
  });
  return [diff, comments];
}

/** Whether a view update should rebuild the gutters. */
export function gutterNeedsUpdate(update: ViewUpdate): boolean {
  return update.docChanged || update.viewportChanged;
}
