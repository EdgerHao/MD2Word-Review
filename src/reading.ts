// Reading mode.
//
// Obsidian renders an inline span as a real DOM element, so additions,
// deletions and highlights need no processing beyond the stylesheet. Two
// things do: Obsidian strips the `author` and `date` attributes, so they are
// read from the source and put back as data attributes; and a comment — a
// start element holding the text, the commented text, an end element — is
// rewritten into one tinted range with a single icon in front of it.
//
// Reading mode shows the note as it reads once every change is accepted:
// deletions are hidden. The other two previews ("show everything", "as if
// rejected") are a container class away.
//
// The post-processor runs once per section, and a section is a tree of blocks
// with inline content inside them — Obsidian wraps a paragraph as
// `<div class="el-p"><p>…</p></div>` and a list as `<div class="el-ul"><ul><li>…`.
// A comment may also begin in one section and end in another. The tint is
// therefore laid between two *nodes*: inline content is wrapped where it lies,
// and a block that falls inside the range is tinted in place. Nothing is moved
// out of its block, so a paragraph keeps its shape and a list item is never
// nested inside its neighbour.
//
// Adapted from obsidian-track-changes (MIT).

import { setIcon, setTooltip, type MarkdownPostProcessor, type MarkdownPostProcessorContext } from "obsidian";

import type { ParseResult, ReviewNode, Thread } from "./core/model.ts";
import { decodeEntities, parseCached } from "./core/parser.ts";
import { authorHueIndex, resolveAuthor } from "./core/authors.ts";
import { displayDate } from "./core/writer.ts";
import { interiorThread, marksInRange, matchMarks, sectionCharRange } from "./reading-plan.ts";
import { t } from "./i18n/t.ts";

import type { PreviewMode } from "./preview-mode.ts";

/** Kept as an alias: reading view uses the same three previews as the editor. */
export type ReadingMode = PreviewMode;

export interface ReadingOptions {
  showComments: boolean;
  mode: ReadingMode;
  localAuthorName?: string;
}

const SELECTOR = "span.insertion, span.deletion, span.mark, span.aitext, span.comment-start, span.comment-end";

/** Elements that are laid out as a block: tinted where they are, never wrapped in a span. */
const BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "center",
  "dd",
  "details",
  "dialog",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hgroup",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "summary",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "ul",
]);

/** Whether a rendered element is one of a comment's two elements. */
function isCommentElement(el: Element): boolean {
  return el.classList.contains("comment-start") || el.classList.contains("comment-end");
}

/** The review class of a rendered element, or null. */
function reviewClassOf(el: Element): string | null {
  for (const cls of Array.from(el.classList)) {
    if (cls === "insertion" || cls === "deletion" || cls === "mark" || cls === "aitext" || cls === "comment-start" || cls === "comment-end") {
      return cls;
    }
  }
  return null;
}

/** Put back what Obsidian stripped: the author's hue and a hover text. */
function decorate(el: HTMLElement, node: ReviewNode, localAuthorName: string): void {
  const { label, named } = resolveAuthor(node.metaAuthor, localAuthorName, t("tooltip.you"));
  el.classList.add("mwr-rm");
  if (named) el.setAttribute("data-mwr-hue", String(authorHueIndex(named)));
  if (node.kind === "comment") return;
  const date = displayDate(node.metaDate);
  el.setAttribute("title", date ? `${label} · ${date}` : label);
}

/**
 * Show a section as one of the three previews. *Accept* hides the deletions;
 * *reject* hides the insertions and shows the deletions as the ordinary text
 * they become; *all* keeps both and strikes the deletions through.
 */
function applyPreview(el: HTMLElement, mode: ReadingMode): void {
  // Re-rendering can run the post-processor over an element that already has a
  // mode from a previous pass; clear it so class and hidden text stay in step.
  for (const m of ["all", "accept", "reject"] as const) el.classList.remove(`mwr-view-${m}`);
  for (const del of Array.from(el.querySelectorAll<HTMLElement>("span.deletion"))) {
    del.classList.remove("mwr-rm-hidden", "mwr-rm-deletion");
    if (mode === "accept") del.classList.add("mwr-rm-hidden");
    else if (mode === "all") del.classList.add("mwr-rm-deletion");
  }
  for (const ins of Array.from(el.querySelectorAll<HTMLElement>("span.insertion"))) {
    ins.classList.remove("mwr-rm-hidden");
    if (mode === "reject") ins.classList.add("mwr-rm-hidden");
  }
  el.classList.add(`mwr-view-${mode}`);
}

