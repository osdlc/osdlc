# markdown-relink

Rename or move a note in a Markdown vault without breaking the links that
point at it. Renaming a note is a file move plus a rewrite of every inbound
`[[wikilink]]` and relative Markdown link, and this crate does both halves.

- `plan` computes the rewrite set and writes nothing, so a person can review
  it first.
- `execute` applies it. Each linking note is written under compare-and-swap,
  so a note that changed since the plan is skipped and reported, not
  overwritten.

Links are resolved to the file they name and then written back out. They are
never matched as text. A move that keeps the basename leaves `[[Alpha]]`
exactly as written, and an alias, heading anchor, block reference or embed `!`
is carried over byte for byte. Only the target span of a link changes.

A new link is written so that it opens the moved file from the note it is in,
with no fewer folders than its author wrote. In `Deep/`, where `[[Alpha]]`
means `Deep/Alpha.md`, a link to the `Alpha.md` at the root becomes
`[[../Alpha]]`. A `#`, `|`, `[`, `]` or backtick in a file name is
percent-encoded in a wikilink, as `[[C%23 Notes]]`, because a wikilink cannot
hold it as written.

A few names no link can reach: one that differs from another file's only by
case, or, for a Markdown link, one such as `x.md.md`. The plan reports such a
link as `ambiguous_link`.

## Install

```sh
cargo add markdown-relink
```

## Quick start

The vault directory must be an absolute path.

```rust,no_run
use std::path::Path;
use markdown_relink::{VaultFacts, execute, plan};
use markdown_relink::vfs_seam::NativeVfs;

let vault = Path::new("/path/to/vault");
let facts = VaultFacts::scan(vault);

let p = plan(&NativeVfs, vault, &facts, "Projects/Alpha.md", "Archive/Alpha.md")?;
if let Some(reason) = &p.conflict {
    eprintln!("refused: {reason}");
} else {
    let result = execute(vault, &facts, &p.from, &p.to, None, &p.expect)?;
    for skip in &result.skipped {
        eprintln!("skipped {}: {}", skip.path, skip.reason);
    }
}
Ok::<(), markdown_relink::TransformError>(())
```

`plan_bundle` and `execute_bundle` move a folder shaped `<name>/<name>.md`
together with the files beside its entry note.

## Scope

- Only `.md` notes are scanned for links, and a single-file move accepts only
  a `.md` note (in any case) as its source and destination. Links in other file
  types are not found and not rewritten.
- Only links to what moves are rewritten. A link from the moved note to
  another file stays as written. When the note changes folders, a relative one
  can break, and a bare one can mean another file of that name, because a name
  that several files share means the one in the note's own folder. A bare
  `[[Alpha]]` that means another note stays as written too, and can mean the
  moved note once that is also called `Alpha`.
- A Markdown link that has to change becomes a path from the vault root, also
  when it was written relative to its note: `[a](../img/a.md)` becomes
  `[a](img/b.md)`. This crate and Obsidian read that as a vault path. A
  renderer that knows no vault, such as GitHub's, reads it from the note's own
  folder. (Where the vault path would open another file, the link becomes a
  `../` path from its note.)
- Only note bodies are rewritten. A link-shaped value in frontmatter is
  reported as a `frontmatter_link_untouched` diagnostic and never changed.
- Attachments (images, scripts and other non-note files) are link targets
  only. Their own contents are never read. A bundle move carries them with
  the folder and repoints the links that name them.
- `plan_redirect` points the links to a file you are about to delete at a
  copy you keep: a note at a note, or an attachment at an attachment, such
  as a duplicate image. It never redirects a note to an attachment or back.
- A bundle is a folder that holds one note named after the folder, such as
  `review/review.md`, plus its other files and sub-folders. It moves as one
  unit. The path you pass names the entry note, and the destination must
  follow the same `<name>/<name>.md` shape. A bundle cannot move into itself,
  nor take the name `<name>.md` when something directly inside it has that
  name, in any case.
- `RenamePlan::peers` lists the other files that move with a bundle, hidden
  ones such as `.env` included. Anything named `.git` moves too but is not
  listed.
- A bundle move runs in three steps: rewrite the linking notes, move the
  folder, then rename the entry file if its name changes. The last step can
  fail after the folder has already moved, and nothing rolls the folder move
  back. The result then reports `entry_rename_failed` in `skipped` and the
  error in `conflict`, and the entry note keeps its old file name inside the
  new folder.

Link parsing comes from
[`markdown-link`](https://crates.io/crates/markdown-link), the vault walk and
path guard from
[`markdown-vault-fs`](https://crates.io/crates/markdown-vault-fs), and
the atomic compare-and-swap write from
[`etag-write`](https://crates.io/crates/etag-write).

## Stability

This is a 0.x crate. Breaking changes are possible between minor versions and are listed in the [changelog](CHANGELOG.md).

## Platforms

The crate is tested on Linux, macOS and Windows. The minimum supported Rust version is 1.89.

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or
[MIT License](LICENSE-MIT), at your option.
