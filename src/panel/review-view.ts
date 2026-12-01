// The review panel: one card per change, per comment thread and per free
// highlight of the active note, in document order. A thread attached to a
// change is drawn inside that change's card.
//
// The panel never imports the Plugin: main.ts passes a `PanelHost` adapter.
//
// Adapted from obsidian-track-changes (MIT).

import { ItemView, Modal, TFile, debounce, setIcon, type App, type WorkspaceLeaf } from "obsidian";

import type { ChangeNode, CommentNode, HighlightNode, ParseResult, Resolution, ReviewNode, Thread } from "../core/model.ts";
import { decodeEntities, parse } from "../core/parser.ts";
import {
  appendReplyEdits,
  attachedThread,
  commentOnChangeEdits,
  deleteCommentEdits,
  deleteThreadEdits,
  editCommentEdit,
  resolveChangeEdits,
  unwrapEdit,
} from "../core/actions.ts";
import { lineNumberOf } from "../core/authoring.ts";
import { diffChars, type DiffRun } from "../core/diff.ts";
import { authorHueIndex, resolveAuthor } from "../core/authors.ts";
import { displayDate, type Stamp } from "../core/writer.ts";
import type { SourceEdit } from "../core/edits.ts";
import { count, t } from "../i18n/t.ts";
import { summarizeParsed } from "../core/pending.ts";

export const REVIEW_VIEW_TYPE = "md2word-review-panel";

export interface PanelHost {
  app: App;
  /** The file the panel should show in its window, or null. */
  getActiveFile(): TFile | null;
  /** The file's current text from the live editor if open, else null. Preferred over `vault.cachedRead`, which can lag behind the editor. */
  getCurrentSource(file: TFile): string | null;
  applyEdits(file: TFile, edits: SourceEdit[]): Promise<void>;
  /** Scroll the editor to a source offset; `flash` highlights the inline chip. */
  revealOffset(file: TFile, offset: number, length: number, flash: boolean): void;
  isFileOpen(file: TFile): boolean;
  confirmBeforeDelete(): boolean;
  highlightChangedChars(): boolean;
  localAuthorName(): string;
  /** Author and date for a mark the panel writes. */
  newStamp(): Stamp;
  resolveAll(file: TFile, action: Resolution): Promise<void>;
}

/** A click that selects text inside a card should not jump away. */
function hasSelectionIn(card: HTMLElement): boolean {
  const sel = card.win.getSelection();
  return !!sel && !sel.isCollapsed && card.contains(sel.anchorNode);
}

export class ReviewPanelView extends ItemView {
  private host: PanelHost;
  private currentFile: TFile | null = null;
  private currentSource = "";
  private rerender = debounce(() => void this.refresh(), 200, true);
  // Drafts and UI state are keyed by the source offset of what they belong to.
  private replyDrafts = new Map<number, string>(); // thread.from
  private commentDrafts = new Map<number, string>(); // change.from
  private editDrafts = new Map<number, string>(); // comment.from
  private editing = new Set<number>(); // comment.from
  private collapsedCards = new Set<number>();
  private refreshSeq = 0;

  constructor(leaf: WorkspaceLeaf, host: PanelHost) {
    super(leaf);
    this.host = host;
  }

  getViewType(): string {
    return REVIEW_VIEW_TYPE;
  }

  getDisplayText(): string {
    return t("panel.title");
  }

  getIcon(): string {
    return "message-square";
  }

