// MD2Word-Review — plugin entry point.
//
// Wires the pure core into Obsidian and owns nothing else of substance:
//
//   1. Editor decorations, cursor skipping and widget polish (editor/)
//   2. The reading-mode post-processor (reading.ts)
//   3. The review panel, the pending overview and the vault index (panel/, vault/)
//   4. Commands, the editor context menu, ribbons and the status bar
//   5. Writing edits back safely (applyEditsToFile)
//
// Adapted from obsidian-track-changes (MIT).

import { FileView, MarkdownView, MenuItem, Notice, Plugin, TFile, View, WorkspaceLeaf, editorInfoField, getLanguage, type Editor } from "obsidian";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { EditorState, RangeSet, StateEffect, type Extension } from "@codemirror/state";
import { isolateHistory } from "@codemirror/commands";

import { buildAuthoring, type AuthoringKind } from "./core/authoring.ts";
import { editsAtCursor, type CursorAction } from "./core/cursor.ts";
import { changeJumpTargets, commentJumpTargets, jumpTarget } from "./core/parser.ts";
import { applyEdits, rebaseEdits, type SourceEdit } from "./core/edits.ts";
import { resolveAllEdits, renderClean, resolveRange, cascade } from "./core/actions.ts";
import type { Resolution } from "./core/model.ts";
import {
  DEFAULT_MARK_INTENSITY,
  EMPTY_MARK_COLORS,
  MAX_MARK_INTENSITY,
  MIN_MARK_INTENSITY,
  colorCssProps,
  isHexColor,
  type MarkColorKey,
} from "./core/colors.ts";
import { stamp } from "./core/writer.ts";
import { languageFromTag, setLanguage, t } from "./i18n/t.ts";
import { reviewDecorations } from "./editor/decorations.ts";
import { cursorSkipExtension } from "./editor/cursor-skip.ts";
import { widgetAugmentation } from "./editor/augment.ts";
import { makeReadingPostProcessor } from "./reading.ts";
import { coerceMode, cycleMode, type PreviewMode } from "./preview-mode.ts";
import { diffToMarks } from "./core/clipboard.ts";
import { gutterExtensions } from "./editor/gutters.ts";
import { parse } from "./core/parser.ts";
import { trackingExtension, trackedBypass, cleanCopyExtension } from "./editor/tracking.ts";
import { ConfirmActionModal, REVIEW_VIEW_TYPE, ReviewPanelView, type PanelHost } from "./panel/review-view.ts";
import { OVERVIEW_VIEW_TYPE, PendingOverviewView, type OverviewHost } from "./panel/overview-view.ts";
import { MARKS_VIEW_TYPE, MarksOverviewView, type MarksHost } from "./panel/marks-view.ts";
import { FinalizeModal } from "./panel/finalize.ts";
import { CommentModal } from "./panel/comment-modal.ts";
import { count, describeSummary, totals } from "./panel/summary.ts";
import { VaultIndex } from "./vault/index.ts";
import { DEFAULT_SETTINGS, ReviewSettingsTab, type PluginSettings } from "./settings.ts";

const AUTHORING: ReadonlyArray<{ id: string; nameKey: Parameters<typeof t>[0]; kind: AuthoringKind; icon: string }> = [
  { id: "insert-addition", nameKey: "cmd.insertAddition", kind: "addition", icon: "plus" },
  { id: "mark-deletion", nameKey: "cmd.markDeletion", kind: "deletion", icon: "minus" },
  { id: "mark-substitution", nameKey: "cmd.markSubstitution", kind: "substitution", icon: "pencil" },
  { id: "highlight-selection", nameKey: "cmd.highlight", kind: "highlight", icon: "highlighter" },
  { id: "insert-comment", nameKey: "cmd.comment", kind: "comment", icon: "message-square" },
  { id: "mark-aitext", nameKey: "cmd.aitext", kind: "aitext", icon: "sparkles" },
];

const CURSOR: ReadonlyArray<{ id: string; nameKey: Parameters<typeof t>[0]; menuKey: Parameters<typeof t>[0]; action: CursorAction; icon: string }> = [
  { id: "accept-change-at-cursor", nameKey: "cmd.acceptAtCursor", menuKey: "menu.acceptChange", action: "accept", icon: "check" },
  { id: "reject-change-at-cursor", nameKey: "cmd.rejectAtCursor", menuKey: "menu.rejectChange", action: "reject", icon: "x" },
  { id: "remove-highlight-at-cursor", nameKey: "cmd.removeHighlightAtCursor", menuKey: "menu.removeHighlight", action: "remove-highlight", icon: "eraser" },
  { id: "delete-comment-at-cursor", nameKey: "cmd.deleteCommentAtCursor", menuKey: "menu.deleteComment", action: "delete-comment", icon: "trash-2" },
  { id: "strip-aitext-at-cursor", nameKey: "cmd.stripAitextAtCursor", menuKey: "menu.stripAitext", action: "strip-aitext", icon: "sparkles" },
];

type EditorViewAccess = Editor & { cm?: EditorView };

export default class Md2WordReviewPlugin extends Plugin {
  settings!: PluginSettings;

  // Mutable so a settings toggle can swap the extensions and force a rebuild.
  private editorExtensions: Extension[] = [];
  private index!: VaultIndex;
  private statusBarEl: HTMLElement | null = null;
  private modeButtonEl: HTMLElement | null = null;
  private trackButtonEl: HTMLElement | null = null;
  /** Preview mode chosen per note, remembered while the vault is open. */
  private noteModes = new Map<string, PreviewMode>();
  /** Per-note tracking choice; notes not in the map follow settings.trackChanges. */
  private noteTracks = new Map<string, boolean>();
  /** Markdown views that already have the title-bar mode button. */
  private titledViews = new WeakSet<MarkdownView>();
  private commandIds: string[] = [];

