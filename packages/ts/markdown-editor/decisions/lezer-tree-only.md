# Every decision reads the Lezer syntax tree

## Decision

Every live-preview decision comes from the syntax tree that
`@codemirror/lang-markdown` builds (`syntaxTree(state)`). The Obsidian dialect
(wikilinks, embeds, tags, highlights) and math are Lezer markdown extensions of
that parser. The package has no markdown parser of its own and takes none on.

Two kinds of regex stay. A small match around the cursor decides whether an
autocomplete trigger fires, and a match inside a node's own text classifies
content the tree already found (the `[!type]` opener of a callout, for
example). Neither finds structure.

## Why

A second parser would disagree with the first on edge cases: a tag in a code
span, a table inside a blockquote, a link whose destination holds a bracket.
The disagreement shows as a decoration on text that is not a link, or a command
that edits the wrong bytes. One tree means the editor, the commands and the
anchors agree about what a note contains, and a parser fix in Lezer reaches all
of them.

The tree is also what keeps writes exact. A command that knows the node's range
replaces that range and leaves every other byte alone (the swap writer).

## Consequences

- A new construct is a Lezer extension in the `syntax` of an `EditorPlugin`,
  never a scan over the document string.
- Decoration builders accept a partly parsed tree on a large document and
  recompute as the parse advances. They do not force a full parse.
- The `#tag` rule comes from `@osdlc/markdown-tags`, so the editor and the
  renderer find the same tags.
- A change that adds a structural regex needs a new decision that replaces this
  one.
