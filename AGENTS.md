# AGENTS.md

Guidance for AI agents (and people) working on this repository. For the product
side — what the plugin does and why — read `docs/PRD.md` first; for the markup
itself read `docs/SKILL.md`.

## What this is

An Obsidian plugin. Marks are inline HTML spans that Pandoc's docx writer turns
into native Word revisions and comments:

```
<span class="insertion" author="A" date="D">text</span>
<span class="deletion"  author="A" date="D">text</span>
<span class="mark">text</span>
<span class="aitext" author="A" date="D">text</span>
<span class="comment-start" id="N" author="A" date="D">body</span>text<span class="comment-end" id="N"></span>
```

A replacement is a deletion element immediately followed by an insertion element
of the same author. It is not a construct of its own: Word and Pandoc both
represent a replacement this way.

## Commands

```sh
npm ci
npm run typecheck     # tsc --noEmit
npm run lint          # eslint
npm test              # plain Node test scripts, no framework; pass a name to run one file
npm run build         # typecheck + minified production bundle -> main.js
npm run build:dev     # readable bundle with inline sourcemaps and debug hooks
npm run perf          # timings on a thesis-sized document (~225k characters, 960 marks); reports, asserts nothing
```

The tests import the TypeScript sources directly (Node ≥ 22.6 strips types).
`test/preload.mjs` maps the `obsidian` import to `test/stubs/obsidian.ts`, so pure
modules can load in Node; anything that needs the real Obsidian runtime — panels,
modals, CodeMirror decorations on screen — is verified by loading the plugin in
Obsidian, not by the test suite. `test/actions.test.mjs` runs a real Pandoc when
one is on `PATH` or `PANDOC` is set, and skips that part otherwise.

Add a test file as `test/<topic>.test.mjs`; it is picked up by `test/run.mjs`.
Test files are plain JavaScript — no type annotations.

**Debug hooks.** Code guarded by `__MWR_DEV` exists only in development builds;
esbuild replaces the flag with `false` for releases and drops the code. Never
declare `__MWR_DEV` inside a module — a declaration in scope stops esbuild from
replacing it. The ambient declaration lives in `src/env.d.ts`.

**Loading a development build in Obsidian.** Copy `main.js`, `manifest.json`,
`styles.css` to `<vault>/.obsidian/plugins/md2word-review/` and reload the
plugin. In a development build `window.__mwrDev` exposes the plugin instance, the
CodeMirror classes and a few core functions for experiments from the console.

## Architecture

```
src/core/       pure logic, no Obsidian imports — everything here is unit-tested
  model.ts        node forest: all / topLevel / changes / comments / threads
  parser.ts       RVM (HTML spans) and Pandoc bracketed spans -> the model
  writer.ts       builds canonical markup: escaping, tags, timestamps, ids
  edits.ts        SourceEdit + rebase (the safety net for every write)
  actions.ts      one rendering engine behind accept / reject / finalize / clean copy
  authoring.ts    creating marks, with the guards that keep markup valid
  cursor.ts       actions bound to the cursor
  pending.ts      per-file pending counts
src/editor/     CodeMirror 6 layer
  decorations.ts  what the editor shows; which tags are hidden
  widgets.ts      the comment chip and the replacement arrow
  cursor-skip.ts  keeps the cursor out of hidden tags
  augment.ts      polish for the widgets Obsidian draws itself
src/reading.ts  reading-mode post-processor (planning helpers in src/reading-plan.ts)
src/panel/      review panel, pending overview, dialogs
src/settings.ts settings model and tab
src/vault/      vault-wide index
src/i18n/       Chinese and English strings
src/main.ts     plugin entry point
```

### Data flow: parse → edit → rebase → apply

- `parse(source)` returns marks with source offsets. Top-level marks never overlap.
- Every user action returns `SourceEdit`s, each with `expected` (the text that must
  be at its range) and optionally `before` (the text right ahead of it).
- Before anything is written, `rebaseEdits` checks every edit against the current
  text. An edit whose anchors no longer match is relocated only when a `before`
  anchor matches exactly once nearby; otherwise it is dropped. **Never apply stale
  offsets.** When you add an edit, set `expected` (and `before` for insertions).
- Edits are applied as a CodeMirror transaction when the file is open, so they join
  the user's undo stack.

