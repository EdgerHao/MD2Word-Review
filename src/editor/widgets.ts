// Widgets drawn inline in the editor: the comment chip and the arrow between
// the two halves of a replacement.
// Adapted from obsidian-track-changes (MIT).

import { WidgetType } from "@codemirror/view";
import { setIcon } from "obsidian";
import { t } from "../i18n/t.ts";
import { authorHueIndex } from "../core/authors.ts";

/** Shorten a name for the chip: at most `max` characters, with an ellipsis. */
export function abbreviate(name: string, max = 12): string {
  return name.length > max ? name.slice(0, max - 1) + "…" : name;
}

/** A chip standing in for a comment thread; opens the panel when clicked. */
export class CommentChipWidget extends WidgetType {
  /** 1-based number of the thread, matching its card in the panel. */
  readonly index: number;
  /** Messages in the thread. */
  readonly count: number;
  /** The first author, or null for the local user. */
  readonly authorName: string | null;
  /** Source offset the card is keyed by (the thread's `from`). */
  readonly offset: number;
  readonly tooltip: string;
  readonly onClick: (offset: number) => void;

  constructor(index: number, count: number, authorName: string | null, offset: number, tooltip: string, onClick: (offset: number) => void) {
    super();
    this.index = index;
    this.count = count;
    this.authorName = authorName;
    this.offset = offset;
    this.tooltip = tooltip;
    this.onClick = onClick;
  }

  eq(other: CommentChipWidget): boolean {
    return (
      other instanceof CommentChipWidget &&
      other.index === this.index &&
      other.count === this.count &&
      other.authorName === this.authorName &&
      other.offset === this.offset &&
      other.tooltip === this.tooltip
    );
  }

  toDOM(): HTMLElement {
    const chip = createSpan({ cls: "mwr-chip" });
    chip.setAttr("data-mwr-offset", String(this.offset));
    if (this.authorName) chip.setAttr("data-mwr-hue", String(authorHueIndex(this.authorName)));
    chip.setAttr("role", "button");
    chip.setAttr("aria-label", t("chip.openThread", { n: this.index }));
    chip.setAttr("title", this.tooltip);

    const icon = chip.createSpan({ cls: "mwr-chip-icon" });
    if (this.authorName) {
      icon.setText(abbreviate(this.authorName));
    } else {
      setIcon(icon, "message-square");
    }
    if (this.count > 1) {
      chip.createSpan({ cls: "mwr-chip-badge", text: String(this.count) });
    }

    // Chips always open the panel — there is no prose under them for a cursor.
    chip.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onClick(this.offset);
    });
    return chip;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

/** The arrow between the old and the new text of a replacement; opens the panel. */
export class ArrowWidget extends WidgetType {
  readonly offset: number;
  readonly onClick: (offset: number) => void;

  constructor(offset: number, onClick: (offset: number) => void) {
    super();
    this.offset = offset;
    this.onClick = onClick;
  }

  eq(other: ArrowWidget): boolean {
    return other instanceof ArrowWidget && other.offset === this.offset;
  }

  toDOM(): HTMLElement {
    const span = createSpan({ cls: "mwr-arrow" });
    span.setText("→");
    span.setAttr("data-mwr-offset", String(this.offset));
    span.setAttr("role", "button");
    span.setAttr("aria-label", t("chip.openChange"));
    span.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onClick(this.offset);
    });
    return span;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

/** A small marker for an empty insertion the cursor is not in, so it does not vanish entirely. */
export class EmptyMarkWidget extends WidgetType {
  readonly kind: "addition" | "insertion";
  readonly offset: number;

  constructor(kind: "addition" | "insertion", offset: number) {
    super();
    this.kind = kind;
    this.offset = offset;
  }

  eq(other: EmptyMarkWidget): boolean {
    return other instanceof EmptyMarkWidget && other.offset === this.offset && other.kind === this.kind;
  }

  toDOM(): HTMLElement {
    const span = createSpan({ cls: "mwr-empty-mark" });
    span.setAttr("data-mwr-offset", String(this.offset));
    return span;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

/** Read the offset recorded on an inline element by the decorations. */
export function offsetOf(target: EventTarget | null): number | null {
  const el = target as HTMLElement | null;
  const holder = el && typeof el.closest === "function" ? el.closest("[data-mwr-offset]") : null;
  if (!holder) return null;
  const offset = Number(holder.getAttribute("data-mwr-offset"));
  return Number.isNaN(offset) ? null : offset;
}