/** Text for the tooltip of a thread: one paragraph per message. */
function threadTooltip(parsed: ParseResult, thread: Thread, localAuthorName: string): string {
  return thread.comments
    .map((ci) => {
      const c = parsed.all[ci];
      if (c.kind !== "comment") return "";
      const who = resolveAuthor(c.metaAuthor, localAuthorName, t("tooltip.you"));
      const date = displayDate(c.metaDate);
      return `${date ? `${who.label} · ${date}` : who.label}: ${decodeEntities(c.text).trim()}`;
    })
    .join("\n\n");
}

function makeCommentIcon(tooltip: string, named: string | null): HTMLElement {
  const icon = createSpan({ cls: "mwr-rm-comment" });
  if (named) icon.setAttribute("data-mwr-hue", String(authorHueIndex(named)));
  setIcon(icon, "message-square-text");
  // A tooltip is only worth showing when there is something to say.
  if (tooltip !== "") {
    setTooltip(icon, tooltip, { placement: "top" });
    icon.setAttribute("aria-label", tooltip);
  }
  return icon;
}

// ---------------------------------------------------------------------------
// Laying the tint between two nodes
// ---------------------------------------------------------------------------

/** Table parts that do not show a background of their own: their cells are painted over them. */
const CELL_HOLDERS = new Set(["table", "thead", "tbody", "tfoot", "tr"]);

/** Give an element the author's hue as a CSS variable. */
function setHue(target: Element, named: string | null): void {
  if (named) target.setAttribute("data-mwr-hue", String(authorHueIndex(named)));
}

/** Mark `target` as commented text, in the author's hue when the author is known. */
function tint(target: Element, named: string | null): void {
  if (CELL_HOLDERS.has(target.localName)) {
    for (const cell of Array.from(target.querySelectorAll("td, th"))) {
      cell.classList.add("mwr-comment-cell");
      setHue(cell, named);
    }
    return;
  }
  target.classList.add("mwr-comment-anchor");
  setHue(target, named);
}

/** Whitespace between elements, or a comment node: not part of what is read. */
function isBlank(node: Node): boolean {
  return (node.nodeType === 3 && (node.textContent ?? "").trim() === "") || node.nodeType === 8;
}

function isBlock(node: Node): boolean {
  if (node.nodeType !== 1) return false;
  const element = node as Element;
  if (BLOCK_TAGS.has(element.localName.toLowerCase())) return true;
  // Anything else, typically a custom element: ask the layout, when there is one to ask.
  const view = element.ownerDocument.defaultView;
  const display = view?.getComputedStyle ? view.getComputedStyle(element).display : "";
  return display !== "" && !display.startsWith("inline") && display !== "contents";
}

/** Wrap consecutive sibling nodes in one tinted span. They stay inside their parent. */
function wrapInline(nodes: Node[], named: string | null): void {
  const first = nodes[0];
  const parent = first?.parentNode;
  if (!first || !parent) return;
  const wrap = createSpan({ cls: "mwr-comment-anchor" });
  tint(wrap, named);
  parent.insertBefore(wrap, first);
  for (const node of nodes) wrap.appendChild(node);
}

/**
 * Tint the children of `parent` that follow `after` and precede `before`; a
 * null boundary means the start or the end of `parent`. Inline content is
 * wrapped run by run, a block is tinted in place.
 */
function tintChildren(parent: Node, after: Node | null, before: Node | null, named: string | null): void {
  const nodes: Node[] = Array.from(parent.childNodes);
  let start = 0;
  let end = nodes.length;
  if (after) {
    const i = nodes.indexOf(after);
    if (i < 0) return;
    start = i + 1;
  }
  if (before) {
    const i = nodes.indexOf(before);
    if (i < 0) return;
    end = i;
  }

  let i = start;
  while (i < end) {
    if (isBlank(nodes[i])) {
      i++;
    } else if (isBlock(nodes[i])) {
      tint(nodes[i] as Element, named);
      i++;
    } else {
      // A run of inline content, up to the next block.
      let j = i;
      while (j < end && !isBlock(nodes[j])) j++;
      // Whitespace just before the end of the run stays outside the tint.
      let last = j;
      while (last > i && isBlank(nodes[last - 1])) last--;
      wrapInline(nodes.slice(i, last), named);
      i = j;
    }
  }
}

