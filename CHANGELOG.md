# Changelog

All notable changes to MD2Word-Review are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project follows
[SemVer](https://semver.org/).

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
