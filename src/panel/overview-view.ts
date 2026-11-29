// Vault-wide "Pending changes": one row per note that still holds changes,
// comments or highlights, most to review first. Clicking a row opens the note
// and its review panel. Reads from the plugin's VaultIndex.
//
// Adapted from obsidian-track-changes (MIT).

import { ItemView, debounce, setIcon, type WorkspaceLeaf } from "obsidian";

import { count, describeSummary, filterRows, sortRows, totals, type FileRow } from "./summary.ts";
import type { VaultIndex } from "../vault/index.ts";
import { t } from "../i18n/t.ts";

export const OVERVIEW_VIEW_TYPE = "md2word-review-overview";

export interface OverviewHost {
  index: VaultIndex;
  /** Open the note in the main area and reveal the review panel for it. */
  openFileForReview(path: string): Promise<void>;
  /** The path of the note the user is looking at, for the active marker. */
  activeFilePath(): string | null;
}

export class PendingOverviewView extends ItemView {
  private host: OverviewHost;
  private query = "";
  private unsubscribe: (() => void) | null = null;
  private rerender = debounce(() => this.render(), 150, true);

  constructor(leaf: WorkspaceLeaf, host: OverviewHost) {
    super(leaf);
    this.host = host;
    this.navigation = false;
  }

  getViewType(): string {
    return OVERVIEW_VIEW_TYPE;
  }

  getDisplayText(): string {
    return t("overview.title");
  }

  getIcon(): string {
    return "list-checks";
  }

  async onOpen(): Promise<void> {
    this.contentEl.addClass("mwr-panel", "mwr-overview");
    this.unsubscribe = this.host.index.onChange(() => this.rerender());
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.markActiveRow()));
    this.registerEvent(this.app.workspace.on("file-open", () => this.markActiveRow()));
    this.render();
    if (!this.host.index.ready && !this.host.index.scanning) {
      void this.host.index.scanAll();
    }
  }

  async onClose(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.contentEl.empty();
  }

  private render(): void {
    const el = this.contentEl;
    el.empty();

    const index = this.host.index;
    const allRows = sortRows(index.rows());
    const sum = totals(allRows);

    const header = el.createDiv({ cls: "mwr-header mwr-overview-header" });
    const titleRow = header.createDiv({ cls: "mwr-overview-title-row" });
    titleRow.createDiv({ cls: "mwr-header-title", text: t("overview.title") });
    titleRow.createSpan({ cls: "mwr-scope", text: t("overview.scope") });
    const rescan = titleRow.createEl("button", { cls: "clickable-icon mwr-icon-btn mwr-overview-rescan", attr: { "aria-label": t("overview.rescan") } });
    setIcon(rescan, index.scanning ? "loader" : "refresh-cw");
    if (index.scanning) rescan.addClass("mwr-spinning");
    rescan.addEventListener("click", () => void index.scanAll());

    const counts = index.scanning && !index.ready ? t("overview.scanning") : sum.files === 0 ? t("overview.empty") : describeSummary(sum);
    header.createDiv({ cls: "mwr-header-counts", text: counts });

    const filter = el.createEl("input", {
      cls: "mwr-overview-filter",
      attr: { type: "search", placeholder: t("overview.filter"), spellcheck: "false" },
    });
    filter.value = this.query;
    filter.addEventListener("input", () => {
      this.query = filter.value;
      list.empty();
      this.renderRows(list, allRows);
    });

    const list = el.createDiv({ cls: "mwr-card-list mwr-overview-list" });
    this.renderRows(list, allRows);
  }

  private renderRows(list: HTMLElement, allRows: FileRow[]): void {
    const index = this.host.index;
    const rows = filterRows(allRows, this.query);
    if (allRows.length === 0 && index.ready) {
      list.createEl("p", { cls: "mwr-empty", text: t("overview.allCaughtUp") });
      return;
    }
    if (rows.length === 0 && allRows.length > 0) {
      list.createEl("p", { cls: "mwr-empty", text: t("overview.noMatch") });
      return;
    }
    const active = this.host.activeFilePath();
    for (const r of rows) {
      const card = list.createDiv({ cls: "mwr-card mwr-overview-row" });
      card.setAttr("data-mwr-path", r.path);
      if (r.path === active) card.addClass("mwr-overview-row-active");
      card.addEventListener("click", () => void this.host.openFileForReview(r.path));

      const slash = r.path.lastIndexOf("/");
      const folder = slash >= 0 ? r.path.slice(0, slash) : "";
      const name = (slash >= 0 ? r.path.slice(slash + 1) : r.path).replace(/\.md$/, "");
      const nameRow = card.createDiv({ cls: "mwr-overview-name-row" });
      nameRow.createSpan({ cls: "mwr-overview-name", text: name });
      if (folder) nameRow.createSpan({ cls: "mwr-overview-folder", text: folder });

      const chips = card.createDiv({ cls: "mwr-overview-chips" });
      this.chip(chips, "pencil", r.suggestions, "Change", "mwr-chip-changes");
      this.chip(chips, "message-square", r.comments, "Comment", "mwr-chip-comments");
      if (r.highlights > 0) this.chip(chips, "highlighter", r.highlights, "Highlight", "mwr-chip-highlights");
    }
  }

  private chip(parent: HTMLElement, icon: string, n: number, kind: "Change" | "Comment" | "Highlight", cls: string): void {
    const chip = parent.createSpan({ cls: `mwr-overview-chip ${cls}` });
    if (n === 0) chip.addClass("mwr-zero");
    setIcon(chip.createSpan({ cls: "mwr-overview-chip-icon" }), icon);
    chip.createSpan({ cls: "mwr-overview-chip-count", text: String(n) });
    chip.setAttr("aria-label", count(kind, n));
  }

  private markActiveRow(): void {
    const active = this.host.activeFilePath();
    this.contentEl.querySelectorAll<HTMLElement>(".mwr-overview-row").forEach((row) => {
      row.toggleClass("mwr-overview-row-active", row.getAttr("data-mwr-path") === active);
    });
  }
}
