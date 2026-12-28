# @osdlc/markdown-corpus

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.3.3] - 2026-12-27

### Changed

- Updated dependencies:
  - @osdlc/markdown-link@0.13.0
  - @osdlc/markdown-tags@0.4.7

## [0.3.2] - 2026-12-23

### Fixed

- 54e1360: which files count as notes, which file a link means, and empty tags.

  - A file named `Note.MD` is read as a markdown note. It was listed as an attachment, with no frontmatter, tags or links, and `includeNonMarkdown: false` left it out.
  - When a folder-qualified target such as `[[b/note]]` matches more than one file, the shortest path wins, as it does for a plain name. The first match in index order won before.
  - `[[TODO]]` resolves to a note such as `docs/TODO.md` before a file `TODO` with no extension, also when that file is at exactly the path written.
  - `[[paper.pdf]]` resolves to the file `paper.pdf` in any folder before a note `paper.pdf.md` at the vault root, as it already did for such a note in a folder.
  - `[[LICENSE.md]]` stays unresolved when only a file `LICENSE` exists. It resolved to that file, though `[[LICENSE.pdf]]` and `[[docs/LICENSE.md]]` did not.
  - A frontmatter or supplied tag with no name (`''` or `'#'`) is left out. `tags: 2024` gives the tag `2024`, as `tags: [2024]` does.
  - Frontmatter with an unknown YAML tag (`!custom`) or a list as a key no longer emits a process warning for each note.

  The docs now say that a file that is not markdown can have backlinks, and that `ctime` is the creation time. They also list every recorded difference in link resolution from the Rust crate.

## [0.3.1] - 2026-12-22

First public release, as `@osdlc/markdown-corpus`. The package reads a folder of Obsidian-style
Markdown notes. It returns each note's frontmatter, tags, links, embeds and backlinks. It can also
build the same index from note data that you already hold.

Every export is `@experimental`. The README lists them.

### Fixed

- Takes `@osdlc/markdown-link` `^0.12.0` and `@osdlc/markdown-tags` `^0.4.4`. A scan and the
  renderer now agree on what is a link. More of a body counts as code: indented code, math, `<pre>`
  and similar blocks, and autolinks. A Markdown link destination can have a title, balanced
  parentheses, or a `<...>` URL with spaces.

## History before the first public release

These versions were never published. They are rebuilt from the git history.

### [0.3.0] - 2026-10-31 (unpublished)

#### Changed

- Breaking: the package is now `@osdlc/markdown-vault` (renamed to `@osdlc/markdown-corpus` before the first release). The exports are unchanged.

### [0.2.2] - 2026-10-31 (unpublished)

#### Fixed

- A relative link (`[[./sib]]`, `[[../b/note]]`, as Obsidian's relative link format writes it)
  resolves from the linking note's folder, and only to the file at that path. One with no file at
  its path, or that climbs out of the vault, stays unresolved.

### [0.2.1] - 2026-10-30 (unpublished)

#### Added

- `createLinkResolver(index)`: the scanner's link-target resolver, exported so a consumer resolves
  a target it found elsewhere (a frontmatter value, an expression argument) by the same rules as
  body links.

#### Fixed

- A link that names no file type (`[[note]]`, or a dotted name such as `[[v1.2]]`) resolves to the
  markdown note before a same-name image or other file at a shorter path, then to a file with no
  extension (`[[Makefile]]`). It never resolves to an attachment such as `note.png`.
- A folder-qualified link (`[[projects/plan]]`) with no match in that folder stays unresolved
  instead of falling back to a same-name note in another folder.

### [0.2.0] - 2026-10-18 (unpublished)

#### Added

- `ScanOptions.tagDialect` and a `tagDialect` argument on `extractInlineTags`: which
  `@osdlc/markdown-tags` rule reads inline tags. Default `obsidian`.

#### Changed

- Breaking: inline tags come from `@osdlc/markdown-tags` and links from `@osdlc/markdown-link`.
  Code is blanked by CommonMark rules, so a `~~~` fence and a longer backtick fence are skipped.
  Link and image destinations and reference definitions no longer give tags (`[see](#section)`).
  A `^` in a link target stays part of the target.
- Breaking: a link's `display` is the link's alias: code inside an alias is kept, and an empty alias
  gives `null`.

### [0.1.5] - 2026-10-06 (unpublished)

#### Fixed

- Wikilinks with an escaped pipe (`[[a\|b]]`) scan correctly.

### [0.1.4] - 2026-09-06 (unpublished)

#### Fixed

- Scanner defects found by a second bug sweep.

### [0.1.3] - 2026-09-05 (unpublished)

#### Fixed

- Scanner defects found by a bug sweep, including symlinked entries missing from the index.

### [0.1.2] - 2026-08-22 (unpublished)

#### Fixed

- Scanner hardening for hostile or very large vaults.

### [0.1.1] - 2026-08-22 (unpublished)

#### Added

- `createVaultIndex` builds a `VaultIndex` from externally supplied notes, with no filesystem scan.

### [0.1.0] - 2026-08-14 (unpublished)

#### Added

- Initial version: `scanVault`, the `VaultIndex` / `VaultNote` model, and the `parseFrontmatter`,
  `extractLinks` and `extractInlineTags` helpers.
