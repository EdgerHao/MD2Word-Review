// "Finalize for publish": resolve every remaining change and strip every
// comment thread in one step, after showing what will be done.
//
// Adapted from obsidian-track-changes (MIT).

import { App, Modal, Notice, Setting, TFile, type DropdownComponent, type ToggleComponent } from "obsidian";

import { parse } from "../core/parser.ts";
import { finalizeEdits, summarizeFinalize, type FinalizeOptions } from "../core/actions.ts";
import type { SourceEdit } from "../core/edits.ts";
import type { Resolution } from "../core/model.ts";
import { t } from "../i18n/t.ts";

export class FinalizeModal extends Modal {
  private opts: FinalizeOptions;
  private source: string;
  private summaryEl: HTMLElement | null = null;
  private onConfirm: (edits: SourceEdit[]) => Promise<void>;

  constructor(app: App, file: TFile, source: string, defaults: FinalizeOptions, onConfirm: (edits: SourceEdit[]) => Promise<void>) {
    super(app);
    this.source = source;
    this.opts = { ...defaults };
    this.onConfirm = onConfirm;
    this.titleEl.setText(t("finalize.title", { name: file.basename }));
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("mwr-finalize-modal");
    contentEl.createEl("p", { text: t("finalize.intro") });

    // A dropdown per kind of change. "Accept" always means "the change happened".
    const choice = (
      label: string,
      desc: string,
      acceptText: string,
      rejectText: string,
      value: Resolution,
      set: (v: Resolution) => void,
    ): void => {
      new Setting(contentEl)
        .setName(label)
        .setDesc(desc)
        .addDropdown((d: DropdownComponent) =>
          d
            .addOption("accept", acceptText)
            .addOption("reject", rejectText)
            .setValue(value)
            .onChange((v) => {
              set(v === "accept" ? "accept" : "reject");
              this.renderSummary();
            }),
        );
    };
    choice(t("finalize.additions"), t("finalize.howAdditions"), t("finalize.keepNew"), t("finalize.removeNew"), this.opts.additions, (v) => (this.opts.additions = v));
    choice(t("finalize.deletions"), t("finalize.howDeletions"), t("finalize.drop"), t("finalize.keepOriginal"), this.opts.deletions, (v) => (this.opts.deletions = v));
    choice(
      t("finalize.substitutions"),
      t("finalize.howSubstitutions"),
      t("finalize.useNew"),
      t("finalize.keepOriginal"),
      this.opts.substitutions,
      (v) => (this.opts.substitutions = v),
    );

    const toggle = (label: string, desc: string, value: boolean, set: (v: boolean) => void): void => {
      const setting = new Setting(contentEl).setName(label);
      if (desc) setting.setDesc(desc);
      setting.addToggle((tg: ToggleComponent) =>
        tg.setValue(value).onChange((v) => {
          set(v);
          this.renderSummary();
        }),
      );
    };
    toggle(t("finalize.stripHighlights"), t("finalize.stripHighlightsDesc"), this.opts.stripHighlights, (v) => (this.opts.stripHighlights = v));
    toggle(t("finalize.stripAitext"), "", this.opts.stripAitext, (v) => (this.opts.stripAitext = v));
    toggle(t("finalize.stripComments"), t("finalize.stripCommentsDesc"), this.opts.stripComments, (v) => (this.opts.stripComments = v));

    new Setting(contentEl).setName(t("finalize.summary")).setHeading();
    this.summaryEl = contentEl.createDiv({ cls: "mwr-finalize-summary" });
    this.renderSummary();

    const buttons = contentEl.createDiv({ cls: "mwr-finalize-buttons" });
    buttons.createEl("button", { text: t("confirm.cancel") }).addEventListener("click", () => this.close());
    buttons.createEl("button", { cls: "mod-cta", text: t("finalize.apply") }).addEventListener("click", () => {
      const edits = finalizeEdits(parse(this.source), this.opts);
      this.close();
      void this.onConfirm(edits).catch((err) => {
        console.error("[MD2Word-Review] finalize failed", err);
        new Notice(t("finalize.failed"));
      });
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private renderSummary(): void {
    const el = this.summaryEl;
    if (!el) return;
    const s = summarizeFinalize(parse(this.source), this.opts);
    const o = this.opts;
    const lines: string[] = [];
    const push = (key: Parameters<typeof t>[0], n: number): void => {
      if (n > 0) lines.push(t(key, { n }));
    };
    lines.push(o.stripComments ? t("finalize.line.comments", { n: s.comments }) : t("finalize.line.commentsKept", { n: s.comments }));
    push("finalize.line.additionsAccepted", s.additionsAccepted);
    push("finalize.line.additionsRejected", s.additionsRejected);
    push("finalize.line.deletionsAccepted", s.deletionsAccepted);
    push("finalize.line.deletionsRejected", s.deletionsRejected);
    push("finalize.line.substitutionsAccepted", s.substitutionsAccepted);
    push("finalize.line.substitutionsRejected", s.substitutionsRejected);
    push(o.stripHighlights ? "finalize.line.highlights" : "finalize.line.highlightsKept", s.highlights);
    push(o.stripAitext ? "finalize.line.aitext" : "finalize.line.aitextKept", s.aitext);
    el.empty();
    el.createEl("ul", {}, (ul) => {
      for (const line of lines) ul.createEl("li", { text: line });
    });
  }
}
