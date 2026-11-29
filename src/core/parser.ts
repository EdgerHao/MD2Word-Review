// Parser: turns markdown source into the review-mark forest of model.ts.
//
// Dialects recognised, all mapped onto the same node model:
//   rvm  <span class="insertion" author="A" date="D">text</span>            (canonical)
//   rvm  <span class="comment-start" id="N" author="A" date="D">…</span>text
//        <span class="comment-end" id="N"></span>
//   pm   [text]{.insertion author="A" date="D"}   — what `pandoc -t markdown
//        --track-changes=all` writes
//   cm   CriticMarkup — criticmarkup.ts plugs in through `ParseOptions.external`
//
// The parser is pure and total: it never throws and never loses text. Markup
// that Pandoc would not treat as a tracked change (a container left open
// across a blank line, an unmatched comment start, a class list with an extra
// class, two ranges that cross) is left as plain text here too, so that what
// the plugin shows always matches what Word will show. Such spots are
// reported in `problems`.
//
// The code-region scanner is adapted from obsidian-track-changes (MIT).

import type {
  ChangeNode,
  CommentNode,
  Dialect,
  NodeKind,
  ParseProblem,
  ParseResult,
  ReviewNode,
  Thread,
} from "./model.ts";
import { isChange, isComment } from "./model.ts";

const CLASS_TO_KIND: Record<string, NodeKind | "comment-end"> = {
  insertion: "addition",
  deletion: "deletion",
  mark: "highlight",
  aitext: "aitext",
  "comment-start": "comment",
  "comment-end": "comment-end",
};

// ---------------------------------------------------------------------------
// Entities
// ---------------------------------------------------------------------------

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'",
  nbsp: " ", ensp: " ", emsp: " ", thinsp: " ",
  ndash: "–", mdash: "—", hellip: "…",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
  copy: "©", deg: "°", plusmn: "±", times: "×", middot: "·",
  larr: "←", rarr: "→",
};

/** Decode the HTML entities Pandoc and Obsidian understand. Unknown names are left as written. */
export function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, body: string) => {
    if (body.charCodeAt(0) === 35 /* # */) {
      const hex = body.charCodeAt(1) === 120 || body.charCodeAt(1) === 88; // x / X
      const code = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return whole;
      return String.fromCodePoint(code);
    }
    const named = NAMED_ENTITIES[body];
    return named !== undefined ? named : whole;
  });
}

// ---------------------------------------------------------------------------
// Code regions
// ---------------------------------------------------------------------------

/**
 * Ranges of source covered by Markdown code (fenced blocks, indented blocks,
 * inline backtick spans) and by the YAML frontmatter. Review markup inside
 * them is literal. Sorted and non-overlapping.
 */
export function findCodeRegions(source: string): Array<[number, number]> {
  const regions: Array<[number, number]> = [];

  if (/^---\r?\n/.test(source)) {
    const close = /\r?\n(---|\.\.\.)[ \t]*(\r?\n|$)/.exec(source);
    if (close) regions.push([0, close.index + close[0].length]);
  }

  const fenceRe = /(^|\n)( {0,3})(```+|~~~+)[^\n]*\n[\s\S]*?(?:\n {0,3}\3[ \t]*(?=\r?\n|$)|$)/g;
  for (const m of source.matchAll(fenceRe)) {
    const from = (m.index ?? 0) + m[1].length;
    regions.push([from, from + m[0].length - m[1].length]);
  }
  regions.push(...findIndentedCodeRegions(source, regions));
  const inlineRe = /(`+)[^`\n]*?\1(?!`)/g;
  const inExisting = (idx: number): boolean => regions.some(([a, b]) => idx >= a && idx < b);
  for (const m of source.matchAll(inlineRe)) {
    const from = m.index ?? 0;
    if (inExisting(from)) continue;
    regions.push([from, from + m[0].length]);
  }
  regions.sort((a, b) => a[0] - b[0]);
  return regions;
}

