# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.1](https://github.com/osdlc/osdlc/compare/slug-collate/v0.2.0...slug-collate/v0.2.1) - 2026-12-25

### Other

- spell Greek capitals right and keep invisible characters out of slugs

### Fixed

- `slugify` and `slugify_with`:
  - A capital sigma that ends a word becomes `ς`. `ΟΔΟΣ` slugged to the
    misspelt `οδοσ`, and now slugs to `οδος`, as `Οδός` does.
  - Characters that draw nothing no longer reach a slug. `™️` and `1️⃣` left an
    invisible variation selector in it, and a Hangul filler counted as a letter.
  - A soft hyphen, a zero-width joiner, a word joiner, the Mongolian vowel
    separator, and a zero-width non-joiner after a virama or before a kept
    mark, no longer split a word: `ශ්‍රී` slugged as two words.
  - The Hebrew point varika (`U+FB1E`), the newer Arabic vowel and Quranic marks
    and the Cyrillic combining letter `U+1E08F` are dropped like the others, and
    the wavy hamza below (`U+065F`) is kept like the other hamzas.
- `compare`, `compare_paths` and `path_sort_key` fold `ς` with `σ`, so `ΟΔΟΣ` and
  `οδος` differ only by case. Only the order of Greek text changes.

As with 0.2.0, keep the slugs you have stored, since these titles slug
differently now.

## [0.2.0](https://github.com/osdlc/osdlc/compare/slug-collate/v0.1.1...slug-collate/v0.2.0) - 2026-10-30

### Changed

- **BREAKING:** `slugify` and `slugify_with` keep a combining mark in the word
  with its letter. Before, a mark outside the Latin combining-diacritic blocks
  that is not alphabetic became a separator, so distinct titles collided
  (`ก่า` and `ก้า` both slugged to `ก-า`, `カイド` and `カイト` both to `カイト`)
  and words split (`ガイド` became `カ-イト`, `नमस्ते` became `नमस-ते`). Slugs now
  normalise with NFKC and drop only optional decoration: Latin, Greek and
  Cyrillic diacritics (`café` is still `cafe`), Hebrew niqqud and
  cantillation, and Arabic harakat. Kana voicing marks, Indic viramas and
  vowel signs, Thai tone and vowel marks and every other mark are kept. Each
  word comes out in NFC, so Hangul is precomposed syllables instead of jamo,
  and a length cap never cuts a letter off its marks. Hebrew niqqud and Arabic
  harakat, which were kept before, are now dropped. Latin and ASCII titles
  slug as before; `compare`, `compare_paths` and `path_sort_key` are
  unchanged.

  Migrating: a stored slug for a non-Latin title can differ from what 0.2
  generates for it. Keep stored slugs (filenames, ids, URLs) as they are
  rather than regenerating them from titles; see "Migrating from 0.1" in the
  README.

## [0.1.2](https://github.com/osdlc/osdlc/compare/slug-collate/v0.1.1...slug-collate/v0.1.2) - 2026-10-24

Yanked. This release contained the breaking `slugify` change listed under
0.2.0 by mistake. Use 0.2.0 instead.

### Other

- plain-language pass over docs and comments ([#444](https://github.com/osdlc/osdlc/pull/444))

## [0.1.1](https://github.com/osdlc/osdlc/releases/tag/slug-collate/v0.1.1) - 2026-10-19

### Added

- *(slug-collate)* add slug-collate 0.1.1 for its first crates.io release ([#294](https://github.com/osdlc/osdlc/pull/294))

First public release.

### Added

- `slugify` and `slugify_with`, with `SlugOptions` (a character cap, apostrophe
  handling, and a configurable separator). NFKD normalisation drops combining
  marks and keeps non-Latin letters, so accented titles fold to ASCII and
  Cyrillic or CJK titles survive rather than slugging down to nothing.
  `SlugOptions` is `#[non_exhaustive]`; build it with `SlugOptions::new()` or
  `SlugOptions::with_max_len(n)`.
- `compare`, a deterministic, portable string comparison: case-insensitive and
  accent-folded, with ties broken by the raw bytes so the order is total.
- `compare_paths`, which compares `/`-separated paths segment by segment, so
  `a/b` sorts before `a-b/c` the way a tree view expects.
- `path_sort_key`, the cached collation key for `compare_paths`, for use with
  `slice::sort_by_cached_key`: it builds each path's key once instead of on
  every comparison, and sorts to exactly `compare_paths`' order.
