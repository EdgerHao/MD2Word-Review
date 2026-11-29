// The box "Insert comment" opens: type the comment, add it with Ctrl/⌘+Enter.

import { App, Modal } from "obsidian";

import { t } from "../i18n/t.ts";

export class CommentModal extends Modal {
  private input!: HTMLTextAreaElement;
  private onSubmit: (text: string) => void;

  constructor(app: App, onSubmit: (text: string) => void) {
    super(app);
    this.onSubmit = onSubmit;
  }

  onOpen(): void {
    this.titleEl.setText(t("commentModal.title"));
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("mwr-comment-modal");
    this.input = contentEl.createEl("textarea", {
      cls: "mwr-reply-input",
      attr: { rows: "4", placeholder: t("commentModal.placeholder") },
    });
    this.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        this.submit();
      }
    });
    contentEl.createDiv({ cls: "mwr-hint", text: t("commentModal.hint") });
    const buttons = contentEl.createDiv({ cls: "mwr-confirm-buttons" });
    buttons.createEl("button", { text: t("confirm.cancel") }).addEventListener("click", () => this.close());
    buttons.createEl("button", { cls: "mod-cta", text: t("card.submitComment") }).addEventListener("click", () => this.submit());
    window.setTimeout(() => this.input.focus(), 30);
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private submit(): void {
    const text = this.input.value.trim();
    if (!text) return;
    this.close();
    this.onSubmit(text);
  }
}