function findIndentedCodeRegions(
  source: string,
  existing: Array<[number, number]>,
): Array<[number, number]> {
  const inExisting = (idx: number): boolean => existing.some(([a, b]) => idx >= a && idx < b);
  const regions: Array<[number, number]> = [];
  let pos = 0;
  let prevBlank = true;
  let blockStart = -1;
  while (pos <= source.length) {
    const nl = source.indexOf("\n", pos);
    const lineEnd = nl === -1 ? source.length : nl;
    const lineStart = pos;
    const line = source.slice(lineStart, lineEnd);
    if (inExisting(lineStart)) {
      if (blockStart >= 0) {
        regions.push([blockStart, lineStart]);
        blockStart = -1;
      }
      prevBlank = false;
    } else {
      const isBlank = /^[ \t]*\r?$/.test(line);
      const isIndented = !isBlank && /^( {4,}|\t)/.test(line);
      if (blockStart < 0) {
        if (isIndented && prevBlank) blockStart = lineStart;
      } else if (!isIndented && !isBlank) {
        regions.push([blockStart, lineStart]);
        blockStart = -1;
      }
      prevBlank = isBlank;
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  if (blockStart >= 0) regions.push([blockStart, source.length]);
  return regions;
}

function codeRegionEnd(pos: number, regions: Array<[number, number]>): number {
  for (const [a, b] of regions) {
    if (pos < a) return -1;
    if (pos < b) return b;
  }
  return -1;
}

/** True when either end of `[from, to)` sits inside a code region. */
export function rangeInCode(from: number, to: number, regions: Array<[number, number]>): boolean {
  if (from === to) return codeRegionEnd(from, regions) !== -1;
  return codeRegionEnd(from, regions) !== -1 || codeRegionEnd(to - 1, regions) !== -1;
}

// ---------------------------------------------------------------------------
// Blocks: a mark cannot cross a blank line
// ---------------------------------------------------------------------------

/** Offsets at which a new block starts: 0 and the first character of every non-blank line after a blank line. */
function findBlockStarts(source: string): number[] {
  const starts = [0];
  const re = /\r?\n[ \t]*\r?\n(?=.)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) starts.push(m.index + m[0].length);
  return starts;
}

function blockIndexAt(blockStarts: number[], pos: number): number {
  let lo = 0;
  let hi = blockStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (blockStarts[mid] <= pos) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

// ---------------------------------------------------------------------------
// Elements
// ---------------------------------------------------------------------------

export interface Attributes {
  classes: string[];
  id: string | null;
  /** Keys lowercased, values decoded. */
  kvs: Record<string, string>;
}

export type ElementKind = NodeKind | "comment-end";

interface Element {
  kind: ElementKind;
  dialect: Dialect;
  from: number;
  to: number;
  innerFrom: number;
  innerTo: number;
  author: string | null;
  date: string | null;
  id: string | null;
  attrs: Record<string, string>;
}

const ATTR_RE = /([^\s"'=<>`/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/y;

/** Parse an HTML attribute string. Tag and attribute names are case-insensitive. */
export function parseHtmlAttributes(text: string): Attributes {
  const out: Attributes = { classes: [], id: null, kvs: {} };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "/") {
      i++;
      continue;
    }
    ATTR_RE.lastIndex = i;
    const m = ATTR_RE.exec(text);
    if (!m) {
      i++;
      continue;
    }
    const name = m[1].toLowerCase();
    const value = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
    if (name === "class") out.classes = value.split(/\s+/).filter(Boolean);
    else if (name === "id") out.id = value;
    else if (!(name in out.kvs)) out.kvs[name] = value;
    i = ATTR_RE.lastIndex;
  }
  return out;
}

/** Parse a Pandoc attribute block: `{.class #id key=val key2="two words"}`. */
export function parsePandocAttributes(text: string): Attributes {
  const out: Attributes = { classes: [], id: null, kvs: {} };
  const re = /\.([^\s.#{}"']+)|#([^\s.#{}"']+)|([^\s{}=]+)(?:=("(?:[^"\\]|\\.)*"|[^\s{}]+))?|"[^"]*"|[^\s{}]+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[1]) out.classes.push(m[1]);
    else if (m[2]) out.id ??= m[2];
    else if (m[3]) {
      let value = m[4] ?? "";
      if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
        value = value.slice(1, -1).replace(/\\(.)/g, "$1");
      }
      const key = m[3].toLowerCase();
      if (!(key in out.kvs)) out.kvs[key] = value;
    }
  }
  return out;
}

const OPEN_TAG_RE = /<([a-zA-Z][a-zA-Z0-9-]*)((?:\s[^<>]*?)?)\s*(\/?)>/y;
const CLOSE_TAG_RE = /<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>/y;
const CLOSE_SPAN_GLOBAL = /<\/span\s*>/gi;
/** A `<span …>` or `</span>` token. */
const SPAN_TOKEN_RE = /<(\/?)span\b[^<>]*>/gi;

/** A hook through which another dialect contributes elements to the same stream. */
export interface ElementSink {
  /** A container element that is complete in itself, such as a bracketed span. */
  container(
    kind: NodeKind,
    dialect: Dialect,
    from: number,
    to: number,
    innerFrom: number,
    innerTo: number,
    attrs: Attributes,
  ): void;
  /** A leaf element (a comment's start or end) occupies `[from, to)` with its payload at `[innerFrom, innerTo)`. */
  leaf(
    kind: "comment" | "comment-end",
    dialect: Dialect,
    from: number,
    to: number,
    innerFrom: number,
    innerTo: number,
    attrs: Attributes,
  ): void;
}

/** An extra dialect plugged into `parse`. */
export interface ExternalParser {
  /** Characters at which `match` is called. */
  triggers: readonly string[];
  /** Recognise a construct at `pos` and report it through `sink`; return its end offset, or -1. */
  match(source: string, pos: number, blockAt: number, sink: ElementSink): number;
}

function startElement(
  kind: ElementKind,
  dialect: Dialect,
  from: number,
  innerFrom: number,
  attrs: Attributes,
): Omit<Element, "to" | "innerTo"> {
  return {
    kind,
    dialect,
    from,
    innerFrom,
    author: attrs.kvs.author ?? null,
    date: attrs.kvs.date ?? null,
    id: attrs.id ?? attrs.kvs.id ?? null,
    attrs: attrs.kvs,
  };
}

/**
 * Try to read a Pandoc bracketed span at `from`: `[payload]{attributes}` whose
 * attribute block holds exactly one review class.
 */
function matchBracketedSpan(
  source: string,
  from: number,
  blockStarts: number[],
): { to: number; innerTo: number; attrs: Attributes } | null {
  const block = blockIndexAt(blockStarts, from);
  let depth = 0;
  let i = from;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") {
      let run = 1;
      while (source[i + run] === "`") run++;
      const close = source.indexOf("`".repeat(run), i + run);
      if (close === -1) return null;
      i = close + run;
      continue;
    }
    if (ch === "\n" && blockIndexAt(blockStarts, i + 1) !== block) return null;
    if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) {
        if (source[i + 1] !== "{") return null;
        let j = i + 2;
        let quote: string | null = null;
        while (j < source.length) {
          const cj = source[j];
          if (quote !== null) {
            if (cj === "\\") j++;
            else if (cj === quote) quote = null;
          } else if (cj === '"' || cj === "'") quote = cj;
          else if (cj === "}") break;
          else if (cj === "\n" && blockIndexAt(blockStarts, j + 1) !== block) return null;
          j++;
        }
        if (j >= source.length) return null;
        const attrs = parsePandocAttributes(source.slice(i + 2, j));
        if (attrs.classes.length !== 1) return null;
        return { to: j + 1, innerTo: i, attrs };
      }
    }
    i++;
  }
  return null;
}

