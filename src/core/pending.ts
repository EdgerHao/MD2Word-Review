// Per-file pending counts for the vault index, the overview and the status bar.
// Pure functions; the panel header uses the same definitions so every surface
// agrees on what "pending" means.
//
//   suggestions  every change, nested ones included
//   comments     threads that are not attached to a change (those belong to
//                their change's card)
//   highlights   highlights that are not a thread's anchor
//   aitext       visual only, never counted

import type { ParseResult } from "./model.ts";
import { parseCached } from "./parser.ts";

export interface FileSummary {
  suggestions: number;
  comments: number;
  highlights: number;
}

export interface FileRow extends FileSummary {
  path: string;
}

export const EMPTY_SUMMARY: FileSummary = { suggestions: 0, comments: 0, highlights: 0 };

export function pendingCount(s: FileSummary): number {
  return s.suggestions + s.comments + s.highlights;
}

/** Count the review items of an already parsed document. */
export function summarizeParsed(parsed: ParseResult): FileSummary {
  if (parsed.all.length === 0) return { ...EMPTY_SUMMARY };
  const anchoring = new Set<number>();
  let freeThreads = 0;
  for (const t of parsed.threads) {
    if (t.anchorHighlight !== null) anchoring.add(t.anchorHighlight);
    if (t.hostChange === null) freeThreads++;
  }
  let highlights = 0;
  for (const idx of parsed.all.keys()) {
    if (parsed.all[idx].kind === "highlight" && !anchoring.has(idx)) highlights++;
  }
  return { suggestions: parsed.changes.length, comments: freeThreads, highlights };
}

/** A quick test every dialect passes; it spares the parser on notes without marks, which is most of them. */
export function mayContainMarks(source: string): boolean {
  return source.includes("<span") || source.includes("]{.");
}

/**
 * Count the review items in a file's source. Goes through the parse cache: the
 * index follows every edit of an open note, and the editor has just parsed that
 * very text for its decorations.
 */
export function summarizeSource(source: string): FileSummary {
  if (!mayContainMarks(source)) return { ...EMPTY_SUMMARY };
  return summarizeParsed(parseCached(source));
}

/** Files with the most to review first; ties fall back to path order so the list is stable. */
export function sortRows(rows: FileRow[]): FileRow[] {
  return [...rows].sort(
    (a, b) =>
      b.suggestions - a.suggestions ||
      b.comments - a.comments ||
      b.highlights - a.highlights ||
      a.path.localeCompare(b.path),
  );
}

/** Case-insensitive substring match on the path; every space-separated term must match. */
export function filterRows(rows: FileRow[], query: string): FileRow[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return rows;
  return rows.filter((r) => {
    const p = r.path.toLowerCase();
    return terms.every((t) => p.includes(t));
  });
}

export interface Totals extends FileSummary {
  files: number;
}

export function totals(rows: FileRow[]): Totals {
  const out: Totals = { files: rows.length, suggestions: 0, comments: 0, highlights: 0 };
  for (const r of rows) {
    out.suggestions += r.suggestions;
    out.comments += r.comments;
    out.highlights += r.highlights;
  }
  return out;
}
