// Per-author colours. Each author name maps to one of eight hues; well-known
// model names are pinned so the same model keeps its colour across notes.
// Adapted from obsidian-track-changes (MIT).
//
// The hues are declared in styles.css as `[data-mwr-hue="0…7"]` rules.

const KNOWN_AUTHORS: Record<string, number> = {
  claude: 7,
  gpt: 2,
  "gpt-4": 2,
  "gpt-4o": 2,
  "gpt-5": 2,
  chatgpt: 2,
  openai: 2,
  gemini: 0,
  "gemini-pro": 0,
  bard: 0,
  copilot: 1,
  "github-copilot": 1,
  mistral: 3,
  mixtral: 3,
  llama: 5,
  codex: 2,
  glm: 4,
  deepseek: 6,
  qwen: 3,
  kimi: 5,
};

export function authorHueIndex(name: string): number {
  const lower = name.toLowerCase();
  if (lower in KNOWN_AUTHORS) return KNOWN_AUTHORS[lower];
  let h = 0;
  for (let i = 0; i < lower.length; i++) h = (h * 31 + lower.charCodeAt(i)) >>> 0;
  return h % 8;
}

export interface ResolvedAuthor {
  /** What the interface shows. */
  label: string;
  /** The name a colour is derived from, or null for the local user. */
  named: string | null;
}

/**
 * The author of a mark: its own, else the local user's name, else a stand-in
 * for "the local user". The stand-in is interface text, so the caller passes
 * it in (`t("tooltip.you")`); this module stays free of the string tables.
 */
export function resolveAuthor(metaAuthor: string | null, localAuthorName: string, youLabel = "You"): ResolvedAuthor {
  const local = localAuthorName.trim();
  const named = metaAuthor ?? (local !== "" ? local : null);
  return { label: named ?? youLabel, named };
}
