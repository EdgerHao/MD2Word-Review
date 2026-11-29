// Presentation helpers for counts: the review panel, the overview and the
// status bar all phrase their numbers the same way.

export { count } from "../i18n/t.ts";
export { filterRows, sortRows, totals } from "../core/pending.ts";
export type { FileRow, FileSummary, Totals } from "../core/pending.ts";

import { count } from "../i18n/t.ts";

/** "3 changes · 1 comment · 2 highlights" — highlights only when there are any. */
export function describeSummary(s: { suggestions: number; comments: number; highlights: number }): string {
  const parts = [count("Change", s.suggestions), count("Comment", s.comments)];
  if (s.highlights > 0) parts.push(count("Highlight", s.highlights));
  return parts.join(" · ");
}

/** "2 files · 3 changes · 1 comment" for the whole vault. */
export function describeTotals(s: { files: number; suggestions: number; comments: number; highlights: number }): string {
  return `${count("File", s.files)} · ${describeSummary(s)}`;
}
