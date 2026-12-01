// Settings: the persisted shape, its defaults, and the settings tab.
//
// The tab uses Obsidian's declarative settings API (1.13+): every control is
// described once, in the current language, and Obsidian renders it.
//
// Adapted from obsidian-track-changes (MIT).

import { PluginSettingTab, debounce, getLanguage, type App, type Debouncer, type SettingDefinitionItem } from "obsidian";

import type Md2WordReviewPlugin from "./main.ts";
import { DEFAULT_FINALIZE, type FinalizeOptions } from "./core/actions.ts";
import {
  DEFAULT_MARK_COLORS,
  DEFAULT_MARK_INTENSITY,
  EMPTY_MARK_COLORS,
  MAX_MARK_INTENSITY,
  MIN_MARK_INTENSITY,
  type MarkColorKey,
  type MarkColors,
} from "./core/colors.ts";
import type { DateStyle } from "./core/writer.ts";
import type { PreviewMode } from "./preview-mode.ts";
import { languageFromTag, setLanguage, t, type Language, type StringKey } from "./i18n/t.ts";

export type PanelLocation = "sidebar" | "split";

export interface PluginSettings {
  /** Written as the author of every mark the plugin creates. */
  localAuthorName: string;
  dateStyle: DateStyle;
  language: "auto" | Language;
  readingShowComments: boolean;
  readingMode: PreviewMode;
  /** The preview a freshly opened note starts in; each note remembers its own after a switch. */
  previewMode: PreviewMode;
  /** Show the preview-mode and track-changes buttons in the title and status bars. */
  showViewButtons: boolean;
  /** When on, ordinary edits become tracked changes. */
  trackChanges: boolean;
  /** Repair edits that would cut through a tag when tracking is off. */
  correctionMode: boolean;
  /** Copy marked text as its accepted reading instead of with tags. */
  cleanCopyOnCopy: boolean;
  /** Show the diff and comment gutters in the editor. */
  showGutters: boolean;
  /** Show a change's tags while the cursor is on it. Off keeps the note looking the way it will read. */
  revealChangeMarkupAtCursor: boolean;
  revealCommentMarkup: boolean;
  clickMarksToOpenPanel: boolean;
  confirmBeforeDelete: boolean;
  highlightChangedChars: boolean;
  /** Put author and date on highlights. Pandoc only exports attribute-less highlights as Word highlights. */
  highlightStamp: boolean;
  panelLocation: PanelLocation;
  showPendingStatusBar: boolean;
  /** One folder path per line; left out of the vault-wide counts. */
  excludeFolders: string;
  colors: MarkColors;
  markIntensity: number;
  finalize: FinalizeOptions;
}

export const DEFAULT_SETTINGS: PluginSettings = {
  localAuthorName: "",
  dateStyle: "date",
  language: "auto",
  readingShowComments: true,
  readingMode: "accept",
  previewMode: "accept",
  showViewButtons: true,
  trackChanges: false,
  correctionMode: true,
  cleanCopyOnCopy: true,
  showGutters: true,
  revealChangeMarkupAtCursor: false,
  revealCommentMarkup: false,
  clickMarksToOpenPanel: false,
  confirmBeforeDelete: true,
  highlightChangedChars: true,
  highlightStamp: false,
  panelLocation: "sidebar",
  showPendingStatusBar: true,
  excludeFolders: "",
  colors: { ...EMPTY_MARK_COLORS },
  markIntensity: DEFAULT_MARK_INTENSITY,
  finalize: { ...DEFAULT_FINALIZE },
};

const FINALIZE_PREFIX = "finalize.";
const COLORS_PREFIX = "colors.";

const COLOR_ROWS: ReadonlyArray<{ key: MarkColorKey; nameKey: StringKey }> = [
  { key: "addition", nameKey: "settings.colour.addition" },
  { key: "deletion", nameKey: "settings.colour.deletion" },
  { key: "highlight", nameKey: "settings.colour.highlight" },
  { key: "aiTextStart", nameKey: "settings.colour.aiTextStart" },
  { key: "aiTextEnd", nameKey: "settings.colour.aiTextEnd" },
  { key: "commentYou", nameKey: "settings.colour.commentYou" },
  { key: "commentAi", nameKey: "settings.colour.commentOthers" },
];

export class ReviewSettingsTab extends PluginSettingTab {
  plugin: Md2WordReviewPlugin;

