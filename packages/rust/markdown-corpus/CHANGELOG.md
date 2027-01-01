# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.8.1](https://github.com/osdlc/osdlc/compare/markdown-corpus/v0.8.0...markdown-corpus/v0.8.1) - 2026-12-31

### Other

- updated the following local packages: markdown-vault-fs

## [0.8.0] - 2026-12-27

### Changed

- **Breaking:** on `markdown-vault-fs` 0.10. `WalkOptions::symlinks` replaces
  `refuse_symlinks`, and `Symlinks` is re-exported.
- **Breaking:** the link graph and the frontmatter index no longer list a symlink
  that leads out of the corpus, to a hidden file or to a folder, or that
  dangles. They read the file it led to. A link in a note to such a symlink is
  now unresolved. Set `symlinks: Symlinks::List` on
  `LoadOptions::link_walk` and `frontmatter_walk` for the old behaviour.
- `Corpus::apply_changes` lists each folder on the changed paths once for both
  caches, not once for each.

## [0.7.6](https://github.com/osdlc/osdlc/compare/markdown-corpus/v0.7.5...markdown-corpus/v0.7.6) - 2026-12-25

### Other

- updated the following local packages: frontmatter-lossless, yaml-splice, markdown-link

### Fixed

- `LinkGraph` and `FrontmatterIndex` no longer show older content after calls
  that ran at the same time. Under a file watch it could stay for up to 60 s.
  - A refresh whose walk an apply (or `FrontmatterIndex::invalidate`)
    overtook walks again. Its result was dropped, so after `refresh_now` a
    caller did not see its own edit.
  - Of two refreshes, the one that started first no longer overwrites the
    result of the other.
  - An apply reads again when a refresh finished while it ran. It put back
    what it had read before.

  After three tries the next refresh walks.
- A failed walk is not hidden by a later `set_watched`, nor by a clock that
  steps back. The next refresh reused the last good sweep, as if it had not
  failed.
- `LinkGraph::inbound` gives each edge its own target. For two links of one
  kind on a line, such as `[[Alpha]] and [[Beta]]`, both edges had the first
  link's target.
- `GraphStats::resolvable` counts files, as documented. It counted the path
  suffixes in the link index, so a file in a folder counted more than once.
- `note_title` and `IndexedNote::title` drop one `.md`, in any case:
  `README.MD` is `README` and `a.md.md` is `a.md`. They gave `README.MD` and
  `a`.
- Reading a note takes time in proportion to its length. The lines before a
  link were counted anew for each link, which took 12 s for a note of 1 MB
  with 40,000 links.

## [0.7.5](https://github.com/osdlc/osdlc/compare/markdown-corpus/v0.7.4...markdown-corpus/v0.7.5) - 2026-12-24

### Other

- updated the following local packages: yaml-splice, markdown-link

## [0.7.4](https://github.com/osdlc/osdlc/compare/markdown-corpus/v0.7.3...markdown-corpus/v0.7.4) - 2026-12-24

### Added

- *(markdown-corpus)* register the family, with recorded differences, and the packages table

### Other

- Merge remote-tracking branch 'origin/main' into feat/markdown-corpus

## [0.7.3](https://github.com/osdlc/osdlc/compare/markdown-corpus/v0.7.2...markdown-corpus/v0.7.3) - 2026-12-21

### Other

- updated the following local packages: markdown-vault-fs

## [0.7.2](https://github.com/osdlc/osdlc/compare/markdown-corpus/v0.7.1...markdown-corpus/v0.7.2) - 2026-12-13

### Other

- update Cargo.toml dependencies

## [0.7.1](https://github.com/osdlc/osdlc/compare/markdown-corpus/v0.7.0...markdown-corpus/v0.7.1) - 2026-12-06

### Other

- updated the following local packages: markdown-vault-fs

## [0.7.0](https://github.com/osdlc/osdlc/compare/markdown-corpus/v0.6.0...markdown-corpus/v0.7.0) - 2026-12-06

