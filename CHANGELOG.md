# Changelog

All notable changes to MD2Word-Review are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project follows
[SemVer](https://semver.org/).

## 0.3.0 — 2026-12-01

A small consistency fix on top of 0.2.0: tracked-changes mode is now a
per-note choice, matching the three-state preview.

### Changed

- Changed: toggling tracked-changes mode affects only the note in the active editor. Each note remembers its own on/off state while the vault is open; notes never toggled follow the "track changes while typing" default in settings. The status-bar button follows the active note.

**Note**: the PRD's M3 (CriticMarkup migration, Word import/export, Lua
filter, lint/repair, metadata editing) is *not* part of this release.

## 0.2.0 — 2026-12-01

Milestone M2: the Commentator-style editing experience — three previews,
tracked typing, tag-safe editing, gutters, clipboard tools and a vault-wide
all-marks view.

### Added

- Added: three-state preview (Show all / Accepted / Rejected) with per-note memory, a status-bar and title-bar button, and commands to cycle or set a mode directly.
- Added: tracked-changes typing mode — typing, backspace and paste become insertions, deletions and replacements; typing inside your own insertion extends it without nesting. Toggle via setting, command or status-bar button.
- Added: correction mode keeps a deletion from cutting through a mark's tag when tracking is off.
- Added: diff gutter marks changed lines by kind on the left; a comment gutter marks commented lines on the right. Both can be turned off.
- Added: clipboard diff — replace a selection with the clipboard text as a character-level deletion + insertion; save a clean copy (all changes accepted); copy marked text without its tags.
- Added: an all-marks overview listing every mark in the vault, filterable by type, author and text, with batch accept/reject by selected file.
- Added: comments written by others can no longer be edited in place; they stay replyable.

## 0.1.1 — 2026-12-01

### Fixed

- Fixed: a comment spanning several paragraphs, list items or table rows no longer breaks the layout in Reading view — paragraphs stay whole, punctuation stays on its line, and list items are no longer nested inside one another.
- Fixed: the tint over a commented table cell is now drawn on the cell itself, so it stays visible over the table's own background.
- Fixed: Live Preview now shows revisions and comments inside tables — insertions are tinted, deletions hidden, comments shown as icons with hover text; the comment body no longer leaks into the reading text.
- Fixed: comment threads with replies are no longer left behind by *Finalize for publish*; a comment attached to a change now disappears in *Accept all* just as it does when that change is accepted on its own.
- Fixed: the pending count and status bar stay correct after undoing a plugin edit, even when the restored text matches the saved file and Obsidian fires no save event.
- Fixed: the label for your own marks is now localised with the rest of the interface instead of always reading "You".

### Added

- Added: DOM regression tests for Reading view and Live Preview, covering cross-block comments, tables, nested threads, damaged marks, and both languages.

## 0.1.0 — 2026-11-29

First test release. Milestone M1 of the [PRD](docs/PRD.md): mark, see, resolve,
and export to Word.

### Added

- Added: six marks written as inline HTML that Pandoc exports as native Word revisions and comments — insertion, deletion, replacement, highlight, comment, AI-written text.
- Added: commands and a *Review* context-menu group to create every mark; a comment is typed into a dialog.
- Added: Live Preview shows insertions, deletions, replacements (old → new, with the changed characters emphasised), highlights, AI-written text and comment chips the way Word does; the arrow keys skip the tags that are hidden from view.
- Added: reading view shows the note as it reads once every change is accepted, with comments as hover icons; it can also show everything, or the note as if rejected.
- Added: a review panel with one card per change, comment thread and highlight — accept, reject, comment on a change, reply, edit a comment, delete a message or a thread, and jump to the text.
- Added: accept or reject at the cursor, inside a selection, or across the whole note; *Finalize for publish* resolves everything left in one undoable step.
- Added: a vault-wide *Pending changes* overview and a status-bar count, with a setting for folders to skip.
- Added: jump to the previous or next change and comment.
- Added: Chinese and English interface, following Obsidian's language by default; per-author colours and colour overrides.
- Added: [SKILL.md](docs/SKILL.md), the mark format written for AI assistants that should revise a note as tracked changes.

### Known limits

- Paragraph marks are not tracked, a limit of Pandoc: a whole inserted paragraph leaves an empty paragraph in Word after *Reject All*.
- Highlights export as plain yellow Word highlights without an author.
- The AI-written-text mark exports as plain text.
- Marks in CriticMarkup (the syntax of Commentator and Track Changes) are not read yet; converting such notes is planned for 0.3.0.
