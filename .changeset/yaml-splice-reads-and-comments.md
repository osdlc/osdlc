---
"@osdlc/yaml-splice": patch
---

Fixed: comments that an edit lost, edits that were refused for no reason, and text that was read or written wrongly. The Rust crate `yaml-splice` has the same fixes, and both run the same new cases.

- A `Set` or `SetPath` over a block value keeps the comment on the key's own line, `tags: # sorted` or `text: | # why`. It was dropped.
- A `SetPath` inside a flow collection that replaces a value holding a comment is refused as `UnsupportedPath`. The comment was dropped. A `#` in a quoted string of a nested flow collection no longer keeps the collection from being removed.
- `SetPath` works on a sequence item that is a block scalar, on an anchored item that starts a sequence at its key's own column, on a key in a flow collection that has no value (`{a, b: 1}`), and after a non-ASCII anchor name. They were refused, or indented too far.
- A key whose value is only an anchor or a tag (`a: &x`, `a: !!null # note`), and a mapping that ends in `? key`, can be set and removed, and the comment and the last line break stay.
- An anchor or a tag on a sequence item is dropped when the item becomes a mapping or a sequence on the same line. It ended up on the first key.
- Removing or renaming a key that a flow mapping with a `<<` does not hold itself is refused, as in a block mapping below the root.
- A NUL in a document is `invalid_yaml`. It was read as text.
- An alias of an anchor that a node inside the anchored one defines again (`&x [&x 1]`, then `*x`) reads as the inner node, the later of the two. It read as the outer one.
- A string with U+FEFF anywhere in it is written double-quoted, not only one that starts with it, and a string with a line break is written on one line inside a flow collection. The second was refused.
- `changed` is `false` when a value differs but is written as the bytes that are there.
- A new key goes in the right column after a first key with an anchor, a tag or a `?`, and a string such as `---` can be set in a flow collection. Both were refused.