  async onload(): Promise<void> {
    await this.loadSettings();
    setLanguage(this.settings.language === "auto" ? languageFromTag(getLanguage()) : this.settings.language);

    this.index = new VaultIndex(this.app);
    this.index.setExcludedFolders(this.settings.excludeFolders.split(/\r?\n|,/));
    this.index.register(this);
    this.index.onChange(() => this.updateStatusBar());
    // The status bar and the overview follow what the open editors show, not only what has
    // been saved. A plugin edit updates the index at once; an undo after it can bring the text
    // back to exactly what is on disk, and for that Obsidian saves nothing and fires no event.
    this.registerEvent(
      this.app.workspace.on("editor-change", (editor, info) => {
        const file = info.file;
        if (!(file instanceof TFile) || file.extension !== "md") return;
        void this.index.refreshFile(file, editor.getValue());
      }),
    );
    this.registerView(OVERVIEW_VIEW_TYPE, (leaf) => this.makeOverviewView(leaf));
    this.registerView(MARKS_VIEW_TYPE, (leaf) => this.makeMarksView(leaf));
    this.registerView(REVIEW_VIEW_TYPE, (leaf) => this.makeReviewView(leaf));

    this.applyColours();
    // Pop-out windows have their own document; colour overrides are inline CSS variables.
    this.registerEvent(
      this.app.workspace.on("window-open", (_w, win) => {
        win.document.body.setCssProps(this.colourProps());
      }),
    );

    if (__MWR_DEV) {
      // Development builds only (dead code in release builds): a handle for experiments from the console.
      (window as unknown as { __mwrDev?: unknown }).__mwrDev = {
        plugin: this,
        Decoration,
        RangeSet,
        EditorView,
        EditorState,
        StateEffect,
        WidgetType,
        core: { parse, resolveAllEdits, applyEdits, rebaseEdits },
      };
    }
    this.editorExtensions.push(...this.makeEditorExtensions());
    this.registerEditorExtension(this.editorExtensions);

    const readingOptions = (sourcePath?: string) => ({
      showComments: this.settings.readingShowComments,
      mode: sourcePath ? (this.noteModes.get(sourcePath) ?? this.settings.readingMode) : this.settings.readingMode,
      localAuthorName: this.settings.localAuthorName,
    });
    this.registerMarkdownPostProcessor(makeReadingPostProcessor(readingOptions));
    if (__MWR_DEV) {
      // Development builds only: the reading post-processor and its registration count, for tests from the console.
      const dev = (window as unknown as { __mwrDev?: Record<string, unknown> }).__mwrDev;
      if (dev) {
        dev.reading = makeReadingPostProcessor(readingOptions);
        dev.rerenderReading = () => this.rerenderReadingViews();
      }
    }

    this.registerCommands();
    this.registerEditorMenu();

    this.addRibbonIcon("message-square", t("ribbon.review"), () => void this.openReviewPanel());
    this.addRibbonIcon("list-checks", t("ribbon.overview"), () => void this.openOverview());

    this.statusBarEl = this.addStatusBarItem();
    this.statusBarEl.addClass("mwr-status", "mod-clickable");
    this.statusBarEl.addEventListener("click", () => void this.openOverview());
    this.updateStatusBar();

    // Preview-mode button in the status bar, next to the pending count.
    this.modeButtonEl = this.addStatusBarItem();
    this.modeButtonEl.addClass("mwr-mode-status", "mod-clickable");
    this.modeButtonEl.addEventListener("click", () => this.cyclePreviewMode());
    this.refreshModeButtons();

    // Track-changes toggle in the status bar.
    this.trackButtonEl = this.addStatusBarItem();
    this.trackButtonEl.addClass("mwr-track-status", "mod-clickable");
    this.trackButtonEl.addEventListener("click", () => void this.toggleTracking());
    this.refreshTrackButton();

    // Title-bar buttons live on each markdown view; attach when a view appears.
    const attachTitleButtons = (): void => {
      for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
        if (leaf.view instanceof MarkdownView) this.addTitleButton(leaf.view);
      }
    };
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => { attachTitleButtons(); this.refreshTrackButton(); }));
    this.registerEvent(this.app.workspace.on("layout-change", attachTitleButtons));
    this.registerEvent(this.app.workspace.on("file-open", () => {
      attachTitleButtons();
      this.refreshTrackButton();
      this.applyModeClasses();
      this.refreshModeButtons();
    }));

    this.addSettingTab(new ReviewSettingsTab(this.app, this));

    // The vault scan waits for the layout so it never competes with start-up.
    this.app.workspace.onLayoutReady(() => {
      void this.index.scanAll();
      attachTitleButtons();
      this.applyModeClasses();
      this.refreshModeButtons();
    });

  }

  /** Called after the language setting changed: commands are named in the current language. */
  renameCommands(): void {
    this.registerCommands();
  }

  applyExcludedFolders(): void {
    this.index.setExcludedFolders(this.settings.excludeFolders.split(/\r?\n|,/));
    void this.index.scanAll();
  }

  onunload(): void {
    // Leaves of our view types are detached with their root. (Obsidian's guidance: do not detach them here.)
    const cleared = Object.fromEntries(Object.keys(this.colourProps()).map((k) => [k, ""]));
    for (const doc of this.allDocuments()) doc.body.setCssProps(cleared);
  }

  // ---------------------------------------------------------------- settings

  async loadSettings(): Promise<void> {
    const stored = ((await this.loadData()) ?? {}) as Partial<PluginSettings>;
    const colors = { ...EMPTY_MARK_COLORS };
    for (const k of Object.keys(colors) as MarkColorKey[]) {
      const v = stored.colors?.[k];
      if (isHexColor(v)) colors[k] = v.toLowerCase();
    }
    const intensity = Number(stored.markIntensity);
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...stored,
      // Coerce every persisted enum so a hand-edited value cannot leak downstream.
      dateStyle: stored.dateStyle === "datetime" ? "datetime" : "date",
      language: stored.language === "zh-CN" || stored.language === "en" ? stored.language : "auto",
      readingMode: coerceMode(stored.readingMode),
      previewMode: coerceMode(stored.previewMode, "accept"),
      showViewButtons: stored.showViewButtons !== false,
      trackChanges: stored.trackChanges === true,
      correctionMode: stored.correctionMode !== false,
      cleanCopyOnCopy: stored.cleanCopyOnCopy !== false,
      showGutters: stored.showGutters !== false,
      panelLocation: stored.panelLocation === "split" ? "split" : "sidebar",
      readingShowComments: stored.readingShowComments !== false,
      confirmBeforeDelete: stored.confirmBeforeDelete !== false,
      highlightChangedChars: stored.highlightChangedChars !== false,
      showPendingStatusBar: stored.showPendingStatusBar !== false,
      revealChangeMarkupAtCursor: stored.revealChangeMarkupAtCursor === true,
      revealCommentMarkup: stored.revealCommentMarkup === true,
      clickMarksToOpenPanel: stored.clickMarksToOpenPanel === true,
      highlightStamp: stored.highlightStamp === true,
      localAuthorName: typeof stored.localAuthorName === "string" ? stored.localAuthorName : "",
      excludeFolders: typeof stored.excludeFolders === "string" ? stored.excludeFolders : "",
      colors,
      markIntensity: Number.isFinite(intensity) ? Math.min(MAX_MARK_INTENSITY, Math.max(MIN_MARK_INTENSITY, intensity)) : DEFAULT_MARK_INTENSITY,
      finalize: { ...DEFAULT_SETTINGS.finalize, ...(stored.finalize ?? {}) },
    };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  private colourProps(): Record<string, string> {
    return colorCssProps(this.settings.colors, this.settings.markIntensity);
  }

  private allDocuments(): Set<Document> {
    const docs = new Set<Document>([document]);
    this.app.workspace.iterateAllLeaves((leaf) => docs.add(leaf.view.containerEl.doc));
    return docs;
  }

  applyColours(): void {
    const props = this.colourProps();
    for (const doc of this.allDocuments()) doc.body.setCssProps(props);
  }

  /** Force open reading views to run the post-processor again. */
  rerenderReadingViews(): void {
    this.app.workspace.getLeavesOfType("markdown").forEach((leaf) => {
      if (leaf.view instanceof MarkdownView) leaf.view.previewMode?.rerender(true);
    });
  }

  /** Rebuild the editor decorations and the panels after a setting they read toggled. */
  refreshDecorations(): void {
    this.editorExtensions.length = 0;
    this.editorExtensions.push(...this.makeEditorExtensions());
    this.app.workspace.updateOptions();
    this.rebuildPanels();
  }

  /** Repaint every surface after a display setting changed. */
  refreshAfterSettingsChange(): void {
    this.rerenderReadingViews();
    this.rebuildPanels();
  }

  private rebuildPanels(): void {
    this.app.workspace.getLeavesOfType(REVIEW_VIEW_TYPE).forEach((leaf) => {
      if (leaf.view instanceof ReviewPanelView) leaf.view.rebuild();
    });
  }

  updateStatusBar(): void {
    const el = this.statusBarEl;
    if (!el) return;
    if (!this.settings.showPendingStatusBar || !this.index.ready) {
      el.hide();
      return;
    }
    const sum = totals(this.index.rows());
    if (sum.files === 0) {
      el.hide();
      return;
    }
    el.show();
    const items = sum.suggestions + sum.comments + sum.highlights;
    el.setText(t("panel.status", { items, files: count("File", sum.files) }));
    el.setAttr("aria-label", t("panel.statusAria", { summary: describeSummary(sum), files: count("File", sum.files) }));
    el.setAttr("data-tooltip-position", "top");
  }

  // ---------------------------------------------------------------- preview mode

  /** The mode a note is currently shown in: its own choice, else the configured default. */
  private modeOf(file: TFile | null): PreviewMode {
    if (!file) return this.settings.previewMode;
    return this.noteModes.get(file.path) ?? this.settings.previewMode;
  }

  /** The note in the view the user is working in right now. */
  private activeNote(): TFile | null {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    return view?.file instanceof TFile && view.file.extension === "md" ? view.file : null;
  }

  /** Change the mode for one note, then repaint every surface showing it. */
  private setMode(file: TFile, mode: PreviewMode): void {
    this.noteModes.set(file.path, mode);
    this.applyModeClasses();
    this.rerenderReadingViews();
    this.refreshModeButtons();
  }

  /** Cycle the mode of the note in the active editor. */
  private cyclePreviewMode(): void {
    const file = this.activeNote();
    if (!file) return;
    this.setMode(file, cycleMode(this.modeOf(file)));
  }

  /** Put `mwr-pv-<mode>` on every open editor that shows its note in that mode. */
  private applyModeClasses(): void {
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      if (!(leaf.view instanceof MarkdownView) || !(leaf.view.file instanceof TFile)) continue;
      const el = leaf.view.containerEl;
      for (const m of ["all", "accept", "reject"] as const) el.removeClass(`mwr-pv-${m}`);
      el.addClass(`mwr-pv-${this.modeOf(leaf.view.file)}`);
    }
  }

  /** Keep the status-bar and title-bar buttons in step with the active note. */
  private refreshModeButtons(): void {
    const mode = this.modeOf(this.activeNote());
    const label = t(`preview.${mode}`);
    if (this.modeButtonEl) {
      this.modeButtonEl.setText(label);
      this.modeButtonEl.setAttr("aria-label", t("preview.cycle", { mode: label }));
    }
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      if (!(leaf.view instanceof MarkdownView)) continue;
      const btn = leaf.view.containerEl.querySelector<HTMLElement>(".mwr-title-mode");
      if (btn) {
        btn.setText(label);
        btn.setAttr("aria-label", t("preview.cycle", { mode: label }));
      }
    }
  }

  /** Tracking state of the note shown by `state`: its own choice else the default. */
  private trackOf(state: EditorState): boolean {
    const info = state.field(editorInfoField, false);
    const file = info?.file;
    if (!(file instanceof TFile) || file.extension !== "md") return this.settings.trackChanges;
    return this.noteTracks.get(file.path) ?? this.settings.trackChanges;
  }

  /** Toggle tracking for the note in the active editor (not globally). */
  private async toggleTracking(): Promise<void> {
    const file = this.activeNote();
    if (!file) return;
    const next = !(this.noteTracks.get(file.path) ?? this.settings.trackChanges);
    this.noteTracks.set(file.path, next);
    this.refreshTrackButton();
    new Notice(next ? t("track.on") : t("track.off"));
  }

  /** Resolve every change that starts on one line — the gutter click action. */
  private resolveLine(view: import("@codemirror/view").EditorView, lineFrom: number, lineTo: number, action: "accept" | "reject"): void {
    const viewFile = (view as unknown as { file?: TFile }).file ?? this.app.workspace.getActiveFile();
    if (!(viewFile instanceof TFile) || viewFile.extension !== "md") return;
    const source = view.state.doc.toString();
    const parsed = parse(source);
    const plan = cascade(action);
    const edits: SourceEdit[] = [];
    for (const idx of parsed.changes) {
      const node = parsed.all[idx];
      if (node.innerFrom < lineFrom || node.innerFrom >= lineTo) continue;
      const edit = resolveRange(parsed, node.from, node.to, plan);
      if (edit) edits.push(edit);
    }
    if (edits.length === 0) return;
    const leaf = this.app.workspace.getLeavesOfType("markdown").find((l) => (l.view as MarkdownView).file === viewFile) ?? this.getActiveLeaf() ?? undefined;
    void this.applyEditsToFile(viewFile, edits, { requireAll: true }, leaf);
  }

  /** Replace the selection with a character-level diff against the clipboard. */
  private async diffFromClipboard(): Promise<void> {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!(view?.file instanceof TFile) || view.file.extension !== "md") return;
    let clip: string;
    try {
      clip = await navigator.clipboard.readText();
    } catch {
      new Notice(t("clipboard.noAccess"));
      return;
    }
    const ed = view.editor;
    const from = ed.posToOffset(ed.getCursor("from"));
    const to = ed.posToOffset(ed.getCursor("to"));
    if (from === to) {
      new Notice(t("clipboard.noSelection"));
      return;
    }
    const old = ed.getValue().slice(from, to);
    const marks = diffToMarks(old, clip, stamp(this.settings.localAuthorName, this.settings.dateStyle));
    await this.applyEditsToFile(view.file, [{ from, to, insert: marks, expected: old }], { requireAll: true }, view.leaf);
  }

  /** Write a copy of the note with every mark resolved as accepted. */
  private async saveCleanCopy(): Promise<void> {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!(view?.file instanceof TFile) || view.file.extension !== "md") return;
    const source = view.editor.getValue();
    const clean = renderClean(parse(source), "accept");
    const dir = view.file.parent;
    const base = view.file.basename.replace(/\s+-\s+clean$/, "");
    let name = `${base} - clean.md`;
    let n = 2;
    while (this.app.vault.getAbstractFileByPath(`${dir?.path ?? ""}/${name}`)) name = `${base} - clean ${n++}.md`;
    const file = await this.app.vault.create(`${dir?.path ? dir.path + "/" : ""}${name}`, clean);
    new Notice(t("clipboard.cleanSaved", { name: file.name }));
  }

  private refreshTrackButton(): void {
    if (!this.trackButtonEl) return;
    const file = this.activeNote();
    const on = file ? (this.noteTracks.get(file.path) ?? this.settings.trackChanges) : this.settings.trackChanges;
    this.trackButtonEl.setText(on ? t("track.onShort") : t("track.offShort"));
    this.trackButtonEl.toggleClass("is-active", on);
    this.trackButtonEl.setAttr("aria-label", t("track.toggle"));
  }

  /** Add a mode button to a markdown view's title bar, once per view. */
  private addTitleButton(view: MarkdownView): void {
    if (!this.settings.showViewButtons || this.titledViews.has(view)) return;
    this.titledViews.add(view);
    const label = this.modeOf(view.file instanceof TFile ? view.file : null);
    // Obsidian's types declare addAction as void, but at runtime it returns the
    // button element; assert that so we can mark and label it.
    const btn = (view.addAction("eye", t("preview.cycle", { mode: t(`preview.${label}`) }), () => this.cyclePreviewMode()) as unknown) as HTMLElement | undefined;
    btn?.addClass("mwr-title-mode");
    btn?.setText(t(`preview.${label}`));
  }

  // ---------------------------------------------------------------- editor extensions

  private makeEditorExtensions(): Extension[] {
    const onOpenPanel = (offset: number): void => this.handleInlineClick(offset);
    const shouldOpenPanel = (event: MouseEvent): boolean => this.settings.clickMarksToOpenPanel || event.metaKey || event.ctrlKey;
    const localAuthorName = (): string => this.settings.localAuthorName;
    const revealChanges = (): boolean => this.settings.revealChangeMarkupAtCursor;
    const revealComments = (): boolean => this.settings.revealCommentMarkup;
    return [
      reviewDecorations({ onOpenPanel, shouldOpenPanel, highlightChangedChars: () => this.settings.highlightChangedChars, revealChanges, revealComments, localAuthorName }),
      cursorSkipExtension({ revealChanges, revealComments }),
      widgetAugmentation({ onOpenPanel, shouldOpenPanel, localAuthorName }),
      trackingExtension({
        enabled: (state) => this.trackOf(state),
        correction: () => this.settings.correctionMode,
        localAuthorName,
        dateStyle: () => this.settings.dateStyle,
      }),
      cleanCopyExtension(() => this.settings.cleanCopyOnCopy),
      gutterExtensions({
        show: () => this.settings.showGutters,
        onLineAction: (view, lineFrom, lineTo, action) => this.resolveLine(view, lineFrom, lineTo, action),
        onCommentClick: (view, offset) => this.handleInlineClick(offset),
      }),
    ];
  }

  // ---------------------------------------------------------------- commands

  private registerCommands(): void {
    const commands = (this.app as unknown as { commands: { removeCommand(id: string): unknown } }).commands;
    for (const id of this.commandIds) commands.removeCommand(id);
    this.commandIds = [];
    const track = (id: string): string => {
      this.commandIds.push(id);
      return id;
    };

    const simple: ReadonlyArray<{ id: string; nameKey: Parameters<typeof t>[0]; icon?: string; run: () => void }> = [
      { id: "open-review-panel", nameKey: "cmd.openReviewPanel", icon: "message-square", run: () => void this.openReviewPanel() },
      { id: "open-pending-overview", nameKey: "cmd.openOverview", icon: "list-checks", run: () => void this.openOverview() },
      { id: "rescan-pending-changes", nameKey: "cmd.rescan", run: () => void this.index.scanAll() },
      { id: "cycle-preview-mode", nameKey: "cmd.cyclePreview", icon: "eye", run: () => this.cyclePreviewMode() },
      { id: "toggle-tracking", nameKey: "cmd.toggleTracking", icon: "pencil", run: () => void this.toggleTracking() },
      { id: "diff-from-clipboard", nameKey: "cmd.diffClipboard", icon: "clipboard", run: () => void this.diffFromClipboard() },
      { id: "save-clean-copy", nameKey: "cmd.saveCleanCopy", icon: "file-plus", run: () => void this.saveCleanCopy() },
      { id: "open-marks-overview", nameKey: "cmd.openMarks", icon: "list-tree", run: () => void this.openMarks() },
    ];
    for (const mode of ["all", "accept", "reject"] as const) {
      this.addCommand({
        id: track(`preview-mode-${mode}`),
        name: t("cmd.setPreview", { mode: t(`preview.${mode}`) }),
        checkCallback: (checking) => {
          const file = this.activeNote();
          if (!file) return false;
          if (!checking) this.setMode(file, mode);
          return true;
        },
      });
    }
    for (const c of simple) {
      this.addCommand({ id: track(c.id), name: t(c.nameKey), icon: c.icon, callback: c.run });
    }
    this.addCommand({
      id: track("finalize-for-publish"),
      name: t("cmd.finalize"),
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) void this.runFinalize(file);
        return true;
      },
    });
    for (const [action, nameKey, icon] of [
      ["accept", "cmd.acceptAll", "check-check"],
      ["reject", "cmd.rejectAll", "x"],
    ] as const) {
      this.addCommand({
        id: track(`${action}-all-changes`),
        name: t(nameKey),
        icon,
        checkCallback: (checking) => {
          const file = this.app.workspace.getActiveFile();
          if (!file || file.extension !== "md") return false;
          if (!checking) void this.resolveAll(file, action);
          return true;
        },
      });
    }
    for (const [action, nameKey] of [
      ["accept", "cmd.acceptSelection"],
      ["reject", "cmd.rejectSelection"],
    ] as const) {
      this.addCommand({
        id: track(`${action}-selection-changes`),
        name: t(nameKey),
        editorCheckCallback: (checking, editor, view) => {
          if (!(view instanceof MarkdownView) || !(view.file instanceof TFile) || view.file.extension !== "md") return false;
          if (!checking) void this.resolveSelection(editor, view.file, action);
          return true;
        },
      });
    }
    for (const c of AUTHORING) {
      this.addCommand({
        id: track(c.id),
        name: t(c.nameKey),
        icon: c.icon,
        // Enabled for any markdown editor whatever the selection: a hotkey
        // pressed in the wrong state explains itself through a notice.
        editorCheckCallback: (checking, editor, view) => {
          if (!(view instanceof MarkdownView) || view.file?.extension !== "md") return false;
          if (!checking) this.insertAuthoredMark(editor, c.kind);
          return true;
        },
      });
    }
    for (const c of CURSOR) {
      this.addCommand({
        id: track(c.id),
        name: t(c.nameKey),
        icon: c.icon,
        editorCheckCallback: (checking, editor, view) => {
          if (!(view instanceof MarkdownView) || !(view.file instanceof TFile) || view.file.extension !== "md") return false;
          if (!checking) void this.applyAtCursor(editor, view.file, c.action);
          return true;
        },
      });
    }
    for (const [direction, what, nameKey, icon] of [
      ["next", "change", "cmd.nextChange", "arrow-down"],
      ["previous", "change", "cmd.previousChange", "arrow-up"],
      ["next", "comment", "cmd.nextComment", "arrow-down"],
      ["previous", "comment", "cmd.previousComment", "arrow-up"],
    ] as const) {
      this.addCommand({
        id: track(`jump-to-${direction}-${what}`),
        name: t(nameKey),
        icon,
        editorCheckCallback: (checking, editor, view) => {
          if (!(view instanceof MarkdownView) || view.file?.extension !== "md") return false;
          if (!checking) this.jump(editor, what, direction);
          return true;
        },
      });
    }
  }

  /** The editor's context menu: a "Review" submenu with what applies at the cursor, else the authoring actions. */
  private registerEditorMenu(): void {
    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, editor, view) => {
        if (!(view instanceof MarkdownView) || view.file?.extension !== "md") return;
        const ctx = this.cursorContext(editor);
        if (typeof ctx === "string") return;
        const items: { title: string; icon: string; run: () => void }[] = CURSOR.filter((c) =>
          "edits" in editsAtCursor(ctx.parsed, ctx.offset, c.action),
        ).map((c) => ({
          title: t(c.menuKey),
          icon: c.icon,
          run: () => {
            if (view.file instanceof TFile) void this.applyAtCursor(editor, view.file, c.action);
          },
        }));
        if (items.length === 0) {
          const from = editor.posToOffset(editor.getCursor("from"));
          const to = editor.posToOffset(editor.getCursor("to"));
          for (const c of AUTHORING) {
            const fits = c.kind === "comment" || (c.kind === "addition") === (from === to);
            if (!fits) continue;
            const built = buildAuthoring(ctx.parsed, from, to, c.kind, this.authoringOptions());
            if (!built.ok) continue;
            items.push({ title: t(c.nameKey), icon: c.icon, run: () => this.insertAuthoredMark(editor, c.kind) });
          }
        }
        if (items.length === 0) return;
        const addItems = (target: typeof menu): void => {
          for (const it of items) target.addItem((item) => item.setTitle(it.title).setIcon(it.icon).onClick(it.run));
        };
        menu.addSeparator();
        // MenuItem.setSubmenu is not in the public typings but exists at runtime on desktop.
        const hasSubmenu = typeof (MenuItem.prototype as { setSubmenu?: unknown }).setSubmenu === "function";
        if (hasSubmenu) {
          menu.addItem((item) => {
            const submenu = (item as MenuItem & { setSubmenu: () => typeof menu }).setTitle(t("menu.review")).setIcon("message-square").setSubmenu();
            addItems(submenu);
          });
        } else {
          addItems(menu);
        }
      }),
    );
  }

  // ---------------------------------------------------------------- overview

  private makeMarksView(leaf: WorkspaceLeaf): MarksOverviewView {
    const host: MarksHost = {
      index: this.index,
      read: (path) => {
        const file = this.app.vault.getFileByPath(path);
        return file ? this.app.vault.cachedRead(file) : Promise.resolve("");
      },
      openMark: (path, offset) => this.openMarkAt(path, offset),
      resolveFile: (path, action) => this.resolveAll(this.app.vault.getFileByPath(path)!, action),
    };
    return new MarksOverviewView(leaf, host);
  }

  private async openMarks(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(MARKS_VIEW_TYPE)[0];
    if (existing) { await this.app.workspace.revealLeaf(existing); return; }
    const leaf = this.app.workspace.getLeftLeaf(false);
    if (!leaf) { new Notice(t("overview.openFailed")); return; }
    await leaf.setViewState({ type: MARKS_VIEW_TYPE, active: true });
    await this.app.workspace.revealLeaf(leaf);
  }

  private async openMarkAt(path: string, offset: number): Promise<void> {
    await this.openFileForReview(path);
    const file = this.app.vault.getFileByPath(path);
    const leaf = this.app.workspace.getLeavesOfType("markdown").find((l) => l.view instanceof MarkdownView && l.view.file === file);
    if (file) this.revealOffsetInEditor(file, offset, 0, true, leaf ?? undefined);
  }

  private makeOverviewView(leaf: WorkspaceLeaf): PendingOverviewView {
    const host: OverviewHost = {
      index: this.index,
      openFileForReview: (path) => this.openFileForReview(path),
      activeFilePath: () => this.app.workspace.getActiveFile()?.path ?? null,
    };
    return new PendingOverviewView(leaf, host);
  }

  private async openOverview(): Promise<void> {
    const workspace = this.app.workspace;
    const existing = workspace.getLeavesOfType(OVERVIEW_VIEW_TYPE)[0];
    if (existing) {
      await workspace.revealLeaf(existing);
      return;
    }
    // Vault-wide navigation lives on the left; per-note context on the right.
    const leaf = workspace.getLeftLeaf(false);
    if (!leaf) {
      new Notice(t("overview.openFailed"));
      return;
    }
    await leaf.setViewState({ type: OVERVIEW_VIEW_TYPE, active: true });
    await workspace.revealLeaf(leaf);
  }

  /** Open a note in the main area and show the review panel for it. */
  private async openFileForReview(path: string): Promise<void> {
    const file = this.app.vault.getFileByPath(path);
    if (!file) {
      new Notice(t("overview.fileNotFound", { path }));
      return;
    }
    const workspace = this.app.workspace;
    // Reuse a tab that already shows the file; otherwise open a new one.
    const open = workspace.getLeavesOfType("markdown").find((leaf) => leaf.view instanceof MarkdownView && leaf.view.file === file);
    let leaf: WorkspaceLeaf;
    if (open) {
      leaf = open;
      await workspace.revealLeaf(leaf);
    } else {
      leaf = workspace.getLeaf("tab");
      await leaf.openFile(file);
    }
    workspace.setActiveLeaf(leaf, { focus: true });
    await this.openReviewPanel(leaf);
  }

  // ---------------------------------------------------------------- review panel

  private getActiveLeaf(): WorkspaceLeaf | null {
    return this.app.workspace.getActiveViewOfType(View)?.leaf ?? null;
  }

  private makeReviewView(leaf: WorkspaceLeaf): ReviewPanelView {
    const host: PanelHost = {
      app: this.app,
      getActiveFile: () => {
        const document = leaf.view.containerEl.ownerDocument;
        let activeLeaf = this.getActiveLeaf();
        if (
          !activeLeaf ||
          activeLeaf.view.containerEl.ownerDocument !== document ||
          !(activeLeaf.view instanceof FileView) ||
          !activeLeaf.view.file
        ) {
          const leaves = this.app.workspace.getLeavesOfType("markdown").filter((candidate) => candidate.view.containerEl.ownerDocument === document);
          const currentFile = leaf.view instanceof ReviewPanelView ? leaf.view.getCurrentFile() : null;
          activeLeaf =
            leaves.find((candidate) => candidate.view instanceof MarkdownView && candidate.view.file === currentFile) ?? leaves[0] ?? null;
        }
        const file = activeLeaf?.view instanceof FileView ? activeLeaf.view.file : null;
        return file && file.extension === "md" ? file : null;
      },
      getCurrentSource: (file) => {
        const editor = this.findEditorForFile(file, leaf);
        if (!editor) return null;
        const cm = (editor as EditorViewAccess).cm;
        return cm ? cm.state.doc.toString() : editor.getValue();
      },
      applyEdits: async (file, edits) => {
        await this.applyEditsToFile(file, edits, {}, leaf);
      },
      revealOffset: (file, offset, length, flash) => this.revealOffsetInEditor(file, offset, length, flash ?? false, leaf),
      isFileOpen: (file) =>
        this.app.workspace.getLeavesOfType("markdown").some(
          (candidate) =>
            candidate.view instanceof MarkdownView && candidate.view.file === file && candidate.view.containerEl.ownerDocument === leaf.view.containerEl.ownerDocument,
        ),
      confirmBeforeDelete: () => this.settings.confirmBeforeDelete,
      highlightChangedChars: () => this.settings.highlightChangedChars,
      localAuthorName: () => this.settings.localAuthorName,
      newStamp: () => this.newStamp(),
      resolveAll: async (file, action) => {
        await this.resolveAll(file, action, leaf);
      },
    };
    return new ReviewPanelView(leaf, host);
  }

  private newStamp() {
    return stamp(this.settings.localAuthorName, this.settings.dateStyle);
  }

  private async openReviewPanel(targetLeaf = this.getActiveLeaf()): Promise<void> {
    const workspace = this.app.workspace;
    const file = targetLeaf?.view instanceof FileView ? targetLeaf.view.file : null;
    const mainDocument = (workspace.rootSplit as typeof workspace.rootSplit & { containerEl: HTMLElement }).containerEl.ownerDocument;
    const document = targetLeaf?.view.containerEl.ownerDocument ?? mainDocument;
    const existing = workspace.getLeavesOfType(REVIEW_VIEW_TYPE).find((leaf) => leaf.view.containerEl.ownerDocument === document);
    if (existing) {
      if (file?.extension === "md" && existing.view instanceof ReviewPanelView) existing.view.onActiveFileChanged(file);
      await workspace.revealLeaf(existing);
      return;
    }
    // Pop-out windows have no sidebar: split beside the originating leaf.
    const leaf =
      targetLeaf && targetLeaf.getRoot() !== workspace.rootSplit && document !== mainDocument
        ? workspace.createLeafBySplit(targetLeaf, "vertical")
        : this.settings.panelLocation === "split"
          ? workspace.getLeaf("split", "vertical")
          : workspace.getRightLeaf(false);
    if (!leaf) {
      new Notice(t("overview.openFailed"));
      return;
    }
    await leaf.setViewState({ type: REVIEW_VIEW_TYPE, active: true });
    if (file?.extension === "md" && leaf.view instanceof ReviewPanelView) leaf.view.onActiveFileChanged(file);
    await workspace.revealLeaf(leaf);
  }

  private getReviewView(targetLeaf = this.getActiveLeaf()): ReviewPanelView | null {
    let fallback: ReviewPanelView | null = null;
    for (const leaf of this.app.workspace.getLeavesOfType(REVIEW_VIEW_TYPE)) {
      if (leaf.view instanceof ReviewPanelView) {
        if (leaf.view.containerEl.ownerDocument === targetLeaf?.view.containerEl.ownerDocument) return leaf.view;
        fallback ??= leaf.view;
      }
    }
    return fallback;
  }

  private handleInlineClick(offset: number): void {
    const leaf = this.getActiveLeaf();
    const file = leaf?.view instanceof FileView ? leaf.view.file : null;
    void (async () => {
      await this.openReviewPanel(leaf);
      const view = this.getReviewView(leaf);
      if (file && view) view.focusOffset(file, offset);
    })();
  }

  // ---------------------------------------------------------------- creating marks

  private authoringOptions() {
    return { stamp: this.newStamp(), highlightStamp: this.settings.highlightStamp };
  }

  private insertAuthoredMark(editor: Editor, kind: AuthoringKind, body?: string): void {
    if (editor.listSelections().length > 1) {
      new Notice(t("notice.multipleCursors"));
      return;
    }
    const cm = (editor as EditorViewAccess).cm;
    const source = cm ? cm.state.doc.toString() : editor.getValue();
    const from = editor.posToOffset(editor.getCursor("from"));
    const to = editor.posToOffset(editor.getCursor("to"));

    if (kind === "comment" && body === undefined) {
      new CommentModal(this.app, (text) => this.insertAuthoredMark(editor, kind, text)).open();
      return;
    }
    const built = buildAuthoring(parse(source), from, to, kind, { ...this.authoringOptions(), commentBody: body });
    if (!built.ok) {
      new Notice(t(`refusal.${built.refusal}`));
      return;
    }
    if (built.edits.length === 0) return;
    const cursor = built.cursor;
    // Insert and place the cursor in one dispatch, so Live Preview never sees the intermediate state.
    if (cm) {
      cm.dispatch({
        changes: built.edits.map((e) => ({ from: e.from, to: e.to, insert: e.insert })),
        selection: cursor === null ? undefined : { anchor: cursor },
        annotations: trackedBypass,
        scrollIntoView: true,
      });
    } else {
      editor.transaction({
        changes: built.edits.map((e) => ({ from: editor.offsetToPos(e.from), to: editor.offsetToPos(e.to), text: e.insert })),
        selection: cursor === null ? undefined : { from: editor.offsetToPos(cursor) },
      });
    }
  }

  // ---------------------------------------------------------------- actions at the cursor

  private cursorContext(editor: Editor): { source: string; parsed: ReturnType<typeof parse>; offset: number } | string {
    if (editor.listSelections().length > 1) return t("notice.multipleCursors");
    const cm = (editor as EditorViewAccess).cm;
    const source = cm ? cm.state.doc.toString() : editor.getValue();
    return { source, parsed: parse(source), offset: editor.posToOffset(editor.getCursor("head")) };
  }

  private async applyAtCursor(editor: Editor, file: TFile, action: CursorAction): Promise<void> {
    const ctx = this.cursorContext(editor);
    if (typeof ctx === "string") {
      new Notice(ctx);
      return;
    }
    const result = editsAtCursor(ctx.parsed, ctx.offset, action);
    if (!("edits" in result)) {
      new Notice(t(`miss.${result.none}`));
      return;
    }
    const edits = result.edits;
    if (edits.length === 0) return;
    // The cursor lands after the last edit's replacement, in post-edit offsets.
    const last = edits[edits.length - 1];
    const shift = edits.reduce((delta, e) => delta + e.insert.length - (e.to - e.from), 0);
    await this.applyEditsToFile(file, edits, { editor, cursorAfter: last.to + shift });
  }

  private jump(editor: Editor, what: "change" | "comment", direction: "next" | "previous"): void {
    const cm = (editor as EditorViewAccess).cm;
    const source = cm ? cm.state.doc.toString() : editor.getValue();
    const parsed = parse(source);
    const targets = what === "change" ? changeJumpTargets(parsed) : commentJumpTargets(parsed);
    const target = jumpTarget(targets, editor.posToOffset(editor.getCursor("head")), direction);
    if (target === null) {
      new Notice(t(what === "change" ? "miss.noChangesInNote" : "miss.noCommentsInNote"));
      return;
    }
    if (cm) {
      cm.dispatch({ selection: { anchor: target }, scrollIntoView: true });
    } else {
      const pos = editor.offsetToPos(target);
      editor.setCursor(pos);
      editor.scrollIntoView({ from: pos, to: pos }, true);
    }
  }

  private async resolveSelection(editor: Editor, file: TFile, action: Resolution): Promise<void> {
    const cm = (editor as EditorViewAccess).cm;
    const source = cm ? cm.state.doc.toString() : editor.getValue();
    const selection = editor.listSelections();
    const from = Math.min(...selection.map((s) => editor.posToOffset(s.anchor)));
    const to = Math.max(...selection.map((s) => editor.posToOffset(s.head)));
    if (from === to) {
      new Notice(t("miss.noChangeInSelection"));
      return;
    }
    const edits = resolveAllEdits(parse(source), action, [from, to]);
    if (edits.length === 0) {
      new Notice(t("miss.noChangeInSelection"));
      return;
    }
    await this.applyEditsToFile(file, edits, { editor });
  }

  // ---- accept / reject all ----

  private async resolveAll(file: TFile, action: Resolution, targetLeaf = this.getActiveLeaf()): Promise<void> {
    // Read fresh: the panel's render-time source can lag behind the editor.
    const editor = this.findEditorForFile(file, targetLeaf);
    const cm = editor ? (editor as EditorViewAccess).cm : undefined;
    const source = cm ? cm.state.doc.toString() : editor ? editor.getValue() : await this.app.vault.read(file);
    const parsed = parse(source);
    const edits = resolveAllEdits(parsed, action);
    if (edits.length === 0) {
      new Notice(t("resolve.nothing", { action: t(`resolve.${action}`) }));
      return;
    }
    // Threads that go with their changes, for the confirmation message.
    const hosted = new Set(parsed.threads.filter((th) => th.hostChange !== null).map((th) => th.comments[0]));
    const verb = t(`resolve.${action}`);
    let message = t("resolve.question", { Verb: verb, changes: t(edits.length === 1 ? "count.oneChange" : "count.manyChanges", { n: edits.length }), name: file.basename });
    if (hosted.size > 0) message += t("resolve.withThreads", { threads: hosted.size });
    const confirmed = await new Promise<boolean>((resolve) => {
      new ConfirmActionModal(this.app, t(`resolve.${action}All.title`), message, t("resolve.button", { Verb: verb, n: edits.length }), resolve).open();
    });
    if (!confirmed) return;
    await this.applyEditsToFile(file, edits, { editor: editor ?? undefined, expectedSource: source, requireAll: true }, targetLeaf);
  }

  private async runFinalize(file: TFile): Promise<void> {
    const source = await this.app.vault.cachedRead(file);
    const parsed = parse(source);
    if (parsed.all.length === 0) {
      new Notice(t("finalize.nothing"));
      return;
    }
    new FinalizeModal(this.app, file, source, { ...this.settings.finalize }, async (edits) => {
      await this.applyEditsToFile(file, edits, { expectedSource: source, requireAll: true });
    }).open();
  }

  // ---------------------------------------------------------------- writing back

  /**
   * Apply edits to a file. An open editor gets them as a CodeMirror
   * transaction, so they join the user's undo stack; otherwise the file is
   * rewritten atomically through the vault.
   */
  private async applyEditsToFile(file: TFile, edits: SourceEdit[], options: ApplyEditsOptions, targetLeaf = this.getActiveLeaf()): Promise<boolean> {
    if (edits.length === 0) return true;
    const editor = options.editor ?? this.findEditorForFile(file, targetLeaf);
    // `editor.cm` is undocumented but stable across Obsidian releases.
    const cm = editor ? (editor as EditorViewAccess).cm : undefined;
    const currentSource = cm ? cm.state.doc.toString() : editor ? editor.getValue() : null;

    // Rebase against the current text so stale offsets can never corrupt unrelated text.
    if (currentSource !== null) {
      const prepared = this.prepareEdits(currentSource, edits, options);
      if (!prepared.ok) {
        this.showEditFailure(prepared.reason, options);
        return false;
      }
      this.showDroppedEdits(prepared.dropped);

      if (cm) {
        cm.dispatch({
          changes: prepared.edits.map((e) => ({ from: e.from, to: e.to, insert: e.insert })),
          selection: options.cursorAfter !== undefined ? { anchor: options.cursorAfter } : undefined,
          annotations: [isolateHistory.of("full"), trackedBypass],
        });
        this.afterWrite(file, cm.state.doc.toString());
        return true;
      }
      if (editor) {
        const next = applyEdits(currentSource, prepared.edits);
        editor.setValue(next);
        this.afterWrite(file, next);
        return true;
      }
    }

    let outcome: "failed" | "applied" = "failed";
    let dropped = edits.length;
    let reason: EditFailureReason = "moved";
    const next = await this.app.vault.process(file, (latest) => {
      const result = this.prepareEdits(latest, edits, options);
      if (!result.ok) {
        dropped = result.dropped;
        reason = result.reason;
        return latest;
      }
      const updated = applyEdits(latest, result.edits);
      outcome = "applied";
      dropped = result.dropped;
      return updated;
    });
    if (outcome === "failed") {
      this.showEditFailure(reason, options);
      return false;
    }
    this.showDroppedEdits(dropped);
    new Notice(t("apply.outsideEditor"));
    this.afterWrite(file, next);
    return true;
  }

  private afterWrite(file: TFile, source: string): void {
    this.app.workspace.getLeavesOfType(REVIEW_VIEW_TYPE).forEach((leaf) => {
      if (leaf.view instanceof ReviewPanelView) leaf.view.refreshFromSource(file, source);
    });
    void this.index.refreshFile(file, source);
  }

  private prepareEdits(currentSource: string, edits: SourceEdit[], options: ApplyEditsOptions): PreparedEdits {
    if (options.expectedSource !== undefined && currentSource !== options.expectedSource) {
      return { ok: false, reason: "stale", dropped: edits.length };
    }
    const { edits: rebased, dropped } = rebaseEdits(currentSource, edits);
    if (rebased.length === 0 || (options.requireAll && dropped > 0)) {
      return { ok: false, reason: "moved", dropped };
    }
    return { ok: true, edits: rebased, dropped };
  }

  private showEditFailure(reason: EditFailureReason, options: ApplyEditsOptions): void {
    if (reason === "stale") new Notice(t("apply.stale"));
    else if (options.requireAll) new Notice(t("apply.movedAll"));
    else new Notice(t("apply.movedSome"));
  }

  private showDroppedEdits(dropped: number): void {
    if (dropped > 0) new Notice(t("apply.skipped", { n: dropped }));
  }

  private findEditorForFile(file: TFile, targetLeaf = this.getActiveLeaf()): Editor | null {
    // With the file open in several panes, the one the user is in is the right target.
    const active = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (active && active.file === file && active.containerEl.ownerDocument === targetLeaf?.view.containerEl.ownerDocument) {
      return active.editor;
    }
    let fallback: Editor | null = null;
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (view instanceof MarkdownView && view.file === file) {
        if (view.containerEl.ownerDocument === targetLeaf?.view.containerEl.ownerDocument) return view.editor;
        fallback ??= view.editor;
      }
    }
    return fallback;
  }

  // ---------------------------------------------------------------- reveal

  private revealOffsetInEditor(file: TFile, offset: number, length: number, flash: boolean, targetLeaf = this.getActiveLeaf()): void {
    const editor = this.findEditorForFile(file, targetLeaf);
    if (!editor) {
      void this.app.workspace.openLinkText(file.path, "", false).then(() => {
        const found = this.findEditorForFile(file, targetLeaf);
        if (found) this.scrollEditor(found, offset, length, flash);
      });
      return;
    }
    this.scrollEditor(editor, offset, length, flash);
  }

  private scrollEditor(editor: Editor, offset: number, length: number, flash: boolean): void {
    // The selection is left alone on purpose: a cursor inside a mark makes
    // Obsidian unrender it, which would hide the chip we want to flash.
    const cm = (editor as EditorViewAccess).cm;
    if (cm) {
      cm.dispatch({ effects: EditorView.scrollIntoView(offset, { y: "center" }) });
      if (flash) this.flashAt(cm, offset, length);
      return;
    }
    const from = editor.offsetToPos(offset);
    const to = editor.offsetToPos(offset + length);
    editor.scrollIntoView({ from, to }, true);
  }

  /** Flash the chip (or the change) inside the revealed range. */
  private flashAt(cm: EditorView, offset: number, length: number): void {
    // CM6 renders decorations lazily; wait a frame so the element exists.
    window.requestAnimationFrame(() => {
      const candidates = cm.dom.querySelectorAll<HTMLElement>("[data-mwr-offset]");
      let target: HTMLElement | null = null;
      for (const c of Array.from(candidates)) {
        const at = Number(c.getAttribute("data-mwr-offset"));
        if (at >= offset && at <= offset + length && (target === null || c.classList.contains("mwr-chip"))) target = c;
      }
      if (!target) return;
      target.removeClass("mwr-card-flash");
      void target.offsetWidth;
      target.addClass("mwr-card-flash");
      window.setTimeout(() => target.removeClass("mwr-card-flash"), 1500);
    });
  }
}

interface ApplyEditsOptions {
  /** Refuse to apply if the text changed since the action was prepared. */
  expectedSource?: string;
  /** Refuse partial success if any edit cannot be placed. */
  requireAll?: boolean;
  /** Editor to apply through; defaults to the first pane showing the file. */
  editor?: Editor;
  /** Where the cursor goes afterwards, in post-edit offsets. */
  cursorAfter?: number;
}

type EditFailureReason = "stale" | "moved";

type PreparedEdits = { ok: true; edits: SourceEdit[]; dropped: number } | { ok: false; reason: EditFailureReason; dropped: number };
