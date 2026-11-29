// Writer: builds canonical RVM markup. Every string the plugin puts into a
// document comes from here, so the escaping rules live in one place.
//
//   <span class="insertion" author="A" date="D">text</span>
//   <span class="deletion"  author="A" date="D">text</span>
//   <span class="mark">text</span>
//   <span class="aitext" author="A" date="D">text</span>
//   <span class="comment-start" id="N" author="A" date="D">body</span>text<span class="comment-end" id="N"></span>

export type DateStyle = "date" | "datetime";

export interface Stamp {
  author: string | null;
  date: string | null;
}

export const CLOSE_TAG = "</span>";

/** What Pandoc writes when a change has no author; Word shows it as the author name. */
export const UNKNOWN_AUTHOR = "unknown";

// ---------------------------------------------------------------------------
// Timestamps
// ---------------------------------------------------------------------------

const pad = (n: number): string => String(n).padStart(2, "0");

/**
 * `date` → `2026-11-29` (local calendar day); `datetime` →
 * `2026-11-29T10:00:00+08:00` (local time with its offset, the way Word
 * writes `w:date`). Both are valid for Pandoc and Word.
 */
export function formatDate(style: DateStyle, now: Date = new Date()): string {
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  if (style === "date") return day;
  const offset = -now.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const abs = Math.abs(offset);
  const zone = `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
  return `${day}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}${zone}`;
}

/** A display form of a stored date: `2026-11-29`, or `2026-11-29 10:00` when a time is present. */
export function displayDate(date: string | null): string | null {
  if (date === null) return null;
  const m = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?/.exec(date);
  return m ? (m[2] ? `${m[1]} ${m[2]}` : m[1]) : date;
}

/** Author name as stored: trimmed, without control characters. Quotes are escaped on output. */
export function sanitizeAuthorName(name: string): string {
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  return name.replace(/[\x00-\x1f\x7f\u2028\u2029]/g, "").trim();
}

/** Build the attribution of a new mark. An empty name leaves `author` out — except where noted in actions.ts, because a comment must carry one. */
export function stamp(authorName: string, dateStyle: DateStyle, now: Date = new Date()): Stamp {
  const author = sanitizeAuthorName(authorName ?? "");
  return { author: author === "" ? null : author, date: formatDate(dateStyle, now) };
}

// ---------------------------------------------------------------------------
// Escaping
// ---------------------------------------------------------------------------

const ENTITY_RE = /^&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/;
const HTML_COMMENT_RE = /^<!--[\s\S]*?-->/;
/**
 * Inline tags that may legitimately sit in prose and must survive being
 * marked. Anything else that merely looks like a tag — `x<y 且 z>w` in
 * unspaced Chinese prose, say — is escaped: Pandoc would otherwise drop it
 * as raw HTML and take the text inside with it.
 */
const KEPT_TAGS = new Set([
  "a", "abbr", "b", "br", "cite", "code", "del", "em", "font", "i", "img", "ins", "kbd", "mark",
  "q", "s", "samp", "small", "span", "strong", "sub", "sup", "time", "u", "var", "wbr",
]);
const ATTR_NAME = "[a-zA-Z_:][-a-zA-Z0-9_:.]*";
const ATTR_VALUE = "(?:\"[^\"<>]*\"|'[^'<>]*'|[^\\s\"'<>`]+)";
const AUTOLINK_RE = /^<[a-zA-Z][a-zA-Z0-9+.-]*:[^\s<>]*>$/;
/** A complete tag with well-formed attributes, ending at the first `>`. */
const HTML_TAG_RE = new RegExp(
  `^<(\\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\\s+${ATTR_NAME}(?:\\s*=\\s*${ATTR_VALUE})?)*)\\s*\\/?>$`,
);

/** The HTML comment or known inline tag that starts at position 0 of `s`, or null. */
function keptMarkupAt(s: string): string | null {
  if (s.startsWith("<!--")) return (HTML_COMMENT_RE.exec(s) ?? [null])[0];
  const lineEnd = s.indexOf("\n");
  const line = lineEnd === -1 ? s : s.slice(0, lineEnd);
  const gt = line.indexOf(">");
  if (gt === -1) return null;
  const piece = line.slice(0, gt + 1);
  // An autolink such as <https://example.org> is a link, not a tag.
  if (AUTOLINK_RE.test(piece)) return piece;
  const m = HTML_TAG_RE.exec(piece);
  return m !== null && KEPT_TAGS.has(m[2].toLowerCase()) ? piece : null;
}