/** Collect the review elements of `source` in document order. */
function collectElements(
  source: string,
  external: ExternalParser | null,
  problems: ParseProblem[],
): Element[] {
  const n = source.length;
  const codeRegions = findCodeRegions(source);
  const blockStarts = findBlockStarts(source);
  const elements: Element[] = [];
  // An entry is a tracked container, or `null` for a plain `<span>` whose close tag must be swallowed.
  const stack: Array<{ el: Omit<Element, "to" | "innerTo"> | null; block: number }> = [];

  const sink: ElementSink = {
    container(kind, dialect, from, to, innerFrom, innerTo, attrs) {
      elements.push({ ...startElement(kind, dialect, from, innerFrom, attrs), to, innerTo });
    },
    leaf(kind, dialect, from, to, innerFrom, innerTo, attrs) {
      elements.push({ ...startElement(kind, dialect, from, innerFrom, attrs), to, innerTo });
    },
  };
  // An HTML `<span>` opens before its close tag is seen; it waits on the stack.
  const openHtmlSpan = (kind: NodeKind, from: number, payloadFrom: number, attrs: Attributes): void => {
    stack.push({ el: startElement(kind, "rvm", from, payloadFrom, attrs), block: blockIndexAt(blockStarts, from) });
  };

  /** Offset of the `</span>` that balances the opening tag a leaf element has just before `searchFrom`, or -1. The search never leaves the block. */
  const findLeafClose = (searchFrom: number): number => {
    const block = blockIndexAt(blockStarts, searchFrom);
    SPAN_TOKEN_RE.lastIndex = searchFrom;
    let depth = 0;
    for (let m = SPAN_TOKEN_RE.exec(source); m !== null; m = SPAN_TOKEN_RE.exec(source)) {
      if (blockIndexAt(blockStarts, m.index) !== block) return -1;
      if (m[1] === "/") {
        if (depth === 0) return m.index;
        depth--;
      } else if (!m[0].endsWith("/>")) {
        depth++;
      }
    }
    return -1;
  };

  /**
   * Read the leaf element whose opening tag spans `[from, openEnd)` and
   * return the offset just past it. Nested comment-end elements inside a
   * comment-end are read as leaves of their own: Pandoc writes the end
   * elements of two comments on the same range nested,
   * `<end 10><end 11></></>`, so a document that came back from Word has them.
   */
  const emitLeaf = (kind: "comment" | "comment-end", attrs: Attributes, from: number, openEnd: number): number => {
    const closeAt = findLeafClose(openEnd);
    if (closeAt === -1) {
      problems.push({
        message: kind === "comment" ? "unterminated-comment-start" : "unterminated-tag",
        from,
        to: openEnd,
      });
      return openEnd;
    }
    CLOSE_SPAN_GLOBAL.lastIndex = closeAt;
    const closeLen = (CLOSE_SPAN_GLOBAL.exec(source) as RegExpExecArray)[0].length;
    const end = closeAt + closeLen;
    sink.leaf(kind, "rvm", from, end, openEnd, closeAt, attrs);
    if (kind === "comment-end" && source.indexOf("<", openEnd) < closeAt) {
      let j = openEnd;
      while (j < closeAt) {
        if (source[j] === "<") {
          OPEN_TAG_RE.lastIndex = j;
          const inner = OPEN_TAG_RE.exec(source);
          if (inner && inner[1].toLowerCase() === "span" && inner[3] !== "/") {
            const innerAttrs = parseHtmlAttributes(inner[2]);
            const innerKind = innerAttrs.classes.length === 1 ? CLASS_TO_KIND[innerAttrs.classes[0]] : undefined;
            if (innerKind === "comment-end") {
              j = emitLeaf("comment-end", innerAttrs, j, j + inner[0].length);
              continue;
            }
          }
        }
        j++;
      }
    }
    return end;
  };

  let i = 0;
  while (i < n) {
    const ch = source[i];
    const codeEnd = codeRegionEnd(i, codeRegions);
    if (codeEnd !== -1) {
      i = codeEnd;
      continue;
    }

    if (external && external.triggers.includes(ch)) {
      const end = external.match(source, i, blockIndexAt(blockStarts, i), sink);
      if (end > i) {
        i = end;
        continue;
      }
    }

    if (ch === "<") {
      if (source.startsWith("<!--", i)) {
        const end = source.indexOf("-->", i + 4);
        i = end === -1 ? n : end + 3;
        continue;
      }
      CLOSE_TAG_RE.lastIndex = i;
      const close = CLOSE_TAG_RE.exec(source);
      if (close) {
        const end = i + close[0].length;
        if (close[1].toLowerCase() !== "span") {
          i = end;
          continue;
        }
        // `</span>` closes the innermost open span, tracked or plain.
        let completed: Omit<Element, "to" | "innerTo"> | null = null;
        while (stack.length) {
          const opened = stack.pop() as (typeof stack)[number];
          if (opened.el === null) break;
          if (opened.block === blockIndexAt(blockStarts, i)) {
            completed = opened.el;
            break;
          }
          // Opened in an earlier block and never closed there.
          problems.push({ message: "unclosed", from: opened.el.from, to: opened.el.innerFrom });
        }
        if (completed) elements.push({ ...completed, to: end, innerTo: i });
        i = end;
        continue;
      }
      OPEN_TAG_RE.lastIndex = i;
      const open = OPEN_TAG_RE.exec(source);
      if (open) {
        const end = i + open[0].length;
        if (open[1].toLowerCase() !== "span" || open[3] === "/") {
          i = end;
          continue;
        }
        const attrs = parseHtmlAttributes(open[2]);
        const kind = attrs.classes.length === 1 ? CLASS_TO_KIND[attrs.classes[0]] : undefined;
        if (kind === undefined) {
          stack.push({ el: null, block: blockIndexAt(blockStarts, i) });
          i = end;
          continue;
        }
        if (kind === "comment" || kind === "comment-end") {
          i = emitLeaf(kind, attrs, i, end);
          continue;
        }
        openHtmlSpan(kind, i, end, attrs);
        i = end;
        continue;
      }
      i++;
      continue;
    }

    if (ch === "[") {
      const span = matchBracketedSpan(source, i, blockStarts);
      if (span) {
        const kind = CLASS_TO_KIND[span.attrs.classes[0]];
        if (kind === "comment" || kind === "comment-end") {
          sink.leaf(kind, "pm", i, span.to, i + 1, span.innerTo, span.attrs);
        } else if (kind !== undefined) {
          sink.container(kind, "pm", i, span.to, i + 1, span.innerTo, span.attrs);
        }
        i = span.to;
        continue;
      }
      i++;
      continue;
    }

    i++;
  }

  for (const opened of stack) {
    if (opened.el !== null) {
      problems.push({ message: "unclosed", from: opened.el.from, to: opened.el.innerFrom });
    }
  }

  elements.sort((a, b) => a.from - b.from || b.to - a.to);
  return elements;
}

