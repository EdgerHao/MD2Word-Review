// Polish for the widgets Obsidian draws itself.
//
// In Live Preview an inline span the cursor is not on is replaced by an
// Obsidian widget (`.cm-html-embed` holding the rendered element). The
// stylesheet colours it by class; this view plugin adds what CSS cannot
// know from the DOM alone — Obsidian strips the `author` and `date`
// attributes — and wires up hover and click. `view.posAtDOM` gives the
// widget's document offset, which leads back to the parsed mark.

import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";
import type { Extension } from "@codemirror/state";
import { setTooltip } from "obsidian";

import type { ReviewNode } from "../core/model.ts";
import { parseCached } from "../core/parser.ts";
import { authorHueIndex, resolveAuthor } from "../core/authors.ts";
import { displayDate } from "../core/writer.ts";
import { t } from "../i18n/t.ts";

const REVIEW_CLASSES = new Set(["insertion", "deletion", "mark", "aitext", "comment-start", "comment-end"]);

export interface AugmentOptions {
  onOpenPanel: (offset: number) => void;
  shouldOpenPanel: (event: MouseEvent) => boolean;
  localAuthorName: () => string;
}

/** The document offset of a widget element, or null when the view cannot tell. */
export function offsetOfWidget(view: EditorView, el: HTMLElement): number | null {
  try {
    return view.posAtDOM(el);
  } catch {
    return null;
  }
}

/** The review class of an Obsidian widget, or null when it holds something else. */
export function widgetKind(el: Element): string | null {
  const inner = el.firstElementChild;
  if (!inner) return null;
  for (const cls of Array.from(inner.classList)) {
    if (REVIEW_CLASSES.has(cls)) return cls;
  }
  return null;
}

export function widgetAugmentation(options: AugmentOptions): Extension {
  return ViewPlugin.fromClass(
    class {
      update(update: ViewUpdate): void {
        if (update.docChanged || update.viewportChanged || update.selectionSet || update.geometryChanged) {
          this.enhance(update.view);
        }
      }

      enhance(view: EditorView): void {
        const embeds = view.contentDOM.querySelectorAll(".cm-html-embed");
        let parsed: ReturnType<typeof parseCached> | null = null;
        for (const el of Array.from(embeds)) {
          if (!el.instanceOf(HTMLElement) || el.dataset.mwrTouched) continue;
          const kind = widgetKind(el);
          if (!kind) {
            // Not ours; remember that too, so it is not examined on every update.
            el.dataset.mwrTouched = "other";
            continue;
          }
          el.dataset.mwrTouched = kind;
          const offset = offsetOfWidget(view, el);
          if (offset === null) continue;
          parsed ??= parseCached(view.state.doc.toString());
          const node = findNodeAt(parsed.all, offset, kind);
          if (!node) continue;
          const { label, named } = resolveAuthor(node.metaAuthor, options.localAuthorName(), t("tooltip.you"));
          if (named) el.setAttr("data-mwr-hue", String(authorHueIndex(named)));
          const date = displayDate(node.metaDate);
          el.setAttr("data-mwr-offset", String(node.from));
          if (kind !== "comment-end") setTooltip(el, date ? `${label} · ${date}` : label, { placement: "top" });

          el.addEventListener("mousedown", (e) => {
            if (!options.shouldOpenPanel(e)) return;
            e.preventDefault();
            e.stopPropagation();
            options.onOpenPanel(node.from);
          });
        }
      }
    },
  );
}

/** The class of the first element Obsidian draws for a node: a replacement is two elements, deletion first. */
function widgetClassOf(node: ReviewNode): string {
  switch (node.kind) {
    case "addition":
      return "insertion";
    case "deletion":
    case "substitution":
      return "deletion";
    case "highlight":
      return "mark";
    default:
      return node.kind;
  }
}

/**
 * The mark an Obsidian widget at `offset` renders. A replacement is two
 * widgets for one node, so the search accepts a node that spans the offset.
 */
function findNodeAt(nodes: ReviewNode[], offset: number, cls: string): ReviewNode | null {
  // First node that starts after the offset.
  let lo = 0;
  let hi = nodes.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (nodes[mid].from <= offset) lo = mid + 1;
    else hi = mid - 1;
  }
  for (let i = lo - 1; i >= 0 && i >= lo - 64; i--) {
    const node = nodes[i];
    if (node.from === offset && widgetClassOf(node) === cls) return node;
    if (node.kind === "substitution" && cls === "insertion" && node.junction === offset) return node;
  }
  return null;
}
