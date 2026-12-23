# Walk and link rules

## Decision

`scanVault` keeps its own walk and link rules for the first release. They differ from the Rust
crate in these ways:

- **Walk.** It skips entries whose name starts with a dot, `node_modules` and `.trash`. It keeps
  folders whose name starts with an underscore. It ignores the `userIgnoreFilters` setting in
  `.obsidian/app.json`. The crate takes its walk rules from `LoadOptions`. Its default link walk
  lists `node_modules`, and its content-note walk can apply Obsidian's excluded files.
- **Link resolution.** `createLinkResolver` resolves a target by its own rules: the shortest path
  wins, a target with an extension means the file of that name first, an extensionless target means
  the `.md` note first, and a relative target is read from the
  linking note's folder. The crate resolves links with the `LinkIndex` of `markdown-link`. The
  conformance suite records these differences:
  - A folder-qualified target with no file in that folder is unresolved here. The crate falls back
    to a same-name file in another folder.
  - A relative target with no file at its path, or that climbs out of the corpus, is unresolved
    here. The crate falls back to a file that the name matches.
  - When several notes have the name, the shortest path wins here. The crate first prefers a file
    in the linking note's folder.
  - A `.md` note wins over a file with no extension here, also when the file has the shorter path.
    The crate takes the shorter path.
  - `[[paper.pdf]]` means `paper.pdf` in any folder here, before a note `paper.pdf.md`. The crate
    takes the shorter path.
  - A target with percent escapes (`[[A%20B]]`) is read as written here. The crate decodes it.
  - A leading `/` is ignored here. The crate finds no file for a plain name with one (`[[/Plan]]`).
  - `[[LICENSE.md]]` never means a file `LICENSE` here. The crate drops the `.md` and finds it.
  - A relative Markdown link (`[x](b.md)`) is not a link here. The crate counts it.
- **Symbolic links.** The scanner follows a link to a file or a folder, including one that points
  outside the root. It skips a link that loops or is broken. The crate can refuse links.

## Why

A change to the walk changes what every consumer sees, so it is a breaking change. The package
moved first and was not changed in the move. The differences are recorded, not fixed, so a later
release can remove them one at a time.

## Consequences

- The README lists the differences.
- `createLinkResolver` stays experimental until a TypeScript resolver on `markdown-link` replaces
  it.
- The symbolic link and file size behavior is in [SECURITY.md](../SECURITY.md). A later release can
  add an option to refuse links that leave the root.