// ---------------------------------------------------------------------------
// From elements to the node forest
// ---------------------------------------------------------------------------

/** A mark while the forest is being built: links are object references until the final numbering. */
interface Building extends Omit<ReviewNode, "parent" | "children" | "kind"> {
  kind: NodeKind;
  parent: Building | null;
  children: Building[];
  // comment
  startTo?: number;
  endFrom?: number;
  endRaw?: string;
  id?: string;
  // substitution
  oldText?: string;
  newText?: string;
  newFrom?: number;
  newTo?: number;
  junction?: number;
}

const sameAuthor = (a: string | null, b: string | null): boolean => (a ?? "") === (b ?? "");

function buildLeaves(elements: Element[], source: string, problems: ParseProblem[]): Building[] {
  const leaves: Building[] = [];
  const pendingStarts = new Map<string, Element[]>();
  for (const el of elements) {
    if (el.kind === "comment") {
      // A start waits here for the first end with the same id.
      const key = el.id ?? "";
      let queue = pendingStarts.get(key);
      if (!queue) pendingStarts.set(key, (queue = []));
      queue.push(el);
      continue;
    }
    if (el.kind === "comment-end") {
      const key = el.id ?? "";
      const queue = pendingStarts.get(key);
      const start = queue && queue.shift();
      if (!start) {
        problems.push({ message: "orphan-comment-end", from: el.from, to: el.to });
        continue;
      }
      if (queue && queue.length === 0) pendingStarts.delete(key);
      leaves.push({
        kind: "comment",
        dialect: start.dialect,
        from: start.from,
        to: el.to,
        raw: source.slice(start.from, start.to),
        startTo: start.to,
        endFrom: el.from,
        endRaw: source.slice(el.from, el.to),
        innerFrom: start.innerFrom,
        innerTo: start.innerTo,
        text: source.slice(start.innerFrom, start.innerTo),
        id: start.id ?? "",
        metaAuthor: start.author,
        metaDate: start.date,
        metaAttrs: start.attrs,
        parent: null,
        children: [],
      });
      continue;
    }
    leaves.push({
      kind: el.kind,
      dialect: el.dialect,
      from: el.from,
      to: el.to,
      raw: source.slice(el.from, el.innerFrom),
      innerFrom: el.innerFrom,
      innerTo: el.innerTo,
      text: source.slice(el.innerFrom, el.innerTo),
      metaAuthor: el.author,
      metaDate: el.date,
      metaAttrs: el.attrs,
      parent: null,
      children: [],
    });
  }
  for (const queue of pendingStarts.values()) {
    for (const start of queue) {
      problems.push({ message: "unmatched-comment-start", from: start.from, to: start.to });
    }
  }
  // A comment is completed by its end element, so it lands in the list after
  // marks that begin inside its range. Put everything back in document order.
  leaves.sort((a, b) => a.from - b.from);
  return leaves;
}

