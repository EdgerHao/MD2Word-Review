// Reading mode.
//
// Obsidian renders an inline span as a real DOM element, so additions,
// deletions and highlights need no processing beyond the stylesheet. Two
// things do: Obsidian strips the `author` and `date` attributes, so they are
// read from the source and put back as data attributes; and a comment — a
// start element holding the text, the commented text, an end element — is
// rewritten into one highlighted range with a single icon in front of it.
//
// Reading mode shows the note as it reads once every change is accepted:
// deletions are hidden. The other two previews ("show everything", "as if
// rejected") are a container class away.
//
// The post-processor runs once per section. A comment may begin in one
// section and end in another, so each section handles whichever of its ends
// fall inside it.
//
// Adapted from obsidian-track-changes (MIT).

import { setIcon, setTooltip, type MarkdownPostProcessor, type MarkdownPostProcessorContext } from "obsidian";

import type { CommentNode, ParseResult, ReviewNode, Thread } from "./core/model.ts";
import { decodeEntities, parseCached } from "./core/parser.ts";
import { authorHueIndex, resolveAuthor } from "./core/authors.ts";
import { displayDate } from "./core/writer.ts";
import { marksInRange, matchMarks, sectionCharRange, threadAround } from "./reading-plan.ts";

export type ReadingMode = "accept" | "all" | "reject";

export interface ReadingOptions {
  showComments: boolean;
  mode: ReadingMode;
  localAuthorName?: string;
}

const SELECTOR = "span.insertion, span.deletion, span.mark, span.aitext, span.comment-start, span.comment-end";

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
  const { label, named } = resolveAuthor(node.metaAuthor, localAuthorName);
  el.addClass("mwr-rm");
  if (named) el.setAttr("data-mwr-hue", String(authorHueIndex(named)));
  if (node.kind === "comment") return;
  const date = displayDate(node.metaDate);
  el.setAttr("title", date ? `${label} · ${date}` : label);
}

/** Hide or mark deletions and insertions according to the chosen preview. */
function applyPreview(el: HTMLElement, mode: ReadingMode): void {
  for (const del of Array.from(el.querySelectorAll<HTMLElement>("span.deletion"))) {
    if (mode === "accept") del.addClass("mwr-rm-hidden");
    else del.addClass("mwr-rm-deletion");
  }
  if (mode === "reject") {
    for (const ins of Array.from(el.querySelectorAll<HTMLElement>("span.insertion"))) ins.addClass("mwr-rm-hidden");
  }
  el.addClass(`mwr-view-${mode}`);
}

/** Text for the tooltip of a thread: one paragraph per message. */
function threadTooltip(parsed: ParseResult, thread: Thread, localAuthorName: string): string {
  return thread.comments
    .map((ci) => {
      const c = parsed.all[ci];
      if (c.kind !== "comment") return "";
      const who = resolveAuthor(c.metaAuthor, localAuthorName);
      const date = displayDate(c.metaDate);
      return `${date ? `${who.label} · ${date}` : who.label}: ${decodeEntities(c.text).trim()}`;
    })
    .join("\n\n");
}

function makeCommentIcon(parsed: ParseResult, thread: Thread, localAuthorName: string): HTMLElement {
  const root = parsed.all[thread.comments[0]] as CommentNode;
  const { named } = resolveAuthor(root.metaAuthor, localAuthorName);
  const icon = createSpan({ cls: "mwr-rm-comment" });
  if (named) icon.setAttr("data-mwr-hue", String(authorHueIndex(named)));
  setIcon(icon, "message-square-text");
  const tooltip = threadTooltip(parsed, thread, localAuthorName);
  setTooltip(icon, tooltip, { placement: "top" });
  icon.setAttr("aria-label", tooltip);
  return icon;
}

/** Wrap a range of rendered content in the comment tint and return the wrapper. A range that cuts through an element moves its contents instead. */
function tintRange(doc: Document, range: Range, root: CommentNode, localAuthorName: string): HTMLElement {
  const wrap = createSpan({ cls: "mwr-comment-anchor" });
  const { named } = resolveAuthor(root.metaAuthor, localAuthorName);
  if (named) wrap.setAttr("data-mwr-hue", String(authorHueIndex(named)));
  try {
    range.surroundContents(wrap);
  } catch {
    const frag = range.extractContents();
    wrap.appendChild(frag);
    range.insertNode(wrap);
  }
  // A comment that runs over a paragraph boundary wraps block-level content.
  if (wrap.querySelector("p, ul, ol, table, pre, blockquote, div, h1, h2, h3, h4, h5, h6")) {
    wrap.addClass("mwr-comment-block");
  }
  return wrap;
}

/** Tint a whole section that lies inside a comment's range without holding either of its ends. */
function tintInterior(el: HTMLElement, root: CommentNode, localAuthorName: string): void {
  const wrap = createSpan({ cls: "mwr-comment-anchor mwr-comment-block" });
  const { named } = resolveAuthor(root.metaAuthor, localAuthorName);
  if (named) wrap.setAttr("data-mwr-hue", String(authorHueIndex(named)));
  while (el.firstChild) wrap.appendChild(el.firstChild);
  el.appendChild(wrap);
}

