# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this
project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.7.1](https://github.com/osdlc/osdlc/compare/markdown-relink/v0.7.0...markdown-relink/v0.7.1) - 2026-12-31

### Other

- updated the following local packages: markdown-vault-fs, markdown-corpus

## [0.7.0] - 2026-12-27

### Changed

- **Breaking:** on `markdown-corpus` 0.8. `VaultFacts` holds its types.
- `VaultFacts::from_corpus` and `from_graph`: a corpus loaded with the default
  walk no longer holds a note that is a symlink out of the vault, so a plan does
  not report it as `unreadable_candidate`. Load it with `Symlinks::List` on
  `LoadOptions::link_walk` for that, as `VaultFacts::scan` does. Such a note is
  never written either way.

## [0.6.6](https://github.com/osdlc/osdlc/compare/markdown-relink/v0.6.5...markdown-relink/v0.6.6) - 2026-12-25

### Other

- updated the following local packages: yaml-splice, markdown-link, markdown-corpus

### Fixed

- A bundle rename no longer deletes a peer file. Renaming `r/r.md` to `c/c.md`
  when `r/c.md` exists replaced that file with the entry note. The plan now
  refuses it, and also when `r/c.md` is a folder or differs only by case, as
  `r/C.md`.
- A bundle move into its own folder, `r/r.md` to `r/s/s.md`, is refused. It
  failed only after the linking notes were rewritten.
- A link is written so that it opens the moved file from the note it is in.
  Renaming `Beta.md` to `Alpha.md` left `[[Alpha]]` in `Deep/`, where it means
  `Deep/Alpha.md`. It is now `[[../Alpha]]`, and a Markdown link likewise.
- A new name with `#`, `|`, `[`, `]` or a backtick is percent-encoded in a
  wikilink. In a Markdown URL a `|`, a backtick, whitespace that is not ASCII (as
  in a macOS screenshot's name) and a `:` in the first folder or file name are.
  Such links could name another file or be no links at all.
- A Markdown link to a note renamed to `New.MD` is written `[t](New.md)`, which
  opens it. `[t](New.MD)` is no link.
- A link that no text can point at the moved file is reported as
  `ambiguous_link`, and the detail says so. A Markdown link, such as one to
  `x.md.md`, was left broken without a word.
- A link with code in its alias or heading, ``[[Alpha|the `x` one]]``, is
  rewritten. It was reported as `unmappable_link_span` and left broken.
- A case-only rename edits no link that still opens the note. It rewrote `../`
  links and links to a name that several files share.
- A `./` or `../` link between files of a bundle stays as written when it still
  names its file after the move.
- One linking note that leads outside the vault, such as a symlink, is reported
  as `unreadable_candidate`. It failed the whole plan.
- `plan_redirect` reports frontmatter that names the removed file, and
  `plan_bundle` frontmatter that names a peer file, as
  `frontmatter_link_untouched`.
- `bundle_members`, and so `RenamePlan::peers`, lists hidden files, which move
  with the folder.
- A note named `x.md.md` is keyed as `markdown-link` keys it, so `[[x.md.md]]`
  is found and written.
- Docs: what a plan leaves alone, the empty file that a killed `execute` leaves
  at the destination, and which path wins a contested name.

## [0.6.5](https://github.com/osdlc/osdlc/compare/markdown-relink/v0.6.4...markdown-relink/v0.6.5) - 2026-12-24

### Other

- updated the following local packages: etag-write, yaml-splice, markdown-link, markdown-corpus

## [0.6.4](https://github.com/osdlc/osdlc/compare/markdown-relink/v0.6.3...markdown-relink/v0.6.4) - 2026-12-24

### Other

- updated the following local packages: markdown-corpus

## [0.6.3](https://github.com/osdlc/osdlc/compare/markdown-relink/v0.6.2...markdown-relink/v0.6.3) - 2026-12-21

### Other

- updated the following local packages: markdown-vault-fs, markdown-corpus

## [0.6.2](https://github.com/osdlc/osdlc/compare/markdown-relink/v0.6.1...markdown-relink/v0.6.2) - 2026-12-13

### Other

- update Cargo.toml dependencies

## [0.6.1](https://github.com/osdlc/osdlc/compare/markdown-relink/v0.6.0...markdown-relink/v0.6.1) - 2026-12-06

### Other

- updated the following local packages: etag-write, markdown-vault-fs, markdown-corpus

## [0.6.0](https://github.com/osdlc/osdlc/compare/markdown-relink/v0.5.0...markdown-relink/v0.6.0) - 2026-12-06

### Other

- markdown-link 0.12, markdown-corpus 0.7, markdown-relink 0.6: on yaml-splice 0.5

### Changed (breaking)

- On markdown-corpus 0.7, markdown-link 0.12 and yaml-splice 0.5:
  `VaultFacts` holds their types and is built from their `Corpus` and
  `LinkGraph`.

## [0.5.0] - 2026-11-29

### Changed

- **Breaking:** built on `vfs-seam` 0.3, whose `Vfs` trait gains the required
  `write_if` and `write_if_guarantee` methods. A caller passes a `vfs-seam`
  0.3 `Vfs`; a caller's own `Vfs` implementation adds the two methods (a
  wrapper delegates them to the backend it wraps). Nothing else changed.

## [0.4.4](https://github.com/osdlc/osdlc/compare/markdown-relink/v0.4.3...markdown-relink/v0.4.4) - 2026-11-26

### Added

- *(markdown-relink)* plan_redirect points an attachment's links at the kept copy

## [0.4.3](https://github.com/osdlc/osdlc/compare/markdown-relink/v0.4.2...markdown-relink/v0.4.3) - 2026-11-22

### Other

- updated the following local packages: yaml-splice, markdown-link

## [0.4.2](https://github.com/osdlc/osdlc/compare/markdown-relink/v0.4.1...markdown-relink/v0.4.2) - 2026-11-17

### Other

- read link titles, parentheses in the path and `<…>` spaces; an option for every relative link ([#651](https://github.com/osdlc/osdlc/pull/651))

## [0.4.1](https://github.com/osdlc/osdlc/compare/markdown-relink/v0.4.0...markdown-relink/v0.4.1) - 2026-11-10

### Other

- updated the following local packages: yaml-splice, markdown-vault-fs, markdown-link, markdown-corpus

## [0.4.0] - 2026-11-06

### Changed

- Built on `markdown-corpus` 0.3 and `markdown-vault-fs` 0.6.
  `VaultFacts::from_corpus` and `VaultFacts::from_graph` take that
  version's `Corpus` and `LinkGraph`. The planner itself is unchanged.

## [0.3.0] - 2026-11-04

Built on `markdown-corpus` 0.2, `markdown-link` 0.8 and `vfs-seam` 0.2.

### Added

- `VaultFacts::from_graph(&markdown_corpus::LinkGraph)`: the snapshot from a
  link graph alone, read under one lock hold so the paths and links come from
  one sweep. `from_corpus` now goes through it.
- `VaultFacts::split`: how the notes were split when the links were found,
  the graph's `split_mode()` in `from_graph` and `from_corpus`. The planner
  re-scans each note it edits with this split, so with a lenient corpus a
  link in a block only the lenient split takes is a frontmatter value in both
  the snapshot and the plan, and is not rewritten.

### Changed

- `VaultFacts` has a new public field, `split`; a struct literal must set it
  or use `..VaultFacts::default()` (`Strict`).
- No longer depends on `frontmatter-lossless`; the split comes from
  `markdown_corpus::split_with`.

## [0.2.0] - 2026-11-04

Planning reads the vault through a `vfs-seam` `Vfs`, and the vault snapshot
comes from the shared `markdown-corpus` model.

### Changed

- `plan`, `plan_redirect` and `plan_bundle` take a `&dyn Vfs` first. Pass
  `&vfs_seam::NativeVfs` for the real filesystem. `bundle_members` takes one
  too. `execute` and `execute_bundle` are unchanged: they write through
  `etag-write`'s compare-and-swap on the real filesystem.
- `VaultFacts::scan` loads a `markdown_corpus::Corpus` and calls `from_corpus`.
  Its frontmatter references now also hold plain file-path values (for
  example `cover: img/a.png`), not only wikilinks; they are reported, never
  rewritten. `paths` is sorted by `slug_collate::compare_paths`.

### Added

- `VaultFacts::from_corpus(&markdown_corpus::Corpus)`.
- `vfs_seam` re-exported.

## [0.1.10](https://github.com/osdlc/osdlc/compare/markdown-relink/v0.1.9...markdown-relink/v0.1.10) - 2026-11-01

### Other

- updated the following local packages: frontmatter-lossless, markdown-link

## [0.1.9](https://github.com/osdlc/osdlc/compare/markdown-relink/v0.1.8...markdown-relink/v0.1.9) - 2026-10-31

### Other

- updated the following local packages: markdown-link

## [0.1.8](https://github.com/osdlc/osdlc/compare/markdown-relink/v0.1.7...markdown-relink/v0.1.8) - 2026-10-30

### Changed

- Depend on slug-collate 0.2. slug-collate 0.1.2 was yanked, and this
  crate's earlier releases require it. Only `compare_paths` is used, and its
  order is unchanged, so behaviour is the same.

## [0.1.7](https://github.com/osdlc/osdlc/compare/markdown-relink/v0.1.6...markdown-relink/v0.1.7) - 2026-10-29

### Other

- updated the following local packages: markdown-link

## [0.1.6](https://github.com/osdlc/osdlc/compare/markdown-relink/v0.1.5...markdown-relink/v0.1.6) - 2026-10-28

### Other

- updated the following local packages: yaml-splice, markdown-link

## [0.1.5] - Unreleased

First public release. A library that renames or moves a note in a Markdown
vault without breaking the links that point at it: it computes a reviewable
rewrite set for every inbound wikilink and relative Markdown link, then applies
it under per-file compare-and-swap.

### Changed

- Every function that takes a `vault_dir` needs an absolute path, because the `path-guard` 0.3
  guard reads no current directory. A relative one is refused with `TransformError::Path`.
- `TransformError` and `DiagnosticCode` are `#[non_exhaustive]`. A `match` on either needs a
  `_` arm, and a new variant is no longer a breaking change.
- A bundle whose entry file fails to rename after its directory moved is reported with the
  stable `Skip.reason` `entry_rename_failed`. The filesystem error is in
  `RenameResult::conflict`, not in the reason.

### Removed

- The planner's internals are no longer public: `PathMap`, `Corpus`, `Resolution`,
  `rewrite::LinkOutcome`, `rewrite::target_span`, `rewrite::plan_link` and
  `rewrite::encode_md_url`. `splice`, `bundle::bundle_entry` and `bundle::bundle_members`
  stay public.
- `to_vault_relative`. It had no caller outside the crate and none inside it.

### Fixed

- Reading failures from the etag layer surface as errors rather than empty
  results.

## History before the first public release

These versions were never published. They are rebuilt from the development
history. They carry no release tags.

### [0.1.4] - 2026-10-11 (unpublished)

#### Fixed

- A destination reached through a dangling symlink reduces to where its target
  would land; a path outside the vault is refused.

### [0.1.3] - 2026-10-06 (unpublished)

#### Fixed

- A backslash before a table-cell alias pipe is kept as an escape on rewrite.

### [0.1.2] - 2026-09-29 (unpublished)

#### Added

- `plan_redirect`: point a doomed note's inbound links at a copy that stays.

### [0.1.1] - 2026-09-29 (unpublished)

#### Fixed

- Resolution follows relative links and frontmatter references under
  underscore-prefixed folders.

### [0.1.0] - 2026-09-18 (unpublished)

#### Added

- Initial library: rename or move a note and rewrite every inbound wikilink and
  relative Markdown link. `plan` previews, `execute` applies under per-file
  compare-and-swap, `plan_bundle`/`execute_bundle` move a `<name>/<name>.md`
  folder with its peers.
