# Walk and link rules

## Decision

`scanVault` keeps its own walk and link rules for the first release. They differ from the Rust
crate in these ways:

- **Walk.** It skips entries whose name starts with a dot, `node_modules` and `.trash`. It keeps
  folders whose name starts with an underscore. It ignores the `userIgnoreFilters` setting in
  `.obsidian/app.json`. The crate takes its walk rules from `LoadOptions`. Its default link walk
  lists `node_modules`, and its content-note walk can apply Obsidian's excluded files.
- **Link resolution.** `createLinkResolver` resolves a target by its own rules: the shortest path
  wins, an extensionless target means the `.md` note first, and a relative target is read from the
  linking note's folder. The crate resolves links with the `LinkIndex` of `markdown-link`. Two
  cases differ: a folder-qualified target with no file in that folder, and a relative target that
  climbs out of the corpus. The conformance suite records both.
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