/** Whether `second` comes after `first` in document order inside `root`. */
function follows(root: Node, first: Node, second: Node): boolean {
  let seenFirst = false;
  const walk = (node: Node): boolean => {
    if (node === second) return seenFirst;
    if (node === first) seenFirst = true;
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (walk(child)) return true;
    }
    return false;
  };
  return walk(root);
}

/**
 * Tint everything in `section` that lies after the node `after` and before
 * the node `before`. A null boundary means the start or the end of the
 * section, for a comment that runs on into an adjacent one.
 */
function tintBetween(section: HTMLElement, after: Node | null, before: Node | null, named: string | null): void {
  if ((after && !section.contains(after)) || (before && !section.contains(before))) return;
  // The elements did not line up with the marks: leave the text alone.
  if (after && before && !follows(section, after, before)) return;

  // The ancestors of a boundary up to the section, its parent last.
  const chainOf = (node: Node | null): Node[] => {
    const chain: Node[] = [];
    for (let p = node ? node.parentNode : null; p && p !== section; p = p.parentNode) chain.unshift(p);
    return chain;
  };
  const a = chainOf(after);
  const b = chainOf(before);
  let depth = 0;
  while (depth < a.length && depth < b.length && a[depth] === b[depth]) depth++;

  // Below the lowest common ancestor, each side runs from its boundary to the edge of every ancestor.
  for (let k = a.length - 1; k >= depth; k--) {
    tintChildren(a[k], k === a.length - 1 ? after : a[k + 1], null, named);
  }
  for (let k = b.length - 1; k >= depth; k--) {
    tintChildren(b[k], null, k === b.length - 1 ? before : b[k + 1], named);
  }
  // In the common ancestor itself, between the two branches.
  tintChildren(depth > 0 ? a[depth - 1] : section, a[depth] ?? after, b[depth] ?? before, named);
}

/** Tint a whole section that lies inside a thread's range and holds none of the thread's elements. */
function tintInterior(section: HTMLElement, parsed: ParseResult, from: number, to: number, local: string, handled: ReadonlySet<number>): void {
  const ti = interiorThread(parsed, from, to, handled);
  if (ti < 0) return;
  const root = parsed.all[parsed.threads[ti].comments[0]];
  if (root.kind !== "comment") return;
  tint(section, resolveAuthor(root.metaAuthor, local, t("tooltip.you")).named);
}

/**
 * Rewrite the comments of one section: tint the text each thread comments
 * on, put one icon in front of it, and take the comment elements out of the
 * document. Returns the threads that have an element here, so a section that
 * lies inside a thread's range without holding either of its ends can still
 * be tinted whole.
 */
function rewriteComments(
  section: HTMLElement,
  parsed: ParseResult,
  matched: Map<HTMLElement, ReviewNode>,
  opts: ReadingOptions,
): Set<number> {
  const local = opts.localAuthorName ?? "";
  // Each thread's start and end elements in this section, in document order,
  // and the threads in the order of their first element.
  const starts = new Map<number, HTMLElement[]>();
  const ends = new Map<number, HTMLElement[]>();
  const order: number[] = [];
  for (const [element, node] of matched) {
    if (node.kind !== "comment") continue;
    const ti = parsed.commentThread[parsed.all.indexOf(node)] ?? -1;
    if (ti < 0) continue;
    const bucket = element.classList.contains("comment-start") ? starts : ends;
    let list = bucket.get(ti);
    if (!list) {
      if (!starts.has(ti) && !ends.has(ti)) order.push(ti);
      list = [];
      bucket.set(ti, list);
    }
    list.push(element);
  }

  const done = new Set<number>();
  for (const ti of order) {
    done.add(ti);
    const firsts = starts.get(ti) ?? [];
    const lasts = ends.get(ti) ?? [];
    const root = parsed.all[parsed.threads[ti].comments[0]];
    if (root.kind !== "comment") continue;
    if (opts.showComments) {
      try {
        const { named } = resolveAuthor(root.metaAuthor, local, t("tooltip.you"));
        // The range runs from the thread's last start element to its first end
        // element. A missing one lies in an earlier or a later section.
        const after = firsts.length > 0 ? firsts[firsts.length - 1] : null;
        tintBetween(section, after, lasts[0] ?? null, named);
        // The icon goes where the text begins, which is also where the chip sits in the editor.
        if (after?.parentNode) {
          after.parentNode.insertBefore(makeCommentIcon(threadTooltip(parsed, parsed.threads[ti], local), named), after.nextSibling);
        }
      } catch (err) {
        // The text is shown untinted; the comment itself is still available from the panel.
        console.warn("[MD2Word-Review] a comment could not be drawn in reading view", err);
      }
    }
    for (const element of firsts) element.remove();
    for (const element of lasts) element.remove();
  }
  // A comment's text is never part of what is read, so a comment element that did not line
  // up with its mark goes too — but only when the source vouches for it: its id is that of a
  // comment, or its text is the text of one. When markup was broken by hand the browser may
  // have nested ordinary text inside such an element, and that text stays.
  const comments = parsed.comments.map((i) => parsed.all[i]);
  for (const element of Array.from(section.querySelectorAll<HTMLElement>("span.comment-start, span.comment-end"))) {
    const id = element.getAttribute("id");
    const vouched =
      (id !== null && comments.some((n) => n.kind === "comment" && n.id === id)) ||
      (element.classList.contains("comment-start") &&
        comments.some((n) => n.kind === "comment" && n.text.trim() !== "" && decodeEntities(n.text).trim() === (element.textContent ?? "").trim()));
    if (vouched) element.remove();
  }
  return done;
}

