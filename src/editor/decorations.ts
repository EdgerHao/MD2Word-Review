// How the editor shows review marks, in Live Preview and in Source mode.
//
// Obsidian already renders an inline HTML span it is not touching as a
// widget. That does most of the work: an insertion or a deletion looks right
// before this plugin adds anything. What is left is done with decorations
// that stay out of the widget's way:
//
//   - hiding a tag is a *mark* decoration with a CSS class. A mark that lies
//     inside a replaced range is simply not drawn, so the same decoration is
//     harmless when Obsidian shows the widget and effective when the source
//     is showing. A replace decoration would overlap the widget's range and
//     throw.
//   - the comment chip and the arrow of a replacement are zero-width widget
//     decorations placed exactly on an element boundary, where a replaced
//     range never covers them.
//
// Adapted from obsidian-track-changes (MIT).

import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import { RangeSet, StateField, type Extension, type EditorState, type Range } from "@codemirror/state";
import { editorLivePreviewField } from "obsidian";

import type { ParseResult, ReviewNode } from "../core/model.ts";
import { parseCached } from "../core/parser.ts";
import { diffChars } from "../core/diff.ts";
import { authorHueIndex, resolveAuthor } from "../core/authors.ts";
import { displayDate } from "../core/writer.ts";
import { tagSegments } from "../core/authoring.ts";
import { t } from "../i18n/t.ts";
import { ArrowWidget, CommentChipWidget, EmptyMarkWidget, offsetOf } from "./widgets.ts";

export interface DecorationOptions {
  /** The user clicked something that stands for the mark at `offset`. */
  onOpenPanel: (offset: number) => void;
  /** Whether this click should open the panel (the setting, or a modifier key). */
  shouldOpenPanel: (event: MouseEvent) => boolean;
  highlightChangedChars: () => boolean;
  /** Show a change's tags while the cursor is on it. */
  revealChanges: () => boolean;
  /** Show a comment's source while the cursor is on its elements. */
  revealComments: () => boolean;
  localAuthorName: () => string;
}

export interface LayoutOptions {
  livePreview: boolean;
  revealChanges: boolean;
  revealComments: boolean;
}

function touchesSelection(state: EditorState, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) return true;
  }
  return false;
}

function isChange(node: ReviewNode): boolean {
  return node.kind === "addition" || node.kind === "deletion" || node.kind === "substitution";
}

/**
 * Whether each tag segment of a node is hidden in the editor. Indexes follow
 * `tagSegments(node)`.
 */
export function hiddenTags(node: ReviewNode, touches: (from: number, to: number) => boolean, o: LayoutOptions): boolean[] {
  const segments = tagSegments(node);
  if (!o.livePreview) return segments.map(() => false);
  if (node.kind === "comment") {
    // Each element of the comment is considered on its own.
    return segments.map((s) => !(o.revealComments && touches(s.lo, s.hi)));
  }
  if (isChange(node)) {
    // Hidden unless the setting says to reveal a change's source at the cursor.
    const revealed = o.revealChanges && touches(node.from, node.to);
    return segments.map(() => !revealed);
  }
  return segments.map(() => true);
}

/** The stretches of markup the editor hides — where a cursor must not be left. */
export function hiddenRanges(parsed: ParseResult, touches: (from: number, to: number) => boolean, o: LayoutOptions): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const node of parsed.all) {
    const hidden = hiddenTags(node, touches, o);
    tagSegments(node).forEach((s, i) => {
      if (hidden[i] && s.hi > s.lo) out.push([s.lo, s.hi]);
    });
  }
  out.sort((a, b) => a[0] - b[0]);
  return out;
}

function markAttributes(node: ReviewNode, localAuthorName: string): Record<string, string> {
  const { label, named } = resolveAuthor(node.metaAuthor, localAuthorName, t("tooltip.you"));
  const date = displayDate(node.metaDate);
  const attrs: Record<string, string> = {
    "data-mwr-offset": String(node.from),
    title: date ? `${label} · ${date}` : label,
  };
  if (named) attrs["data-mwr-hue"] = String(authorHueIndex(named));
  return attrs;
}

