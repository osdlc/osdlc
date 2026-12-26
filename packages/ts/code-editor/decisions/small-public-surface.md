# A small public surface, all experimental

## Decision

The core exports what a host uses to build an editor or a diff of its own. These stay internal: the
annotation and predicate that tell a new `content` from an edit, the field that keeps a file's line
breaks, the facet that `:w` saves through, the functions that build the diff's
decorations and gutter text, and the "No newline at end of file" text. Every export is
`@experimental`.

## Why

The internal ones only make sense inside `CodeSurface` or `codeDiffLines`. A smaller surface is
cheaper to keep. The API has had few users, so it may still change.

## Consequences

- A test checks the README's lists of experimental exports against the `@experimental` tags.
- Making an export stable needs a CHANGELOG entry.
