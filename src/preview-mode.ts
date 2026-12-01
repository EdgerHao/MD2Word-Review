// The three preview modes, shared by reading view, Live Preview and the mode
// buttons. Pure logic so the cycling rule is unit-testable without Obsidian.

export type PreviewMode = "all" | "accept" | "reject";

export const PREVIEW_MODES: readonly PreviewMode[] = ["all", "accept", "reject"];

/** The order the mode button cycles through: all → accept → reject → all. */
export function cycleMode(mode: PreviewMode): PreviewMode {
  const i = PREVIEW_MODES.indexOf(mode);
  return PREVIEW_MODES[(i + 1) % PREVIEW_MODES.length];
}

/** Accept anything Obsidian loads from an older settings file; fall back to the default. */
export function coerceMode(value: unknown, fallback: PreviewMode = "accept"): PreviewMode {
  return value === "all" || value === "reject" || value === "accept" ? value : fallback;
}