  constructor(app: App, plugin: Md2WordReviewPlugin) {
    super(app, plugin);
    this.plugin = plugin;
    // Keep the in-memory name fresh on every keystroke; debounce the disk
    // write and the repaint so typing a name does not thrash the interface.
    this.persistName = debounce(
      async () => {
        await this.plugin.saveSettings();
        this.plugin.refreshAfterSettingsChange();
      },
      500,
      true,
    );
  }

  private persistName: Debouncer<[], Promise<void>>;

  getSettingDefinitions(): SettingDefinitionItem[] {
    const options = (pairs: Record<string, string>): Record<string, string> => pairs;
    return [
      {
        type: "group",
        heading: t("settings.identity"),
        items: [
          {
            name: t("settings.yourName"),
            desc: t("settings.yourNameDesc", { you: t("tooltip.you") }),
            control: { type: "text", key: "localAuthorName", placeholder: t("tooltip.you") },
          },
          {
            name: t("settings.dateStyle"),
            desc: t("settings.dateStyleDesc"),
            control: {
              type: "dropdown",
              key: "dateStyle",
              options: options({ date: t("settings.dateStyle.date"), datetime: t("settings.dateStyle.datetime") }),
            },
          },
          {
            name: t("settings.language"),
            desc: t("settings.languageDesc"),
            control: {
              type: "dropdown",
              key: "language",
              options: options({
                auto: t("settings.language.auto"),
                "zh-CN": "简体中文",
                en: "English",
              }),
            },
          },
        ],
      },
      {
        type: "group",
        heading: t("settings.display"),
        items: [
          {
            name: t("settings.readingMode"),
            desc: t("settings.readingModeDesc"),
            control: {
              type: "dropdown",
              key: "readingMode",
              options: options({
                accept: t("settings.readingMode.accept"),
                all: t("settings.readingMode.all"),
                reject: t("settings.readingMode.reject"),
              }),
            },
          },
          {
            name: t("settings.previewMode"),
            desc: t("settings.previewModeDesc"),
            control: {
              type: "dropdown",
              key: "previewMode",
              options: options({
                all: t("settings.readingMode.all"),
                accept: t("settings.readingMode.accept"),
                reject: t("settings.readingMode.reject"),
              }),
            },
          },
          {
            name: t("settings.showViewButtons"),
            desc: t("settings.showViewButtonsDesc"),
            control: { type: "toggle", key: "showViewButtons" },
          },
          {
            name: t("settings.trackChanges"),
            desc: t("settings.trackChangesDesc"),
            control: { type: "toggle", key: "trackChanges" },
          },
          {
            name: t("settings.correctionMode"),
            desc: t("settings.correctionModeDesc"),
            control: { type: "toggle", key: "correctionMode" },
          },
          {
            name: t("settings.cleanCopy"),
            desc: t("settings.cleanCopyDesc"),
            control: { type: "toggle", key: "cleanCopyOnCopy" },
          },
          {
            name: t("settings.showGutters"),
            desc: t("settings.showGuttersDesc"),
            control: { type: "toggle", key: "showGutters" },
          },
          {
            name: t("settings.readingShowComments"),
            desc: t("settings.readingShowCommentsDesc"),
            control: { type: "toggle", key: "readingShowComments" },
          },
          {
            name: t("settings.revealAtCursor"),
            desc: t("settings.revealAtCursorDesc"),
            control: { type: "toggle", key: "revealChangeMarkupAtCursor" },
          },
          {
            name: t("settings.revealComments"),
            desc: t("settings.revealCommentsDesc"),
            control: { type: "toggle", key: "revealCommentMarkup" },
          },
          {
            name: t("settings.clickToOpenPanel"),
            desc: t("settings.clickToOpenPanelDesc"),
            control: { type: "toggle", key: "clickMarksToOpenPanel" },
          },
          {
            name: t("settings.highlightChangedChars"),
            desc: t("settings.highlightChangedCharsDesc"),
            control: { type: "toggle", key: "highlightChangedChars" },
          },
          {
            name: t("settings.highlightStamp"),
            desc: t("settings.highlightStampDesc"),
            control: { type: "toggle", key: "highlightStamp" },
          },
          {
            name: t("settings.panelLocation"),
            control: {
              type: "dropdown",
              key: "panelLocation",
              options: options({ sidebar: t("settings.panelLocation.sidebar"), split: t("settings.panelLocation.split") }),
            },
          },
        ],
      },
      {
        type: "group",
        heading: t("settings.behaviour"),
        items: [
          {
            name: t("settings.confirmDelete"),
            desc: t("settings.confirmDeleteDesc"),
            control: { type: "toggle", key: "confirmBeforeDelete" },
          },
          {
            name: t("settings.statusBar"),
            desc: t("settings.statusBarDesc"),
            control: { type: "toggle", key: "showPendingStatusBar" },
          },
          {
            name: t("settings.excludedFolders"),
            desc: t("settings.excludedFoldersDesc"),
            control: { type: "textarea", key: "excludeFolders" },
          },
        ],
      },
      {
        type: "page",
        name: t("settings.colours"),
        desc: t("settings.coloursDesc"),
        items: [
          {
            name: t("settings.intensity"),
            desc: t("settings.intensityDesc"),
            control: {
              type: "slider",
              key: "markIntensity",
              min: MIN_MARK_INTENSITY,
              max: MAX_MARK_INTENSITY,
              step: 25,
              displayFormat: (v) => `${v}%`,
            },
          },
          ...COLOR_ROWS.map((r) => ({
            name: t(r.nameKey),
            control: { type: "color" as const, key: COLORS_PREFIX + r.key },
          })),
          {
            name: t("settings.resetColours"),
            desc: t("settings.resetColoursDesc"),
            action: () => void this.resetColours(),
          },
        ],
      },
      {
        type: "page",
        name: t("settings.finalize"),
        desc: t("settings.finalizeDesc"),
        items: (["additions", "deletions", "substitutions"] as const).map((kind) => ({
          name: t(`settings.finalize.${kind}`),
          control: {
            type: "dropdown",
            key: FINALIZE_PREFIX + kind,
            options: options({ accept: t("resolve.accept"), reject: t("resolve.reject") }),
          },
        })),
      },
    ];
  }