/**
 * Group comments into threads and return, for every leaf, the leaf index of
 * its thread's root (-1 for other kinds).
 *
 * Two comments belong to one thread when their start elements sit right next
 * to each other, so do their end elements, and the two orders agree — which
 * is how a reply is written, and what Word produces for a replied comment:
 *   <start A>…</><start B>…</> commented text <end A></><end B></>
 * Same-start comments that nest instead (the inner one ends first) keep
 * separate threads:
 *   <start A>…</><start B>…</> text <end B></> more <end A></>
 */
function findThreadRoots(leaves: Building[]): number[] {
  const n = leaves.length;
  const rootOf = new Array<number>(n).fill(-1);
  const startRun = new Array<number>(n).fill(-1);
  const endRun = new Array<number>(n).fill(-1);
  const startRank = new Array<number>(n).fill(-1);
  const endRank = new Array<number>(n).fill(-1);

  // Runs of adjacent start elements, in document order.
  let runId = 0;
  let rank = 0;
  let prevEnd = -1;
  for (let i = 0; i < n; i++) {
    const leaf = leaves[i];
    if (leaf.kind !== "comment") continue;
    if (leaf.from === prevEnd) rank++;
    else {
      runId++;
      rank = 0;
    }
    startRun[i] = runId;
    startRank[i] = rank;
    prevEnd = leaf.startTo as number;
  }

  // Runs of adjacent end elements, in order of where they end the range.
  const byEnd = leaves
    .map((leaf, i) => ({ leaf, i }))
    .filter((x) => x.leaf.kind === "comment")
    .sort((a, b) => (a.leaf.endFrom as number) - (b.leaf.endFrom as number));
  runId = 0;
  rank = 0;
  let runEnd = -1;
  for (const { leaf, i } of byEnd) {
    // Adjacent, or — for the nested form Pandoc writes — overlapping. A run
    // reaches as far as its farthest element so far: the inner element of a
    // nested pair ends first, and what follows is still next to the run.
    if ((leaf.endFrom as number) <= runEnd) rank++;
    else {
      runId++;
      rank = 0;
    }
    runEnd = Math.max(runEnd, leaf.to);
    endRun[i] = runId;
    endRank[i] = rank;
  }

  const byKey = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    if (leaves[i].kind !== "comment") continue;
    // Same position in both runs → the comments interleave like a thread.
    // Otherwise (nested with the same start) the comment stands alone.
    const key = startRank[i] === endRank[i] ? `${startRun[i]}\u0000${endRun[i]}` : `solo\u0000${i}`;
    const root = byKey.get(key);
    if (root === undefined) byKey.set(key, i);
    rootOf[i] = root ?? i;
  }
  return rootOf;
}

