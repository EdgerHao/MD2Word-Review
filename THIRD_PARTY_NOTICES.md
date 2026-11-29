# Third-party notices

MD2Word-Review merges the functionality of two MIT-licensed Obsidian plugins
and contains code derived from both. Their copyright notices are preserved
below and in this directory.

## obsidian-track-changes (Track Changes)

- Upstream: <https://github.com/philphilphil/obsidian-track-changes>
- Version used as the base: 2.4.0
- License: MIT — `LICENSE-obsidian-track-changes`
- What was derived: the project scaffold (esbuild/TypeScript/CI/release setup),
  the parse → edit → rebase → apply data flow, the side panel, the vault-wide
  overview, the finalize dialog, the character diff, the author palette and the
  colour settings. Files ported from it carry a header noting the origin.

## obsidian-criticmarkup (Commentator)

- Upstream: <https://github.com/Fevol/obsidian-criticmarkup>
- Version used as reference: 0.2.7
- License: MIT — `LICENSE-obsidian-criticmarkup`
- What was derived: feature design (suggestion mode, corrected mode, preview
  modes, the diff and annotation gutters, the vault-wide annotations view,
  the comment hover card) and specific algorithms where noted in file headers.

## CriticMarkup

CriticMarkup (<http://criticmarkup.com/>) is a syntax specification; the
plugin reads it as a legacy dialect for interoperability.

## Pandoc

The markup written by this plugin is Pandoc's own representation of Word
tracked changes. Pandoc itself is not bundled; the optional filter in
`pandoc/` runs inside Pandoc.