  getControlValue(key: string): unknown {
    if (key.startsWith(COLORS_PREFIX)) {
      const k = key.slice(COLORS_PREFIX.length) as MarkColorKey;
      return this.plugin.settings.colors[k] || DEFAULT_MARK_COLORS[k];
    }
    if (key.startsWith(FINALIZE_PREFIX)) {
      return (this.plugin.settings.finalize as unknown as Record<string, unknown>)[key.slice(FINALIZE_PREFIX.length)];
    }
    return (this.plugin.settings as unknown as Record<string, unknown>)[key];
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    const s = this.plugin.settings;
    if (key.startsWith(COLORS_PREFIX)) {
      const k = key.slice(COLORS_PREFIX.length) as MarkColorKey;
      const hex = String(value).toLowerCase();
      s.colors[k] = hex === DEFAULT_MARK_COLORS[k] ? "" : hex;
      await this.plugin.saveSettings();
      this.plugin.applyColours();
      return;
    }
    if (key.startsWith(FINALIZE_PREFIX)) {
      (s.finalize as unknown as Record<string, unknown>)[key.slice(FINALIZE_PREFIX.length)] = value;
      await this.plugin.saveSettings();
      return;
    }

    (s as unknown as Record<string, unknown>)[key] = value;

    switch (key) {
      case "localAuthorName":
        s.localAuthorName = String(value).trim();
        this.persistName();
        return;
      case "language":
        setLanguage(s.language === "auto" ? languageFromTag(getLanguage()) : s.language);
        await this.plugin.saveSettings();
        this.plugin.renameCommands();
        this.update();
        return;
      case "readingMode":
      case "readingShowComments":
        await this.plugin.saveSettings();
        this.plugin.rerenderReadingViews();
        return;
      case "highlightChangedChars":
      case "revealChangeMarkupAtCursor":
      case "revealCommentMarkup":
        await this.plugin.saveSettings();
        this.plugin.refreshDecorations();
        return;
      case "excludeFolders":
        await this.plugin.saveSettings();
        this.plugin.applyExcludedFolders();
        return;
      case "markIntensity":
        await this.plugin.saveSettings();
        this.plugin.applyColours();
        return;
      case "showPendingStatusBar":
        await this.plugin.saveSettings();
        this.plugin.updateStatusBar();
        return;
      default:
        await this.plugin.saveSettings();
    }
  }

  private async resetColours(): Promise<void> {
    this.plugin.settings.colors = { ...EMPTY_MARK_COLORS };
    this.plugin.settings.markIntensity = DEFAULT_MARK_INTENSITY;
    await this.plugin.saveSettings();
    this.plugin.applyColours();
    this.update();
  }
}