/**
 * Show a section whose source is not known — a cell of a table in Live
 * Preview, which Obsidian draws on its own, one cell at a time. The marks are
 * read from their classes alone: the text reads as the chosen preview, and a
 * comment becomes an icon carrying the comment's own text, on a tint of the
 * default hue. There is no author to show; Obsidian strips it from the elements.
 */
function renderWithoutSource(section: HTMLElement, elements: HTMLElement[], opts: ReadingOptions): void {
  applyPreview(section, opts.mode);
  const comments = elements.filter(isCommentElement);
  for (const element of elements) {
    if (!isCommentElement(element)) element.classList.add("mwr-rm");
  }
  if (!opts.showComments) {
    for (const element of comments) element.classList.add("mwr-rm-hidden");
    return;
  }
  // Comments open and close in order: the one that opened last closes first.
  const open: HTMLElement[] = [];
  for (const element of comments) {
    if (element.classList.contains("comment-start")) open.push(element);
    else tintBetween(section, open.pop() ?? null, element, null);
  }
  for (const start of open) tintBetween(section, start, null, null);
  // The icon stands where the commented text begins, as it does everywhere else.
  for (const element of comments) {
    if (element.classList.contains("comment-start")) {
      element.parentNode?.insertBefore(makeCommentIcon((element.textContent ?? "").trim(), null), element.nextSibling);
    }
  }
  for (const element of comments) element.remove();
}

export function makeReadingPostProcessor(getOpts: (sourcePath?: string) => ReadingOptions): MarkdownPostProcessor {
  return (el: HTMLElement, ctx: MarkdownPostProcessorContext) => {
    const opts = getOpts(ctx.sourcePath);
    const local = opts.localAuthorName ?? "";
    try {
      const elements = Array.from(el.querySelectorAll<HTMLElement>(SELECTOR));
      const info = ctx.getSectionInfo(el);
      // Without the source the marks are shown from their classes alone.
      if (!info) {
        if (elements.length > 0) renderWithoutSource(el, elements, opts);
        return;
      }
      const parsed = parseCached(info.text);
      if (parsed.all.length === 0) return;
      const [from, to] = sectionCharRange(info.text, info.lineStart, info.lineEnd);

      if (elements.length === 0) {
        // No mark begins or ends here. The section may still lie inside a comment's range.
        if (opts.showComments) tintInterior(el, parsed, from, to, local, new Set());
        return;
      }

      applyPreview(el, opts.mode);
      const nodes = marksInRange(parsed, from, to);
      const matched = new Map<HTMLElement, ReviewNode>(
        matchMarks(elements, elements.map((e) => reviewClassOf(e) ?? ""), nodes).map((m) => [m.element, m.node]),
      );
      for (const [element, node] of matched) decorate(element, node, local);

      const done = rewriteComments(el, parsed, matched, opts);
      // A section inside a comment's range that holds other marks, or another, smaller thread.
      if (opts.showComments) tintInterior(el, parsed, from, to, local, done);
    } catch (err) {
      console.error("[MD2Word-Review] reading-mode rendering failed", err);
    }
  };
}