### Other

- markdown-link 0.12, markdown-corpus 0.7, markdown-relink 0.6: on yaml-splice 0.5

### Changed (breaking)

- On yaml-splice 0.5 and markdown-link 0.12. A note's `frontmatter` is a
  yaml-splice 0.5 `Mapping`, and the re-exported `BodyLink`, `LinkIndex`,
  `RawLink` and `ResolveError` are markdown-link 0.12's.
- Frontmatter is read as YAML 1.2.2 says. A block that repeats a key, has a
  sequence or mapping as a key, or has two keys with the same text (`1` and
  `'1'`) does not parse: the note's frontmatter is empty, with the reason, as
  for any frontmatter that does not parse. Those blocks used to be read, the
  last key winning.

## [0.6.0] - 2026-11-29

### Changed

- **Breaking:** built on `vfs-seam` 0.3, whose `Vfs` trait gains the required
  `write_if` and `write_if_guarantee` methods. A caller passes a `vfs-seam`
  0.3 `Vfs`; a caller's own `Vfs` implementation adds the two methods (a
  wrapper delegates them to the backend it wraps). Nothing else changed.

## [0.5.0](https://github.com/osdlc/osdlc/compare/markdown-corpus/v0.4.1...markdown-corpus/v0.5.0) - 2026-11-21

### Other

- Hide::Source, change an index's hide rules without rebuilding it ([#872](https://github.com/osdlc/osdlc/pull/872))

### Changed

- Breaking: depends on `markdown-vault-fs` 0.8, where `Hide` is
  `#[non_exhaustive]` and gains `Source`; a `match` on the re-exported `Hide`
  needs a wildcard arm.

### Added

- A walk's `Hide::Source` (re-exported) lets a caller change the excluded
  files of a `FrontmatterIndex` or `LinkGraph` without building a new one:
  change the list, then `refresh_now`. Notes that stay listed keep their
  parse.

## [0.4.1](https://github.com/osdlc/osdlc/compare/markdown-corpus/v0.4.0...markdown-corpus/v0.4.1) - 2026-11-20

### Other