  async onOpen(): Promise<void> {
    this.contentEl.addClass("mwr-panel");
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        if (leaf?.view.containerEl.ownerDocument === this.containerEl.ownerDocument) this.onActiveFileChanged();
      }),
    );
    // Opening a note into the already-active leaf fires file-open but not active-leaf-change.
    this.registerEvent(this.app.workspace.on("file-open", () => this.onActiveFileChanged()));
    this.registerEvent(
      this.app.vault.on("modify", (file) => {
        if (file instanceof TFile && file === this.currentFile) this.rerender();
      }),
    );
    this.onActiveFileChanged();
  }

  async onClose(): Promise<void> {
    this.contentEl.empty();
  }

  /** Scroll to the card of the mark at `offset` and flash it. */
  focusOffset(file: TFile, offset: number): void {
    if (file !== this.currentFile) return;
    const card = this.contentEl.querySelector<HTMLElement>(`[data-mwr-card-offset="${offset}"]`);
    if (!card) return;
    card.scrollIntoView({ behavior: "smooth", block: "center" });
    card.addClass("mwr-card-flash");
    this.registerInterval(window.setTimeout(() => card.removeClass("mwr-card-flash"), 1200));
  }

  getCurrentFile(): TFile | null {
    return this.currentFile;
  }

  onActiveFileChanged(file: TFile | null = this.host.getActiveFile()): void {
    // Keep showing the last note when focus merely moves to a pane that is not a file.
    if (file === null && this.currentFile && this.host.isFileOpen(this.currentFile)) return;
    if (file !== this.currentFile) {
      this.currentFile = file;
      this.replyDrafts.clear();
      this.commentDrafts.clear();
      this.editDrafts.clear();
      this.editing.clear();
      this.collapsedCards.clear();
    }
    void this.refresh();
  }

  /** Repaint from a source the host knows is current — right after it dispatched an edit. */
  refreshFromSource(file: TFile, source: string): void {
    if (file !== this.currentFile) return;
    void this.refresh(source);
  }

  /** Rebuild even when the source is unchanged — after a display setting toggled. */
  rebuild(): void {
    void this.refresh(undefined, true);
  }

  private async refresh(preloaded?: string, force = false): Promise<void> {
    const seq = ++this.refreshSeq;
    const file = this.currentFile;
    if (!file) {
      this.contentEl.empty();
      this.contentEl.createEl("p", { cls: "mwr-empty", text: t("panel.empty") });
      return;
    }

    let source: string;
    if (preloaded !== undefined) {
      source = preloaded;
    } else {
      const live = this.host.getCurrentSource(file);
      if (live !== null) {
        source = live;
      } else {
        try {
          source = await this.app.vault.cachedRead(file);
        } catch {
          if (seq !== this.refreshSeq) return;
          this.contentEl.empty();
          this.contentEl.createEl("p", { cls: "mwr-empty", text: t("panel.unreadable") });
          return;
        }
        if (seq !== this.refreshSeq) return;
      }
    }
    // Skip the rebuild when nothing changed — the vault `modify` event after we already refreshed.
    if (!force && source === this.currentSource && this.contentEl.querySelector(".mwr-card-list, .mwr-empty")) return;

    this.currentSource = source;
    const parsed = parse(source);
    this.pruneState(parsed);
    this.contentEl.empty();
    this.renderHeader(file, parsed);

    const summary = summarizeParsed(parsed);
    if (summary.suggestions + summary.comments + summary.highlights === 0) {
      this.contentEl.createEl("p", { cls: "mwr-empty", text: t("panel.nothing") });
      return;
    }

    const list = this.contentEl.createDiv({ cls: "mwr-card-list" });
    const seenThreads = new Set<number>();
    for (let i = 0; i < parsed.all.length; i++) {
      const node = parsed.all[i];
      if (node.kind === "comment") {
        const ti = parsed.commentThread[i];
        if (ti < 0 || seenThreads.has(ti) || parsed.threads[ti].comments[0] !== i) continue;
        seenThreads.add(ti);
        if (parsed.threads[ti].hostChange !== null) continue; // drawn inside its change's card
        this.renderThreadCard(list, parsed, parsed.threads[ti]);
      } else if (node.kind === "addition" || node.kind === "deletion" || node.kind === "substitution") {
        const ti = attachedThread(parsed, i);
        if (ti >= 0) seenThreads.add(ti);
        this.renderChangeCard(list, file, parsed, node, ti >= 0 ? parsed.threads[ti] : null, ti);
      } else if (node.kind === "highlight") {
        if (parsed.threads.some((th) => th.anchorHighlight === i)) continue;
        this.renderHighlightCard(list, file, parsed, node);
      }
    }
  }

  /** State is keyed by offsets; drop what no longer has a target. */
  private pruneState(parsed: ParseResult): void {
    const froms = new Set(parsed.all.map((n) => n.from));
    for (const map of [this.replyDrafts, this.commentDrafts, this.editDrafts]) {
      for (const k of Array.from(map.keys())) if (!froms.has(k)) map.delete(k);
    }
    for (const k of Array.from(this.editing)) if (!froms.has(k)) this.editing.delete(k);
  }

  // ---------------------------------------------------------------- shared pieces

  private renderHeader(file: TFile, parsed: ParseResult): void {
    const header = this.contentEl.createDiv({ cls: "mwr-header" });
    header.createDiv({ cls: "mwr-header-title", text: file.basename });
    const summary = summarizeParsed(parsed);
    header.createDiv({
      cls: "mwr-header-counts",
      text: [count("Change", summary.suggestions), count("Comment", summary.comments), count("Highlight", summary.highlights)].join(" · "),
    });
    if (summary.suggestions > 0) {
      const actions = header.createDiv({ cls: "mwr-header-actions" });
      for (const action of ["accept" as const, "reject" as const]) {
        actions.createEl("button", { text: t(`resolve.${action}All.title`) }).addEventListener("click", () => void this.host.resolveAll(file, action));
      }
    }
  }

  private baseCard(list: HTMLElement, cls: string, offset: number): HTMLElement {
    const card = list.createDiv({ cls: `mwr-card ${cls}` });
    card.setAttr("data-mwr-card-offset", String(offset));
    if (this.collapsedCards.has(offset)) card.addClass("mwr-card-collapsed");
    return card;
  }

  /** The caret that folds a card down to its preview line. */
  private addCollapseToggle(card: HTMLElement, offset: number): void {
    const toggle = card.createEl("button", { cls: "clickable-icon mwr-card-toggle mwr-icon-btn", attr: { "aria-label": t("action.toggleCard") } });
    setIcon(toggle, this.collapsedCards.has(offset) ? "chevron-right" : "chevron-down");
    toggle.addEventListener("click", (e) => {
      e.stopPropagation();
      this.setCollapsed(card, offset, !this.collapsedCards.has(offset));
    });
  }

  private setCollapsed(card: HTMLElement, offset: number, collapsed: boolean): void {
    if (collapsed) this.collapsedCards.add(offset);
    else this.collapsedCards.delete(offset);
    card.toggleClass("mwr-card-collapsed", collapsed);
    const toggle = card.querySelector<HTMLElement>(".mwr-card-toggle");
    if (toggle) setIcon(toggle, collapsed ? "chevron-right" : "chevron-down");
  }

  private addPreview(card: HTMLElement, text: string): void {
    const preview = card.createDiv({ cls: "mwr-card-preview" });
    preview.setText(text.split(/\r?\n/, 1)[0].trim() || t("card.emptyBody"));
  }

  private iconButton(parent: HTMLElement, icon: string, label: string, onClick: () => void, cls = ""): HTMLButtonElement {
    const btn = parent.createEl("button", { cls: `clickable-icon mwr-icon-btn ${cls}`.trim(), attr: { "aria-label": label } });
    setIcon(btn, icon);
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      onClick();
    });
    return btn;
  }

  private addMeta(parent: HTMLElement, node: ReviewNode): void {
    const { label, named } = resolveAuthor(node.metaAuthor, this.host.localAuthorName(), t("tooltip.you"));
    const date = displayDate(node.metaDate);
    if (named === null && date === null) return;
    const row = parent.createDiv({ cls: "mwr-card-meta" });
    row.createSpan({ cls: "mwr-meta-author", text: label });
    if (date) row.createSpan({ cls: "mwr-meta-date", text: date });
  }

  private addLineRef(parent: HTMLElement, source: string, offset: number, threadNumber?: number): void {
    const line = lineNumberOf(source, offset);
    parent.createDiv({ cls: "mwr-line-ref", text: threadNumber ? t("card.numberedLine", { n: threadNumber, line }) : t("card.line", { n: line }) });
  }

  private confirm(title: string, message: string, confirmText: string): Promise<boolean> {
    if (!this.host.confirmBeforeDelete()) return Promise.resolve(true);
    return new Promise((resolve) => {
      new ConfirmActionModal(this.app, title, message, confirmText, resolve).open();
    });
  }

  private async apply(edits: SourceEdit[]): Promise<void> {
    if (this.currentFile) await this.host.applyEdits(this.currentFile, edits);
  }

  // ---------------------------------------------------------------- changes

  private renderChangeCard(list: HTMLElement, file: TFile, parsed: ParseResult, node: ChangeNode, thread: Thread | null, ti: number): void {
    const card = this.baseCard(list, "mwr-card-change", node.from);
    // Clicking an attached thread's chip inline focuses this card.
    if (thread) card.setAttr("data-mwr-card-anchor", String(thread.from));
    card.addEventListener("click", (e) => {
      const target = e.target as HTMLElement;
      if (target.closest(".mwr-card-toggle")) {
        if (this.collapsedCards.has(node.from)) this.setCollapsed(card, node.from, false);
        return;
      }
      if (target.closest(".mwr-reply, button, textarea, input")) return;
      if (hasSelectionIn(card)) return;
      this.host.revealOffset(file, node.from, (thread ? thread.to : node.to) - node.from, thread !== null);
    });

    const header = card.createDiv({ cls: "mwr-card-header" });
    this.addLineRef(header, parsed.source, node.from, thread ? ti + 1 : undefined);
    const actions = header.createDiv({ cls: "mwr-card-actions" });

    const resolve = async (action: Resolution): Promise<void> => {
      // Resolving takes an attached thread with it; replies are discussion worth a prompt.
      if (thread && thread.comments.length > 1) {
        const ok = await this.confirm(
          t("confirm.resolveWithReplies.title", { Verb: t(`resolve.${action}`) }),
          t("confirm.resolveWithReplies.message"),
          t(`action.${action}`),
        );
        if (!ok) return;
      }
      await this.apply(resolveChangeEdits(parsed, node, action));
    };
    this.iconButton(actions, "check", t("action.accept"), () => void resolve("accept"), "mwr-icon-accept");
    this.iconButton(actions, "x", t("action.reject"), () => void resolve("reject"), "mwr-icon-reject");

    let commentBox: HTMLElement | null = null;
    const openCommentBox = (): HTMLElement =>
      this.addComposer(card, t("card.placeholderComment"), t("card.submitComment"), this.commentDrafts, node.from, (text) =>
        commentOnChangeEdits(parsed, node, text, this.host.newStamp()),
      );
    if (!thread) {
      this.iconButton(
        actions,
        "message-square-plus",
        t("action.comment"),
        () => {
          if (commentBox) {
            commentBox.remove();
            commentBox = null;
            this.commentDrafts.delete(node.from);
          } else {
            this.commentDrafts.set(node.from, "");
            commentBox = openCommentBox();
            commentBox.querySelector("textarea")?.focus();
          }
        },
        "mwr-icon-neutral",
      );
    }
    this.addCollapseToggle(card, node.from);

    this.addPreview(card, node.kind === "substitution" ? node.newText : node.text);
    this.addMeta(card, node);
    this.addDiff(card, node);

    if (thread) {
      this.addMessages(card, parsed, thread);
      this.addComposer(card, t("card.placeholderReply"), t("card.submitReply"), this.replyDrafts, thread.from, (text) =>
        appendReplyEdits(parsed, ti, text, this.host.newStamp()),
      );
    } else if (this.commentDrafts.has(node.from)) {
      commentBox = openCommentBox();
    }
  }

  private addDiff(card: HTMLElement, n: ChangeNode): void {
    const diff = card.createDiv({ cls: "mwr-diff" });
    if (n.kind === "addition") {
      diff.createSpan({ cls: "mwr-diff-label", text: t("card.insert") });
      diff.createDiv({ cls: "mwr-diff-added" }).setText(decodeEntities(n.text));
      return;
    }
    if (n.kind === "deletion") {
      diff.createSpan({ cls: "mwr-diff-label", text: t("card.delete") });
      diff.createDiv({ cls: "mwr-diff-removed" }).setText(decodeEntities(n.text));
      return;
    }
    diff.createSpan({ cls: "mwr-diff-label", text: t("card.replace") });
    const removed = diff.createDiv({ cls: "mwr-diff-removed" });
    diff.createDiv({ cls: "mwr-diff-arrow" }).setText("→");
    const added = diff.createDiv({ cls: "mwr-diff-added" });
    if (this.host.highlightChangedChars()) {
      const { oldRuns, newRuns } = diffChars(n.oldText, n.newText);
      this.renderRuns(removed, oldRuns);
      this.renderRuns(added, newRuns);
    } else {
      removed.setText(decodeEntities(n.oldText));
      added.setText(decodeEntities(n.newText));
    }
  }

  private renderRuns(el: HTMLElement, runs: DiffRun[]): void {
    for (const run of runs) {
      if (run.changed) el.createSpan({ cls: "mwr-diff-changed", text: run.text });
      else el.appendText(run.text);
    }
  }

  // ---------------------------------------------------------------- comment threads

  private renderThreadCard(list: HTMLElement, parsed: ParseResult, thread: Thread): void {
    const file = this.currentFile;
    if (!file) return;
    const ti = parsed.threads.indexOf(thread);
    const root = parsed.all[thread.comments[0]] as CommentNode;
    const anchor = thread.anchorHighlight !== null ? (parsed.all[thread.anchorHighlight] as HighlightNode) : null;

    const card = this.baseCard(list, "mwr-card-thread", thread.from);
    // Clicking the highlighted anchor inline focuses this card, not a highlight card.
    if (anchor) card.setAttr("data-mwr-card-anchor", String(anchor.from));
    card.addEventListener("click", (e) => {
      const target = e.target as HTMLElement;
      if (this.collapsedCards.has(thread.from)) {
        if (!target.closest("button") || target.closest(".mwr-card-toggle")) this.setCollapsed(card, thread.from, false);
        return;
      }
      if (target.closest(".mwr-card-toggle")) {
        this.setCollapsed(card, thread.from, true);
        return;
      }
      if (target.closest(".mwr-reply, button, textarea, input")) return;
      if (hasSelectionIn(card)) return;
      this.host.revealOffset(file, thread.from, thread.to - thread.from, true);
    });

    const header = card.createDiv({ cls: "mwr-card-header" });
    this.addLineRef(header, parsed.source, thread.from, ti + 1);
    if (thread.comments.length > 1) {
      const replies = thread.comments.length - 1;
      header.createSpan({ cls: "mwr-thread-replies", text: t(replies === 1 ? "card.oneReply" : "card.manyReplies", { n: replies }) });
    }
    const actions = header.createDiv({ cls: "mwr-card-actions" });
    this.iconButton(actions, "trash-2", t("action.deleteThread"), () => void this.deleteThread(parsed, thread));
    this.addCollapseToggle(card, thread.from);

    this.addPreview(card, decodeEntities(root.text));
    if (anchor) card.createDiv({ cls: "mwr-thread-anchor" }).setText(decodeEntities(anchor.text));
    this.addMessages(card, parsed, thread);
    this.addComposer(card, t("card.placeholderReply"), t("card.submitReply"), this.replyDrafts, thread.from, (text) =>
      appendReplyEdits(parsed, ti, text, this.host.newStamp()),
    );
  }

  private async deleteThread(parsed: ParseResult, thread: Thread): Promise<void> {
    const withAnchor = thread.anchorHighlight !== null;
    const ok = await this.confirm(
      t("confirm.deleteThread.title"),
      t(withAnchor ? "confirm.deleteThread.withAnchor" : "confirm.deleteThread.message"),
      t("action.deleteThread"),
    );
    if (!ok) return;
    await this.apply(deleteThreadEdits(parsed, parsed.threads.indexOf(thread)));
  }

  private addMessages(card: HTMLElement, parsed: ParseResult, thread: Thread): void {
    const messages = card.createDiv({ cls: "mwr-messages" });
    for (const idx of thread.comments) {
      const c = parsed.all[idx] as CommentNode;
      const who = resolveAuthor(c.metaAuthor, this.host.localAuthorName(), t("tooltip.you"));
      const msg = messages.createDiv({ cls: `mwr-message ${who.named !== null ? "mwr-named" : "mwr-you"}` });
      if (who.named !== null) msg.setAttr("data-mwr-hue", String(authorHueIndex(who.named)));

      const meta = msg.createDiv({ cls: "mwr-message-meta" });
      meta.createSpan({ cls: "mwr-message-author", text: who.label });
      const date = displayDate(c.metaDate);
      if (date) meta.createSpan({ cls: "mwr-message-date", text: date });

      const metaActions = meta.createDiv({ cls: "mwr-card-actions" });
      // Only my own messages may be edited in place (FR-07); another author's
      // message can be replied to or removed with the thread, not rewritten.
      if (who.named === null) this.iconButton(metaActions, "pencil", t("action.editMessage"), () => this.startEditing(c));
      this.iconButton(metaActions, "trash-2", t("action.deleteMessage"), () => void this.deleteMessage(parsed, thread, c));

      const body = msg.createDiv({ cls: "mwr-message-body" });
      if (this.editing.has(c.from)) this.addEditor(body, c);
      else body.setText(decodeEntities(c.text));
    }
  }

  private async deleteMessage(parsed: ParseResult, thread: Thread, c: CommentNode): Promise<void> {
    // Dropping the last message would leave the anchor highlight as an orphan card, so it goes too.
    const unhighlight = thread.anchorHighlight !== null && thread.comments.length === 1;
    const ok = await this.confirm(
      t("confirm.deleteMessage.title"),
      t(unhighlight ? "confirm.deleteMessage.withAnchor" : "confirm.deleteMessage.message"),
      t("action.deleteMessage"),
    );
    if (!ok) return;
    const edits = deleteCommentEdits(c);
    if (unhighlight) edits.push(unwrapEdit(parsed.all[thread.anchorHighlight as number] as HighlightNode));
    await this.apply(edits);
  }

  private startEditing(c: CommentNode): void {
    this.editing.add(c.from);
    this.editDrafts.set(c.from, decodeEntities(c.text));
    this.rebuild();
    // The textarea only exists after the rebuild.
    this.registerInterval(window.setTimeout(() => this.contentEl.querySelector<HTMLTextAreaElement>(".mwr-message-edit textarea")?.focus(), 50));
  }

  /** An in-place editor for a comment body: plain text in, escaped text out. */
  private addEditor(parent: HTMLElement, c: CommentNode): void {
    const box = parent.createDiv({ cls: "mwr-reply mwr-message-edit" });
    const input = box.createEl("textarea", { cls: "mwr-reply-input", attr: { rows: "3" } });
    input.value = this.editDrafts.get(c.from) ?? "";
    input.addEventListener("input", () => this.editDrafts.set(c.from, input.value));
    const actions = box.createDiv({ cls: "mwr-reply-actions" });
    actions.createEl("button", { cls: "mwr-btn-primary", text: t("action.save") }).addEventListener("click", () => {
      this.editing.delete(c.from);
      this.editDrafts.delete(c.from);
      void this.apply([editCommentEdit(c, input.value.trim())]);
    });
    actions.createEl("button", { text: t("confirm.cancel") }).addEventListener("click", () => {
      this.editing.delete(c.from);
      this.editDrafts.delete(c.from);
      this.rebuild();
    });
  }

  // ---------------------------------------------------------------- highlights

  private renderHighlightCard(list: HTMLElement, file: TFile, parsed: ParseResult, node: HighlightNode): void {
    const card = this.baseCard(list, "mwr-card-highlight", node.from);
    card.addEventListener("click", (e) => {
      const target = e.target as HTMLElement;
      if (target.closest(".mwr-card-toggle")) {
        if (this.collapsedCards.has(node.from)) this.setCollapsed(card, node.from, false);
        return;
      }
      if (target.closest("button")) return;
      if (hasSelectionIn(card)) return;
      this.host.revealOffset(file, node.from, node.to - node.from, false);
    });

    const header = card.createDiv({ cls: "mwr-card-header" });
    header.createDiv({ cls: "mwr-line-ref", text: `${t("card.highlight")} · ${t("card.line", { n: lineNumberOf(parsed.source, node.from) })}` });
    const actions = header.createDiv({ cls: "mwr-card-actions" });
    this.iconButton(actions, "eraser", t("action.removeHighlight"), () => void this.apply([unwrapEdit(node)]));
    this.addCollapseToggle(card, node.from);

    this.addPreview(card, node.text);
    this.addMeta(card, node);
    card.createDiv({ cls: "mwr-diff mwr-diff-highlight" }).setText(decodeEntities(node.text));
  }

  // ---------------------------------------------------------------- composer

  /** A reply box. The draft survives repaints until it is sent. */
  private addComposer(
    parent: HTMLElement,
    placeholder: string,
    submitText: string,
    drafts: Map<number, string>,
    key: number,
    build: (text: string) => SourceEdit[],
  ): HTMLElement {
    const box = parent.createDiv({ cls: "mwr-reply" });
    const input = box.createEl("textarea", { cls: "mwr-reply-input", attr: { placeholder, rows: "2" } });
    input.value = drafts.get(key) ?? "";
    input.addEventListener("input", () => drafts.set(key, input.value));
    const submit = async (): Promise<void> => {
      const text = input.value.trim();
      if (!text) return;
      drafts.delete(key);
      await this.apply(build(text));
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        void submit();
      }
    });
    const actions = box.createDiv({ cls: "mwr-reply-actions" });
    actions.createEl("button", { cls: "mwr-btn-primary", text: submitText }).addEventListener("click", () => void submit());
    return box;
  }
}

export class ConfirmActionModal extends Modal {
  private didResolve = false;

  private readonly title: string;
  private readonly message: string;
  private readonly confirmText: string;
  private readonly resolve: (confirmed: boolean) => void;

  constructor(app: App, title: string, message: string, confirmText: string, resolve: (confirmed: boolean) => void) {
    super(app);
    this.title = title;
    this.message = message;
    this.confirmText = confirmText;
    this.resolve = resolve;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    this.titleEl.setText(this.title);
    contentEl.createEl("p", { text: this.message });

    const buttons = contentEl.createDiv({ cls: "mwr-confirm-buttons" });
    buttons.createEl("button", { text: t("confirm.cancel") }).addEventListener("click", () => this.finish(false));
    buttons.createEl("button", { cls: "mod-warning", text: this.confirmText }).addEventListener("click", () => this.finish(true));
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.didResolve) this.resolve(false);
  }

  private finish(confirmed: boolean): void {
    this.didResolve = true;
    this.resolve(confirmed);
    this.close();
  }
}
