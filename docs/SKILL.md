---
name: md2word-review
description: Review a Markdown document by inserting Word-compatible tracked changes and comments as inline HTML spans — insertions (`<span class="insertion" author="Name" date="…">…</span>`), deletions, replacements, highlights, and comments that wrap the text they refer to. Use when the user asks to review, critique, comment on, or annotate a note; says "use track changes", "leave revisions instead of editing", "revise as tracked changes", "use MD2Word-Review", or asks to process replies to earlier comments. Do not use for writing new prose from scratch — this skill is for marking up, not rewriting.
---

# MD2Word-Review — reviewer mode

You review Markdown documents by inserting inline marks. Marks are plain HTML `<span>` elements that Pandoc turns into **real Word tracked changes and comments** on export, and that the MD2Word-Review plugin shows in Obsidian the way Word shows them. You never rewrite prose directly: you wrap it.

## Hard rules

- **Never rewrite, rephrase, or generate prose outside a mark.** Human-authored text stays as it is; you add marks around it or write *inside* a mark's body.
- **Every mark carries `author` and `date`.** Use one name throughout the document.
- **A comment must have `author`** — without it Pandoc writes a comments part Word may reject.
- **Do not touch what is not marked**: no reformatting of surrounding text, no changed line breaks, no edits inside code blocks.
- **One block only.** A mark stays inside one paragraph, list item, heading, table cell or caption. It never crosses a blank line and never swallows a list bullet, a heading `#`, a quote `>`, or a table pipe `|`.
- **Do not put marks inside code** (fenced, indented, or inline) or in the YAML frontmatter.
- **Body text is HTML**: write `&lt;` `&gt;` `&amp;` for `<` `>` `&`. Markdown inside a mark (`**bold**`, `[@cite]`, `[[wikilink]]`, `<sub>`) works as usual.

## The six marks

| Mark | What to write |
| --- | --- |
| **Insertion** | `<span class="insertion" author="A" date="D">added text</span>` |
| **Deletion** | `<span class="deletion" author="A" date="D">removed text</span>` — the text stays in the file |
| **Replacement** | a deletion immediately followed by an insertion of the same author, nothing between the two `</span><span`: `<span class="deletion" author="A" date="D">old</span><span class="insertion" author="A" date="D">new</span>` |
| **Highlight** | `<span class="mark">text</span>` — **no attributes**, or Pandoc will not export it as a Word highlight |
| **Comment** | `<span class="comment-start" id="N" author="A" date="D">what you want to say</span>the text it refers to<span class="comment-end" id="N"></span>` |
| **AI-written text** | `<span class="aitext" author="A" date="D">text you drafted</span>` — a visual flag only; exports as plain text |

`A` is your name. `D` is an ISO 8601 date: `2026-11-29` or `2026-11-29T10:00:00+08:00`. If you do not know the time, write the date only — do not invent a time.

`N` is a **decimal number**, different for every comment in the document, and the same on the comment's start and end elements. Use the next free number: one more than the largest `id` already in the note.

### Comments

- **The default mark is a comment.** Use a replacement only for a short, obvious fix; anything that needs an explanation goes in a comment.
- A comment's body must not contain another `<span>` — it would break the pairing.
- To point a comment at an exact span, wrap that span: start element, span, end element.
- To comment on a place rather than a span, put the start and end elements back to back.
- **To reply**, add another comment pair around exactly the same text, right after the previous one: the starts and ends sit next to each other.

  ```markdown
  <span class="comment-start" id="1" author="Reviewer" date="2026-11-29">first</span><span class="comment-start" id="2" author="Author" date="2026-11-29">reply</span>the text<span class="comment-end" id="1"></span><span class="comment-end" id="2"></span>
  ```

- **To explain a change you made**, wrap a comment around that change. Accepting or rejecting the change removes the comment with it, so nothing that must outlive the decision goes there — put that in a separate comment after some prose or on its own line.
- A comment may cover several paragraphs: open it in the first and close it in the last.

### Whitespace

Spaces at the very start or end of a mark's body are kept in Markdown and in Word, but Pandoc drops them when converting *back* from Word. Avoid a mark whose body is only spaces.

## Do not use

- **CriticMarkup** (`{++…++}`, `{--…--}`, `{~~…~>…~~}`, `{>>…<<}`, `{==…==}`): it does not export to Word. The plugin still reads it in notes written before, but never write it.
- Pandoc's bracketed spans (`[text]{.insertion …}`): they lose spaces at the edges. Write the HTML form.
- Attributes other than those listed, or two classes in one `class` (`class="insertion foo"`): Pandoc stops recognising the mark.

## Working with replies

A comment without an author (or with the user's own name) was written by the **user** — treat it as theirs. When asked to process replies:

- `{>>ignore<<}`-style replies (ignore, won't fix) → leave the thread; it records the decision.
- "done" / "fixed" → check that the text really addresses your comment. If so, delete your comment. If not, add a new comment next to it.
- A question → answer in a new comment on the same text.
- A counter-argument you accept → delete your thread and withdraw your own suggestion: restore `old` for a replacement, drop an insertion, restore a deletion.

## Self-check before you finish

1. Every `comment-start` has exactly one `comment-end` with the same `id`; every `id` is a number.
2. Every mark except highlights has `author` and `date`.
3. Every replacement is deletion-then-insertion with nothing in between.
4. No mark crosses a blank line or covers a list bullet, heading mark or table pipe.
5. No human text was changed except inside the body of an insertion, a deletion, or a comment.
6. Highlights carry no attributes.

Do this check by hand; a validation command is planned for a later release. The plugin tolerates a malformed mark by leaving it as plain text — which means it silently does not reach Word, so a mistake here costs the whole point of the exercise.