/** Where a container stops enclosing other marks. */
function envelopeEnd(node: Building): number {
  return node.kind === "comment" ? (node.endFrom as number) : node.innerTo;
}

function encloses(child: Building, container: Building): boolean {
  if (container.kind === "comment") {
    return (container.startTo as number) <= child.from && child.to <= (container.endFrom as number);
  }
  return container.innerFrom <= child.from && child.to <= container.innerTo;
}

export interface ParseOptions {
  /** Plug in another dialect, e.g. CriticMarkup. */
  external?: ExternalParser | null;
}

export function parse(source: string, options: ParseOptions = {}): ParseResult {
  const problems: ParseProblem[] = [];
  const elements = collectElements(source, options.external ?? null, problems);
  const leaves = buildLeaves(elements, source, problems);
  const rootOf = findThreadRoots(leaves);

  // --- parents and children; marks whose range crosses an open container are dropped whole ---
  const leafIndex = new Map<Building, number>();
  leaves.forEach((leaf, i) => leafIndex.set(leaf, i));
  const alive: Building[] = [];
  const aliveSet = new Set<Building>();
  const open: Building[] = [];
  for (let i = 0; i < leaves.length; i++) {
    const node = leaves[i];
    while (open.length && envelopeEnd(open[open.length - 1]) <= node.from) open.pop();
    const isCommentNode = node.kind === "comment";
    const isReply = isCommentNode && rootOf[i] !== i;
    const mates = (other: Building): boolean =>
      isCommentNode && other.kind === "comment" && rootOf[leafIndex.get(other) as number] === rootOf[i];
    let parent: Building | null = null;
    for (let s = open.length - 1; s >= 0; s--) {
      if (mates(open[s])) continue;
      if (encloses(node, open[s])) {
        parent = open[s];
        break;
      }
    }
    // A reply shares its root's range: whatever happened to the root happens to it.
    const rootDropped = isReply && !aliveSet.has(leaves[rootOf[i]]);
    const crosses =
      rootDropped ||
      (parent === null && open.some((c) => !mates(c) && c.from <= node.from && envelopeEnd(c) > node.from));
    if (crosses) {
      problems.push({ message: "crossing", from: node.from, to: node.to });
      continue;
    }
    node.parent = parent;
    if (parent) parent.children.push(node);
    alive.push(node);
    aliveSet.add(node);
    // A reply never encloses anything of its own; its root stands for the range.
    if (!isReply) open.push(node);
  }

  // --- substitutions: a deletion element immediately followed by an insertion element of the same author ---
  const mergePairs = (list: Building[], owner: Building | null): void => {
    for (let k = 0; k + 1 < list.length; k++) {
      const d = list[k];
      const a = list[k + 1];
      if (d.kind !== "deletion" || a.kind !== "addition") continue;
      if (d.to !== a.from || !sameAuthor(d.metaAuthor, a.metaAuthor)) continue;
      const sub: Building = {
        kind: "substitution",
        dialect: d.dialect,
        from: d.from,
        to: a.to,
        raw: source.slice(d.from, a.from),
        metaAuthor: d.metaAuthor,
        metaDate: d.metaDate ?? a.metaDate,
        metaAttrs: d.metaAttrs,
        innerFrom: d.innerFrom,
        innerTo: d.innerTo,
        text: d.text,
        oldText: d.text,
        newText: a.text,
        newFrom: a.innerFrom,
        newTo: a.innerTo,
        junction: a.from,
        parent: owner,
        children: [...d.children, ...a.children].sort((x, y) => x.from - y.from),
      };
      for (const c of sub.children) c.parent = sub;
      const at = alive.indexOf(d);
      alive.splice(at, 2, sub);
      aliveSet.delete(d);
      aliveSet.delete(a);
      aliveSet.add(sub);
      list.splice(k, 2, sub);
      k--;
    }
  };
  mergePairs(alive.filter((n) => n.parent === null), null);
  for (const node of alive) {
    if (node.children.length > 0) {
      const list = [...node.children];
      mergePairs(list, node);
      node.children = list;
    }
  }

  // --- one numbering for every mark ---
  alive.sort((a, b) => a.from - b.from || b.to - a.to);
  const index = new Map<Building, number>();
  alive.forEach((node, idx) => index.set(node, idx));

  // --- threads, worked out on the building objects before they are frozen ---
  const threads: Thread[] = [];
  const byRoot = new Map<Building, Thread>();
  const threadOf = new Map<Building, number>();
  for (const node of alive) {
    if (node.kind !== "comment") continue;
    const root = leaves[rootOf[leafIndex.get(node) as number]];
    let thread = byRoot.get(root);
    if (!thread) {
      thread = {
        comments: [],
        from: root.from,
        to: root.to,
        // The commented text runs from the last start element to the first end element.
        anchorFrom: root.startTo as number,
        anchorTo: root.endFrom as number,
        anchorHighlight: null,
        hostChange: null,
      };
      byRoot.set(root, thread);
      threads.push(thread);
    }
    thread.comments.push(index.get(node) as number);
    thread.from = Math.min(thread.from, node.from);
    thread.to = Math.max(thread.to, node.to);
    thread.anchorFrom = Math.max(thread.anchorFrom, node.startTo as number);
    thread.anchorTo = Math.min(thread.anchorTo, node.endFrom as number);
    threadOf.set(node, threads.length - 1);
  }

  const all = alive.map((node) => {
    const out = { ...node } as unknown as ReviewNode;
    out.parent = node.parent ? (index.get(node.parent) as number) : -1;
    out.children = node.children.map((c) => index.get(c) as number);
    return out;
  });
  const commentThread = all.map((_, idx) => {
    const thread = threadOf.get(alive[idx]);
    return thread === undefined ? -1 : thread;
  });
  for (const t of threads) {
    const root = all[t.comments[0]] as CommentNode;
    // The range is the thread's, not the root's: with replies it starts after the last start element.
    for (const c of root.children) {
      const child = all[c];
      if (child.from === t.anchorFrom && child.to === t.anchorTo) {
        if (child.kind === "highlight") t.anchorHighlight = c;
      }
    }
    // A thread is hosted by a change when it sits inside one, or when it is wrapped exactly around one.
    if (root.parent >= 0 && isChange(all[root.parent])) t.hostChange = root.parent;
    if (t.hostChange === null) {
      for (const c of root.children) {
        const child = all[c];
        if (isChange(child) && child.from === t.anchorFrom && child.to === t.anchorTo) t.hostChange = c;
      }
    }
  }

  const topLevel: number[] = [];
  const changes: number[] = [];
  const comments: number[] = [];
  all.forEach((node, idx) => {
    if (node.parent === -1) topLevel.push(idx);
    if (isChange(node)) changes.push(idx);
    if (isComment(node)) comments.push(idx);
  });

  return { source, all, topLevel, changes, comments, threads, commentThread, problems };
}