const mark = (from: number, to: number, cls: string, attributes: Record<string, string> = {}): Range<Decoration> | null =>
  from < to ? Decoration.mark({ class: cls, attributes }).range(from, to) : null;

function build(state: EditorState, o: DecorationOptions): DecorationSet {
  const source = state.doc.toString();
  const parsed = parseCached(source);
  const layout: LayoutOptions = {
    livePreview: state.field(editorLivePreviewField, false) === true,
    revealChanges: o.revealChanges(),
    revealComments: o.revealComments(),
  };
  const localAuthor = o.localAuthorName();
  const touches = (from: number, to: number): boolean => touchesSelection(state, from, to);
  const ranges: Range<Decoration>[] = [];
  const add = (r: Range<Decoration> | null): void => {
    if (r) ranges.push(r);
  };
  const meta = (node: ReviewNode): Record<string, string> => markAttributes(node, localAuthor);

  // Tags: hidden in Live Preview; tinted in Source mode; dimmed when revealed at the cursor.
  const tags = (node: ReviewNode, hidden: boolean[]): void => {
    tagSegments(node).forEach((s, i) => {
      if (hidden[i]) add(mark(s.lo, s.hi, "mwr-hide"));
      else add(mark(s.lo, s.hi, `mwr-tag mwr-tag-${node.kind}`));
    });
  };

  let threadIndex = 0;

  for (let i = 0; i < parsed.all.length; i++) {
    const node = parsed.all[i];
    const hidden = hiddenTags(node, touches, layout);
    const attrs = meta(node);

    switch (node.kind) {
      case "addition": {
        tags(node, hidden);
        if (node.innerFrom === node.innerTo) {
          if (hidden[0]) ranges.push(Decoration.widget({ widget: new EmptyMarkWidget("addition", node.from), side: -1 }).range(node.innerFrom));
        } else {
          add(mark(node.innerFrom, node.innerTo, "mwr-addition", attrs));
        }
        break;
      }
      case "deletion": {
        tags(node, hidden);
        add(mark(node.innerFrom, node.innerTo, "mwr-deletion", attrs));
        break;
      }
      case "highlight": {
        tags(node, hidden);
        add(mark(node.innerFrom, node.innerTo, "mwr-highlight", attrs));
        break;
      }
      case "aitext": {
        tags(node, hidden);
        add(mark(node.innerFrom, node.innerTo, "mwr-aitext", attrs));
        break;
      }
      case "substitution": {
        const raw = !hidden[0];
        // The middle segment (the deletion's close tag and the insertion's
        // open tag) is split at the junction, so that the arrow sitting on
        // the junction falls between two segments instead of inside one —
        // a hidden segment would take the arrow with it.
        const seg = tagSegments(node);
        const cls = hidden[0] ? "mwr-hide" : `mwr-tag mwr-tag-substitution`;
        add(mark(seg[0].lo, seg[0].hi, cls));
        add(mark(seg[1].lo, node.junction, cls));
        add(mark(node.junction, seg[1].hi, cls));
        add(mark(seg[2].lo, seg[2].hi, cls));
        add(mark(node.innerFrom, node.innerTo, raw ? "mwr-raw-old" : "mwr-sub-old", attrs));
        if (!raw) {
          const runs = o.highlightChangedChars() ? diffChars(node.oldText, node.newText) : null;
          if (runs) {
            let off = 0;
            for (const run of runs.oldRuns) {
              if (run.changed) add(mark(node.innerFrom + off, node.innerFrom + off + run.text.length, "mwr-sub-changed"));
              off += run.text.length;
            }
          }
        }
        // The arrow sits on the junction, between the two halves of the hidden middle segment.
        // Its side must not be negative: CodeMirror counts every range active at the position —
        // any mark spanning it — against a negatively-sided widget, while a positively-sided one
        // is only covered by a replaced range that actually extends past the position.
        if (!raw) ranges.push(Decoration.widget({ widget: new ArrowWidget(node.from, o.onOpenPanel), side: 1 }).range(node.junction));
        add(mark(node.newFrom, node.newTo, raw ? "mwr-raw-new" : "mwr-sub-new", attrs));
        if (!raw && o.highlightChangedChars()) {
          const runs = diffChars(node.oldText, node.newText).newRuns;
          let off = 0;
          for (const run of runs) {
            if (run.changed) add(mark(node.newFrom + off, node.newFrom + off + run.text.length, "mwr-sub-changed"));
            off += run.text.length;
          }
        }
        break;
      }
      case "comment": {
        tags(node, hidden);
        const ti = parsed.commentThread[i];
        if (ti < 0 || parsed.threads[ti].comments[0] !== i) break; // a reply is drawn with its root
        const thread = parsed.threads[ti];
        threadIndex++;
        // The commented text, as one highlighted range.
        add(mark(thread.anchorFrom, thread.anchorTo, "mwr-comment-anchor", attrs));
        const root = node;
        const tooltip = thread.comments
          .map((ci) => {
            const c = parsed.all[ci];
            if (c.kind !== "comment") return "";
            const who = resolveAuthor(c.metaAuthor, localAuthor, t("tooltip.you")).label;
            return `${who}: ${c.text.trim()}`;
          })
          .join("\n\n");
        if (hidden[0]) {
          ranges.push(
            Decoration.widget({
              widget: new CommentChipWidget(
                threadIndex,
                thread.comments.length,
                resolveAuthor(root.metaAuthor, localAuthor, t("tooltip.you")).named,
                thread.from,
                tooltip,
                o.onOpenPanel,
              ),
              // After the last start element, before the commented text; see the note on the arrow's side.
              side: 1,
            }).range(thread.anchorFrom),
          );
        }
        break;
      }
    }
  }

  return RangeSet.of(ranges, true);
}

