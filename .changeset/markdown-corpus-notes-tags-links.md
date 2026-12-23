---
'@osdlc/markdown-corpus': patch
---

Fixes in the scan and in link resolution:

- A file named `Note.MD` is read as a markdown note. It was listed as an attachment, with no frontmatter, tags or links, and `includeNonMarkdown: false` left it out.
- When a folder-qualified target such as `[[b/note]]` matches more than one file, the shortest path wins, as it does for a plain name. The first match in index order won before.
- `[[TODO]]` resolves to a note such as `docs/TODO.md` before a file `TODO` with no extension at the vault root, as it already did for such a file in a folder.
- A frontmatter or supplied tag with no name (`''` or `'#'`) is left out. `tags: 2024` gives the tag `2024`, as `tags: [2024]` does.
- Frontmatter with an unknown YAML tag (`!custom`) or a list as a key no longer emits a process warning for each note.

The docs now say that a file that is not markdown can have backlinks, and that `ctime` is the creation time. They also list every recorded difference in link resolution from the Rust crate.