### Rules that are easy to get wrong

- **Never mark a reply as handled on its own.** In the model a thread's comments all
  have the same range; the reply is a sibling of its root, never a child.
- **A thread is "hosted" by a change** when it sits inside one or is wrapped exactly
  around one. Resolving that change takes the thread with it. A highlight that
  covers exactly a thread's range is that thread's **anchor** and goes when the
  thread is deleted — never when a change is resolved.
- **In the editor, hiding a tag is a mark decoration, not a replace decoration.**
  Obsidian replaces an inline span it is not touching with a widget of its own; a
  replace decoration over part of that range throws. A mark inside a replaced range
  is simply not drawn, so the same mark is harmless there.
- **A zero-width widget on the boundary of a replaced range needs a non-negative
  `side`.** With a negative side CodeMirror counts every range active at the
  position against it and drops the widget. The comment chip and the arrow are
  placed this way. The arrow sits on a replacement's junction, so the hidden middle
  segment is split at the junction — otherwise the arrow is hidden with it.
- **Highlights and AI-text marks are always collapsed in Live Preview**; only changes
  and comments can be revealed at the cursor.
- **Obsidian's `addClass` takes one class name per call** (`el.addClass("a", "b")`).
  A string with a space throws and the view fails to open.
- **In reading mode, match rendered elements to marks by order, not by class alone.**
  A comment renders as two elements (`comment-start`, `comment-end`), a replacement
  as two (`deletion`, then `insertion`). Comments on one range open in order and
  close in reverse order — match their ends with a stack.

### i18n

User-facing strings live in `src/i18n/en.ts` (which is also the type of every key)
and `src/i18n/zh-CN.ts`; a missing Chinese key fails to compile. Fetch with
`t("key", { n: 3 })`. Count phrases go through `count("Change" | "Comment" |
"Highlight" | "File", n)`. `test/i18n.test.mjs` checks that both tables are complete
and that the keys the code assembles at run time resolve. Never leave an empty
string as a placeholder — add the key properly or drop it.

### Settings

Keys are persisted as they are. When renaming one, migrate it in `loadSettings()`.
Enumerations are coerced on load so a hand-edited value cannot leak downstream.

## Export and the Pandoc side

Plain marks export without any filter. An optional export filter
(`pandoc/md2word-review.lua`) is planned as an enhancement — for marks with
attributes Pandoc does not handle itself — and is not part of the current release.
Anything that changes what reaches Word must be checked against a real Pandoc —
extend `test/actions.test.mjs`'s round trip rather than trusting the AST. Facts
verified on Pandoc 3.9 that the code depends on:

- The docx writer recognises exactly four classes on **inline** spans:
  `insertion`, `deletion`, `comment-start`, `comment-end`, plus `mark` when the span
  has no other attributes. Divs and paragraph-mark spans are ignored.
- A comment without `author` produces an invalid comments part.
- Comment ids must be numeric.
- A comment's body is plain HTML; it cannot hold paragraphs.
- Leading and trailing spaces inside a span survive Markdown → docx; they do not
  survive docx → Markdown.

## Releases

1. Update `CHANGELOG.md`, set the version in `manifest.json` and `package.json`,
   and add the version to `versions.json` (minimum Obsidian version `1.13.0`).
2. Merge to `main`.
3. `make release` — pushes, tags with the version, and the tag triggers
   `.github/workflows/release.yml`, which builds and publishes `main.js`,
   `manifest.json`, `styles.css`, `versions.json` with the changelog as notes.

Release notes are for users: one line per change, `Added:` / `Fixed:` / `Changed:`,
saying what they will notice.

## Conventions

- TypeScript strict, `erasableSyntaxOnly` (no parameter properties, no enums at
  runtime), `verbatimModuleSyntax` (`import type` for types), `.ts` extensions on
  imports so Node can run the sources.
- Source edits must not overlap; `applyEdits` throws on overlap.
- Everything the plugin writes into a document comes from `src/core/writer.ts`, so
  the escaping rules live in one place.
- The plugin makes no network requests and collects nothing.
- Keep the documentation honest: this file and `docs/PRD.md` describe what the code
  does now, not what it might do later. Roadmap items belong in the PRD's milestones.
