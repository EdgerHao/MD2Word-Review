// Vault-wide "All marks": every mark in the vault as a row, filterable, with
// batch accept/reject by file. Reads sources through the vault and parses them.

import { ItemView, debounce, setIcon, type WorkspaceLeaf } from "obsidian";

import type { VaultIndex } from "../vault/index.ts";
import { t } from "../i18n/t.ts";
import { parse } from "../core/parser.ts";
import type { Resolution } from "../core/model.ts";

export const MARKS_VIEW_TYPE = "md2word-review-marks";

export interface MarksHost {
  index: VaultIndex;
  read(path: string): Promise<string>;
  openMark(path: string, offset: number): Promise<void>;
  resolveFile(path: string, action: Resolution): Promise<void>;
}

type KindFilter = "all" | "change" | "comment" | "highlight" | "ai";
type AuthorFilter = "all" | "mine" | "others";
interface Row {
  path: string;
  offset: number;
  kind: string;
  author: string | null;
  text: string;
  selected: boolean;
}

export class MarksOverviewView extends ItemView {
  private host: MarksHost;
  private rows: Row[] = [];
  private kindFilter: KindFilter = "all";
  private authorFilter: AuthorFilter = "all";
  private query = "";
  private rerender = debounce(() => void this.render(), 150, true);
  private unsubscribe: (() => void) | null = null;

  constructor(leaf: WorkspaceLeaf, host: MarksHost) {
    super(leaf);
    this.host = host;
    this.navigation = false;
  }

  getViewType(): string { return MARKS_VIEW_TYPE; }
  getDisplayText(): string { return t("marks.title"); }
  getIcon(): string { return "list-tree"; }

  async onOpen(): Promise<void> {
    this.contentEl.addClass("mwr-panel", "mwr-marks");
    this.unsubscribe = this.host.index.onChange(() => this.rerender());
    await this.collect();
    await this.render();
  }

  async onClose(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.contentEl.empty();
  }

  /** Parse every indexed note into one row per mark. */
  private async collect(): Promise<void> {
    const selected = new Set(this.rows.filter((r) => r.selected).map((r) => `${r.path}:${r.offset}`));
    const rows: Row[] = [];
    for (const file of this.host.index.rows()) {
      let source: string;
      try { source = await this.host.read(file.path); } catch { continue; }
      const parsed = parse(source);
      const seenThreads = new Set<number>();
      parsed.all.forEach((node, idx) => {
        if (node.kind === "comment") {
          const ti = parsed.commentThread[idx];
          if (ti >= 0 && !seenThreads.has(ti)) {
            seenThreads.add(ti);
            const thread = parsed.threads[ti];
            if (!thread || thread.comments.length === 0) return;
            const root = parsed.all[thread.comments[0]];
            rows.push({ path: file.path, offset: root.from, kind: "comment", author: root.metaAuthor, text: root.text, selected: selected.has(`${file.path}:${root.from}`) });
          }
          return;
        }
        rows.push({ path: file.path, offset: node.from, kind: node.kind, author: node.metaAuthor, text: node.text, selected: selected.has(`${file.path}:${node.from}`) });
      });
    }
    this.rows = rows;
  }

  /** Resolve every change in the files of the selected rows. */
  private async batch(action: Resolution): Promise<void> {
    const files = new Set(this.rows.filter((r) => r.selected).map((r) => r.path));
    for (const path of files) await this.host.resolveFile(path, action);
    await this.collect();
    await this.render();
  }

  private visible(): Row[] {
    return this.rows.filter((r) => {
      if (this.kindFilter !== "all") {
        const group = r.kind === "addition" || r.kind === "deletion" || r.kind === "substitution" ? "change" : r.kind === "comment" ? "comment" : r.kind === "aitext" ? "ai" : "highlight";
        if (group !== this.kindFilter) return false;
      }
      if (this.authorFilter === "mine" && r.author !== null) return false;
      if (this.authorFilter === "others" && r.author === null) return false;
      if (this.query && !(r.text + r.path).toLowerCase().includes(this.query.toLowerCase())) return false;
      return true;
    });
  }

  private async render(): Promise<void> {
    const el = this.contentEl;
    el.empty();
    const header = el.createDiv({ cls: "mwr-header" });
    header.createDiv({ cls: "mwr-header-title", text: t("marks.title") });
    header.createDiv({ cls: "mwr-header-counts", text: t("marks.count", { n: this.rows.length }) });

    const filters = el.createDiv({ cls: "mwr-marks-filters" });
    const kindSelect = filters.createEl("select", { cls: "mwr-marks-select" });
    for (const k of ["all", "change", "comment", "highlight", "ai"] as const) {
      const o = kindSelect.createEl("option", { value: k, text: t(`marks.kind.${k}`) });
      if (k === this.kindFilter) o.selected = true;
    }
    kindSelect.addEventListener("change", () => { this.kindFilter = kindSelect.value as KindFilter; void this.render(); });
    const authorSelect = filters.createEl("select", { cls: "mwr-marks-select" });
    for (const a of ["all", "mine", "others"] as const) {
      const o = authorSelect.createEl("option", { value: a, text: t(`marks.author.${a}`) });
      if (a === this.authorFilter) o.selected = true;
    }
    authorSelect.addEventListener("change", () => { this.authorFilter = authorSelect.value as AuthorFilter; void this.render(); });
    const search = filters.createEl("input", { cls: "mwr-overview-filter", attr: { type: "search", placeholder: t("marks.search"), spellcheck: "false" } });
    search.value = this.query;
    search.addEventListener("input", () => { this.query = search.value; void this.render(); });

    const actions = el.createDiv({ cls: "mwr-marks-actions" });
    for (const [action, key] of [["accept", "marks.acceptSelected"], ["reject", "marks.rejectSelected"]] as const) {
      const b = actions.createEl("button", { text: t(key) });
      b.addEventListener("click", () => void this.batch(action));
    }

    const list = el.createDiv({ cls: "mwr-card-list mwr-marks-list" });
    const rows = this.visible();
    if (rows.length === 0) {
      list.createEl("p", { cls: "mwr-empty", text: t("marks.empty") });
      return;
    }
    for (const r of rows) {
      const card = list.createDiv({ cls: "mwr-card mwr-marks-row" });
      const check = card.createEl("input", { attr: { type: "checkbox" } });
      check.checked = r.selected;
      check.addEventListener("change", () => { r.selected = check.checked; });
      const label = card.createDiv({ cls: "mwr-marks-label" });
      const group = r.kind === "addition" || r.kind === "deletion" || r.kind === "substitution" ? "change" : r.kind;
      label.createSpan({ cls: "mwr-marks-kind", text: t(`marks.kind.${group}` as Parameters<typeof t>[0]) });
      label.createSpan({ cls: "mwr-marks-text", text: r.text.slice(0, 80) || "(空)" });
      label.createSpan({ cls: "mwr-marks-path", text: r.path });
      card.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).closest("input")) return;
        void this.host.openMark(r.path, r.offset);
      });
      const icon = card.createSpan({ cls: "clickable-icon mwr-marks-open", attr: { "aria-label": t("marks.open") } });
      setIcon(icon, "arrow-right");
    }
  }
}
