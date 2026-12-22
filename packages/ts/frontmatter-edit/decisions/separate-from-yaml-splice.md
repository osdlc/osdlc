# A separate package from yaml-splice

## Decision

`@osdlc/frontmatter-edit` is its own package. It is not part of `@osdlc/yaml-splice`.

## Why

`@osdlc/yaml-splice` edits any YAML mapping on bytes, by path, with rename, and it has a Rust twin and a conformance family. This package has a narrower job: it edits the top-level keys of a whole Markdown note.

- It takes a note, not bare YAML. It finds the fences with `@osdlc/frontmatter-lossless` and adds a block to a note that has none.
- It prints a new value in the style of the block: flush or indented lists, single or double quotes. yaml-splice has its own rules for rendering a value.
- It has no Rust twin. Putting it in yaml-splice would pull it into that family's cases and its two implementations.

## Consequences

- A caller that needs nested keys or rename uses yaml-splice.
- The two packages may print the same value in different styles.