export function reviewDecorations(options: DecorationOptions): Extension {
  // Mirror Obsidian's own behaviour for the formatting markers it hides:
  // while a pointer drag is in progress, selection changes do not rebuild
  // the decorations. The transaction Obsidian dispatches on mouse-up does.
  const dragState = { mousedown: false };
  const dragTracker = EditorView.domEventHandlers({
    mousedown(event) {
      if (event.button !== 0) return false;
      dragState.mousedown = true;
      const doc = (event.view ?? window).document;
      const handler = (e: MouseEvent): void => {
        if (e.button !== 0) return;
        doc.removeEventListener("mouseup", handler);
        dragState.mousedown = false;
      };
      doc.addEventListener("mouseup", handler);
      return false;
    },
  });

  const field = StateField.define<DecorationSet>({
    create(state) {
      return build(state, options);
    },
    update(deco, tr) {
      if (tr.docChanged) return build(tr.state, options);
      const wasLP = tr.startState.field(editorLivePreviewField, false) === true;
      const isLP = tr.state.field(editorLivePreviewField, false) === true;
      if (wasLP !== isLP) return build(tr.state, options);
      if (!tr.selection || !isLP) return deco;
      // Only the "reveal at cursor" options make the result depend on the selection.
      if (!options.revealChanges() && !options.revealComments()) return deco;
      if (dragState.mousedown) return deco;
      return build(tr.state, options);
    },
    provide: (f) => EditorView.decorations.from(f),
  });

  if (__MWR_DEV) {
    // Development builds only: let the console inspect what was built.
    const dev = (window as unknown as { __mwrDev?: Record<string, unknown> }).__mwrDev;
    if (dev) dev.field = field;
  }

  const clickHandler = EditorView.domEventHandlers({
    mousedown(event) {
      const offset = offsetOf(event.target);
      if (offset === null) return false;
      if (!options.shouldOpenPanel(event)) return false;
      event.preventDefault();
      event.stopPropagation();
      options.onOpenPanel(offset);
      return true;
    },
  });

  return [field, dragTracker, clickHandler];
}