- cheaper note scans and one is_note (part of #641) ([#878](https://github.com/osdlc/osdlc/pull/878))

### Changed

- Reading a note for the link graph splits and parses its frontmatter once,
  not twice, and `LinkGraph::apply_changes` and
  `FrontmatterIndex::apply_change` skip their folder listings when the
  cache holds another corpus.

## [0.4.0] - 2026-11-14

Built on `markdown-vault-fs` 0.7, whose `Admission` has a new variant.
`markdown_vault_fs` is re-exported, so the change reaches callers here.

### Changed

- `refresh` and `refresh_now`, on both caches, report a failed walk as the
  cache stands (every note `unchanged`, and `resolvable` on the graph), as
  a reused sweep does. Before, they reported all zeros while the cache
  still held its notes. A failed walk also spends the TTL of the last good
  sweep, so the next refresh walks again instead of reusing it; the cache
  still takes applies.
- An apply that names a path its folder lists under another spelling
  (`Admission::Respelled`) drops it, as before, and now marks the cache
  stale, so the next refresh walks and reads the file by the disk's
  spelling. Before, an edit a watcher reported in another Unicode form or
  case was lost until the TTL ran out. The old name after a case-only
  rename on a case-insensitive file system is respelled too, so such a
  rename costs one walk.
- A change reported for the `.obsidian` folder itself marks a cache whose
  walk reads `.obsidian/app.json` stale, as a change to the file does.
- The docs of `Note::shape` and `read_note_with` say what the strict
  shape means under `SplitMode::Lenient`: a lenient `Note` is not safe to
  reassemble, so a writer reads with `Strict`. Behaviour is unchanged.

## [0.3.1](https://github.com/osdlc/osdlc/compare/markdown-corpus/v0.3.0...markdown-corpus/v0.3.1) - 2026-11-10

### Other

- updated the following local packages: frontmatter-lossless, yaml-splice, markdown-vault-fs, markdown-link

## [0.3.0] - 2026-11-06

A load can keep going past a folder it cannot list or a note it cannot
read and say what it passed over, and the link graph can list notes it
never reads. Built on `markdown-vault-fs` 0.6.

### Changed

- The walks take `markdown-vault-fs` 0.6's `WalkOptions::errors: Errors`
  in place of `propagate_errors: bool`. `Errors` is re-exported.
- The walk's `errors` now covers a note the cache lists but cannot read.
  Under `Errors::Propagate` that fails the sweep (and `Corpus::try_load`);
  before, the note got empty facts, as it still does under `Errors::Skip`.
- A path that is not there is not an error under any policy: a file gone
  between its listing and its stat, a note gone since the walk, or a
  dangling symlink. Nor is a `.md` symlink to a folder, which the walk
  lists as a file. Such a note keeps empty facts, as before. The walk's
  `NotFound` for the corpus folder itself is still reported.
- A note that cannot be read is never fresh, in both caches, so every
  sweep tries it again. Before, it was stamped like a note that was read,
  and a note made readable again without a change to its size or time
  kept its empty facts. A note that still cannot be read counts as
  unchanged, so it does not rebuild the graph or move
  `FrontmatterIndex::changes`. A dangling symlink, which was counted as
  updated on every sweep, now counts as unchanged too.

### Added

- `Errors::Report` in a cache's walk: the sweep skips what it cannot read,
  as `Skip` does, and keeps each folder it could not list, each file it
  could not stat and each note it listed but could not read, once per path.
  `LinkGraph::unreadable()`, `FrontmatterIndex::unreadable()` and
  `Corpus::unreadable()` (both caches, each path once) return them. An
  entry for a path the cache lists is a file or note; any other is a folder.
  The report is the last sweep's. Under `Report` or `Propagate`, an apply
  that meets a stat or read error, or that names a path the report holds,
  marks the cache stale, so the next refresh walks and replaces the report
  whole (or fails, under `Propagate`). Until a refresh succeeds the cache
  takes no applies, as after any stale mark.
- `LinkGraph::with_list_only(|rel| ..)`: notes the predicate picks are
  listed, as files a link resolves to, but never read, so they have no
  facts or edges. For a caller that needs the paths under dot-named
  tooling folders but not their links.

## [0.2.0] - 2026-11-04

Callers choose how each cache walks the corpus and how notes are split, and
can see walk errors. Modification times are nanoseconds.

### Changed

- `LoadOptions` is `#[non_exhaustive]`. Build it from
  `LoadOptions::default()` and the `with_` methods (or set fields on it);
  a struct literal no longer compiles.
- `IndexedNote::mtime_ms` is now `IndexedNote::mtime_ns`, nanoseconds since
  the epoch, from `vfs-seam` 0.2. `IndexedNote::mtime_ms_f64()` is node's
  `mtimeMs`. A same-size edit inside one millisecond is now seen.
- `FrontmatterIndex::apply_change` and `LinkGraph::apply_changes` ask the
  cache's walk about each path (`WalkOptions::admission`). A path outside the
  walk is ignored, as before. A path the walk would not list now (gone, under
  `min_bytes`, a folder, a refused symlink, under a symlinked folder) is
  dropped from the cache; before, only a gone file was. A path the walk
  lists is kept, as the sweep keeps it, even when it cannot be stamped
  through a symlink (a dangling link, a link to a folder); before, an apply
  dropped it until the next sweep. The admissions are read under the apply
  lock, so a batch never installs what it read before a later batch.
- An apply drops a path under a folder that cannot be listed, as the sweep
  never sees it, and a path its folder lists with different case. Before, the
  frontmatter index kept the old spelling of a case-only rename on a
  case-insensitive file system until the next sweep, and both caches kept a
  file under a folder that could be searched but not listed.
- An applied change to the excluded-files list a cache's walk reads
  (`.obsidian/app.json` under `Hide::Vault`, the frontmatter index's
  default) marks that cache stale, so the next refresh walks. Before, it
  was ignored as outside the walk, and newly excluded files stayed until
  the TTL ran out.
- A switch to another corpus that empties a cache now moves
  `LinkGraph::rebuilds` and `FrontmatterIndex::changes`, also when the new
  corpus is empty or its walk fails.
- `FrontmatterIndex::clear` moves `FrontmatterIndex::changes` when it empties
  the index. Before, a cache keyed on `changes` kept the cleared entries.
- The free function `fill_contexts(vfs, root, backlinks)` is now the method
  `LinkGraph::fill_contexts(vfs, root, backlinks)`, with
  `Corpus::fill_contexts(vfs, backlinks)` on top, which passes its own root.
  It splits each note as the graph does, so a lenient corpus gets the right
  lines. The root is passed in, so a graph shared across corpora never fills
  a page from the wrong one.

### Added

- `LoadOptions::link_walk` and `LoadOptions::frontmatter_walk`
  (`markdown-vault-fs` `WalkOptions`): roots, dot files, pruned folders,
  refused symlinks, propagated errors and the caller's own excluded files
  (`Hide::Rules`). The defaults are the walks as before:
  `LinkGraph::default_walk()` (notes and attachments, `Hide::Off`) and
  `FrontmatterIndex::default_walk()` (content notes, the corpus's excluded
  files). `with_tags`, `with_link_walk`, `with_frontmatter_walk` and
  `with_split` set them.
- `LoadOptions::split` and `SplitMode` (`Strict`, the default, or `Lenient`
  for `frontmatter_lossless::split_lenient`), and `read_note_with(src, mode)`.
  Both caches, `Corpus::read_note` and `LinkGraph::fill_contexts` follow it.
  `NoteBody::read_with` numbers lines the same way.
- `split_with(src, mode)`: a note's frontmatter text and body as both caches
  split it; the body is a suffix of `src`. For a tool that splices at the
  spans the caches found.
- `Corpus::try_load`, `Corpus::try_refresh` and `Corpus::try_refresh_now`
  return a walk error instead of leaving a cache empty or as it was. Both
  caches are refreshed even when the first walk fails.
- `LinkGraph::with_walk`, `with_split`, `walk_options`, `split_mode`,
  `try_refresh` and `try_refresh_now`; the same on `FrontmatterIndex`
  (without `split_mode`). Their `refresh` and `refresh_now` leave the cache
  as it was on a walk error, or empty when the call switched corpora.
- `LinkGraph::with_snapshot(|paths, notes| ..)`: every path and every note's
  facts from one lock hold.
- `LinkGraph::snapshot()` (and `Corpus::snapshot()`) returns a
  `LinkSnapshot`: the paths, body links and frontmatter links from one sweep.
  `LinkGraph::body_links()` and `LinkGraph::frontmatter_links()` are the
  maps `Corpus` already had; the `Corpus` methods now call them.
- `Hide`, `WalkError`, `WalkOptions` and the `markdown_vault_fs` crate
  re-exported.

## [0.1.0] - 2026-11-04

The first release: the one corpus model, moved out of determined.

### Added

- `Corpus`: `load`, `refresh`, `apply_changes`, and accessors for paths, body
  links, frontmatter links, notes, backlinks and outbound edges.
- `LinkGraph`: an incremental link graph with backlinks, inbound and outbound
  edges by `EdgeKind` (link, embed, frontmatter), unresolved edges kept,
  `resolve` and `resolve_strict`.
- `FrontmatterIndex`: an incremental parse of every content note's
  frontmatter, with a diagnostic for a note that does not parse.
- `read_note`: reads a note without failing on its frontmatter.
- `TagLexer` and `census` for tags in any syntax.
- All file and clock access goes through `vfs-seam`; the `native` feature
  (on by default) enables the real file system.