// ---------------------------------------------------------------------------
// Parse cache and lookups
// ---------------------------------------------------------------------------

const CACHE_LIMIT = 8;
const cache = new Map<string, ParseResult>();

/** `parse` behind a small LRU cache — decorations, the reading post-processor and the panel parse the same text repeatedly. */
export function parseCached(source: string): ParseResult {
  const hit = cache.get(source);
  if (hit) {
    cache.delete(source);
    cache.set(source, hit);
    return hit;
  }
  const fresh = parse(source);
  cache.set(source, fresh);
  if (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return fresh;
}

export function clearParseCache(): void {
  cache.clear();
}

/** The innermost node whose `[from, to)` contains `offset`, or null. */
export function nodeAtOffset(parsed: ParseResult, offset: number): ReviewNode | null {
  for (const idx of parsed.topLevel) {
    const node = parsed.all[idx];
    if (node.from <= offset && offset < node.to) return descend(parsed, node, offset);
  }
  return null;
}

function descend(parsed: ParseResult, node: ReviewNode, offset: number): ReviewNode {
  for (const c of node.children) {
    const child = parsed.all[c];
    if (child.from <= offset && offset < child.to) return descend(parsed, child, offset);
  }
  return node;
}

/** The innermost change at `offset` (ends inclusive), or null. */
export function findChangeAt(parsed: ParseResult, offset: number): ChangeNode | null {
  let found: ChangeNode | null = null;
  for (const idx of parsed.changes) {
    const node = parsed.all[idx];
    if (isChange(node) && node.from <= offset && offset <= node.to) {
      if (!found || node.from >= found.from) found = node;
    }
  }
  return found;
}

/** The comment thread at `offset` (ends inclusive), or -1. */
export function findThreadAt(parsed: ParseResult, offset: number): number {
  for (let t = 0; t < parsed.threads.length; t++) {
    const thread = parsed.threads[t];
    if (thread.from <= offset && offset <= thread.to) return t;
  }
  return -1;
}

/** Body start offsets of every change — where "jump to next change" lands. */
export function changeJumpTargets(parsed: ParseResult): number[] {
  return parsed.changes.map((i) => parsed.all[i].innerFrom).sort((a, b) => a - b);
}

/** Start offsets of every comment thread. */
export function commentJumpTargets(parsed: ParseResult): number[] {
  return parsed.threads.map((t) => parsed.all[t.comments[0]].from).sort((a, b) => a - b);
}

/** Where a jump in `direction` from `offset` lands (wrapping around), or null when there is nothing to jump to. */
export function jumpTarget(targets: number[], offset: number, direction: "next" | "previous"): number | null {
  if (targets.length === 0) return null;
  if (direction === "next") return targets.find((t) => t > offset) ?? targets[0];
  for (let i = targets.length - 1; i >= 0; i--) {
    if (targets[i] < offset) return targets[i];
  }
  return targets[targets.length - 1];
}

/** A short excerpt around a range with the markup stripped, for cards and lists. */
export function contextSnippet(source: string, from: number, to: number, radius = 40): string {
  const start = Math.max(0, from - radius);
  const end = Math.min(source.length, to + radius);
  let window = source.slice(start, end);
  // A tag the window cuts through at either edge is dropped whole.
  const firstLt = window.indexOf("<");
  const firstGt = window.indexOf(">");
  if (start > 0 && firstGt !== -1 && (firstLt === -1 || firstGt < firstLt)) window = window.slice(firstGt + 1);
  const lastLt = window.lastIndexOf("<");
  const lastGt = window.lastIndexOf(">");
  if (end < source.length && lastLt !== -1 && lastLt > lastGt) window = window.slice(0, lastLt);
  let snippet = window.replace(/<[^<>\n]*>/g, "").replace(/\s+/g, " ").trim();
  if (start > 0 && snippet) snippet = "…" + snippet;
  if (end < source.length && snippet) snippet = snippet + "…";
  return snippet;
}

/** The payload as a reader sees it: entities decoded, markup kept. */
export function displayText(text: string): string {
  return decodeEntities(text);
}