/** Escape a value for a double-quoted attribute. */
export function escapeAttr(value: string | number): string {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Escape text that is plain data (a comment body the user typed): everything special is escaped. */
export function escapePlain(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Escape document text that is about to be wrapped in a mark. What is
 * already markup stays markup: inline code spans, known tags (`<sub>`),
 * entities and comments are left as they are; a bare `&`, `<` or `>` in
 * prose becomes an entity. This is what keeps `a < b`, `[@k1]`, `[[wikilink]]`
 * and `CO<sub>2</sub>` intact when they are marked.
 */
export function escapeMarkupText(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "`") {
      let run = 1;
      while (text[i + run] === "`") run++;
      const close = text.indexOf("`".repeat(run), i + run);
      const end = close === -1 ? text.length : close + run;
      out += text.slice(i, end);
      i = end;
      continue;
    }
    if (ch === "\\") {
      out += text.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === "&") {
      const entity = ENTITY_RE.exec(text.slice(i));
      if (entity) {
        out += entity[0];
        i += entity[0].length;
      } else {
        out += "&amp;";
        i++;
      }
      continue;
    }
    if (ch === "<") {
      const kept = keptMarkupAt(text.slice(i));
      if (kept) {
        out += kept;
        i += kept.length;
      } else {
        out += "&lt;";
        i++;
      }
      continue;
    }
    if (ch === ">") {
      out += "&gt;";
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

/** The attribute string of an opening tag, with or without a leading space. */
export function attributes(stamp: Stamp, extra: Record<string, string> = {}): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(extra)) parts.push(`${key}="${escapeAttr(value)}"`);
  if (stamp.author !== null) parts.push(`author="${escapeAttr(stamp.author)}"`);
  if (stamp.date !== null) parts.push(`date="${escapeAttr(stamp.date)}"`);
  return parts.length === 0 ? "" : " " + parts.join(" ");
}

export function openTag(kind: string, attrs = ""): string {
  return `<span class="${kind}"${attrs}>`;
}

export const wrapInsertion = (text: string, stamp: Stamp): string =>
  openTag("insertion", attributes(stamp)) + escapeMarkupText(text) + CLOSE_TAG;

export const wrapDeletion = (text: string, stamp: Stamp): string =>
  openTag("deletion", attributes(stamp)) + escapeMarkupText(text) + CLOSE_TAG;

export const wrapAitext = (text: string, stamp: Stamp): string =>
  openTag("aitext", attributes(stamp)) + escapeMarkupText(text) + CLOSE_TAG;

/** A highlight normally carries no attributes so that Pandoc exports it as a Word highlight. */
export const wrapHighlight = (text: string, stamp: Stamp | null = null): string =>
  openTag("mark", stamp ? attributes(stamp) : "") + escapeMarkupText(text) + CLOSE_TAG;

/** A comment must have an author: without one Pandoc writes an invalid comments.xml. */
export function commentStamp(stamp: Stamp): Stamp {
  return { author: stamp.author ?? UNKNOWN_AUTHOR, date: stamp.date };
}

export const commentStart = (id: string, body: string, stamp: Stamp): string =>
  openTag("comment-start", attributes(commentStamp(stamp), { id })) + escapePlain(body) + CLOSE_TAG;

export const commentEnd = (id: string): string => openTag("comment-end", ` id="${escapeAttr(id)}"`) + CLOSE_TAG;

/** A complete comment around `anchor`, which is taken verbatim from the document. */
export function buildComment(id: string, body: string, anchor: string, stamp: Stamp): string {
  return commentStart(id, body, stamp) + anchor + commentEnd(id);
}

/**
 * The id for a new comment: one more than the largest numeric id in use.
 * Existing ids come from `parsed.comments` (indexes into `parsed.all`).
 */
export function nextCommentId(ids: Iterable<string>): string {
  let max = 0;
  for (const id of ids) {
    if (/^\d+$/.test(id)) max = Math.max(max, Number(id));
  }
  return String(max + 1);
}
