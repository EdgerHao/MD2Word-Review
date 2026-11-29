// Interface language: Simplified Chinese and English. This module does not
// import Obsidian so that it can run in the tests; the plugin passes in the
// language Obsidian reports.
import en, { type StringKey, type Strings } from "./en.ts";

export type { StringKey, Strings } from "./en.ts";
import zhCN from "./zh-CN.ts";

export type Language = "zh-CN" | "en";

const tables: Record<Language, Strings> = { "zh-CN": zhCN, en };

let current: Language = "en";

/** Map a BCP 47 tag such as Obsidian's `getLanguage()` returns to a supported language. */
export function languageFromTag(tag: string): Language {
  return tag.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
}

export function setLanguage(language: Language): void {
  current = language;
}

export function getLanguage(): Language {
  return current;
}

/** Look up a string and fill `{placeholders}`. */
export function t(key: StringKey, vars?: Record<string, string | number>): string {
  let text: string = tables[current][key];
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}

/** Plural helper: pick the "one" or the "many" form of a count phrase (`count.oneFile` / `count.manyFiles`). */
export function count(kind: "Change" | "Comment" | "Highlight" | "File", n: number): string {
  return t(n === 1 ? `count.one${kind}` : `count.many${kind}s`, { n });
}

/** Every key of the English table, for the tests. */
export function allKeys(): StringKey[] {
  return Object.keys(en) as StringKey[];
}

/** The phrase for a count in a given language, used by the tests to prove no key is missing. */
export function lookup(language: Language, key: StringKey, vars?: Record<string, string | number>): string {
  const text: string = tables[language][key];
  if (text === undefined) throw new Error(`Missing string "${key}" for ${language}`);
  return vars ? text.split(/\{(\w+)\}/g).map((part, i) => (i % 2 ? String(vars[part] ?? part) : part)).join("") : text;
}

/** Exposed for the settings page, which needs the untranslated key to store. */
export const LANGUAGE_KEYS: readonly Language[] = ["zh-CN", "en"];