const following = (a: Node, b: Node): boolean => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

/**
 * Rewrite the comments of one section. Returns the threads it dealt with,
 * so a section that holds none of a thread's ends can still be tinted.
 */
function rewriteComments(
  el: HTMLElement,
  parsed: ParseResult,
  matched: Map<HTMLElement, ReviewNode>,
  opts: ReadingOptions,
): Set<number> {
  const doc = el.ownerDocument;
  const local = opts.localAuthorName ?? "";
  const done = new Set<number>();
  const removed = new Set<Element>();
  const threadOf = (node: ReviewNode): number => parsed.commentThread[parsed.all.indexOf(node)];
  const rootOf = (ti: number): CommentNode => parsed.all[parsed.threads[ti].comments[0]] as CommentNode;

  // --- threads whose start elements are in this section ---
  for (const [element, node] of matched) {
    if (node.kind !== "comment" || removed.has(element) || !element.classList.contains("comment-start")) continue;
    const ti = threadOf(node);
    if (done.has(ti)) continue;
    done.add(ti);
    // Every start and end element of the thread that is rendered here.
    const startsHere: HTMLElement[] = [];
    const endsHere: HTMLElement[] = [];
    for (const [elm, n] of matched) {
      if (n.kind !== "comment" || threadOf(n) !== ti) continue;
      if (elm.classList.contains("comment-start")) startsHere.push(elm);
      else if (elm.classList.contains("comment-end")) endsHere.push(elm);
    }
    if (startsHere.length === 0) continue;
    const lastStart = startsHere[startsHere.length - 1];
    // The thread's first end element after its last start; none when the range runs on into a later section.
    const firstEnd = endsHere.find((e) => following(lastStart, e)) ?? null;

    if (opts.showComments) {
      const range = doc.createRange();
      range.setStartAfter(lastStart);
      if (firstEnd) range.setEndBefore(firstEnd);
      else range.setEnd(el, el.childNodes.length);
      // The icon goes in front of the commented text, as the chip does in the editor.
      tintRange(doc, range, rootOf(ti), local).before(makeCommentIcon(parsed, parsed.threads[ti], local));
    }
    for (const s of startsHere) removed.add(s);
    for (const e of endsHere) removed.add(e);
  }

  // --- end elements of comments that began in an earlier section ---
  for (const [element, node] of matched) {
    if (node.kind !== "comment" || removed.has(element) || !element.classList.contains("comment-end")) continue;
    const ti = threadOf(node);
    if (done.has(ti)) continue;
    done.add(ti);
    if (opts.showComments) {
      const range = doc.createRange();
      range.setStart(el, 0);
      range.setEndBefore(element);
      tintRange(doc, range, rootOf(ti), local);
    }
    removed.add(element);
  }

  for (const element of removed) element.remove();
  return done;
}

export function makeReadingPostProcessor(getOpts: () => ReadingOptions): MarkdownPostProcessor {
  return (el: HTMLElement, ctx: MarkdownPostProcessorContext) => {
    const opts = getOpts();
    try {
      const elements = Array.from(el.querySelectorAll<HTMLElement>(SELECTOR));
      const info = ctx.getSectionInfo(el);
      // Without the source nothing can be matched; the preview classes still apply.
      if (!info) {
        if (elements.length > 0) applyPreview(el, opts.mode);
        return;
      }
      const parsed = parseCached(info.text);
      if (parsed.all.length === 0) return;
      const [from, to] = sectionCharRange(info.text, info.lineStart, info.lineEnd);

      if (elements.length === 0) {
        // No mark begins or ends here. A comment's range may still run through the section.
        if (opts.showComments) {
          const ti = threadAround(parsed, from, to);
          if (ti >= 0) tintInterior(el, parsed.all[parsed.threads[ti].comments[0]] as CommentNode, opts.localAuthorName ?? "");
        }
        return;
      }

      applyPreview(el, opts.mode);
      const nodes = marksInRange(parsed, from, to);
      const matched = new Map<HTMLElement, ReviewNode>(
        matchMarks(elements, elements.map((e) => reviewClassOf(e) ?? ""), nodes).map((m) => [m.element, m.node]),
      );
      for (const [element, node] of matched) decorate(element, node, opts.localAuthorName ?? "");

      const done = rewriteComments(el, parsed, matched, opts);
      // A section inside a comment's range that holds other marks but neither of its ends.
      if (opts.showComments && done.size === 0) {
        const ti = threadAround(parsed, from, to);
        if (ti >= 0) tintInterior(el, parsed.all[parsed.threads[ti].comments[0]] as CommentNode, opts.localAuthorName ?? "");
      }
    } catch (err) {
      console.error("[MD2Word-Review] reading-mode rendering failed", err);
    }
  };
}
