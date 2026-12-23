---
"@osdlc/config-layers": patch
---

Fixed:

- `setPath`, `unsetPath` and `reconcileYaml` keep a line of spaces inside the edited section as it was. In a block scalar, losing its indent changed the value.
- A nested `setPath` or `unsetPath` that would change another value now throws, as a top-level one does. One that removed an anchor (`&a`) an alias elsewhere uses returned a document that does not parse or pointed the alias at another anchor of that name, and a line of spaces after a removed key could join the block scalar above it.
- `migrate` renders the document again, as documented, when a section uses an anchor name both before and after defining it again. It threw a `ReferenceError`.
- `setPath` with `__proto__` as a key under a scalar or a flow mapping sets that key. It could remove the section.
- The machine file's `write` follows a relative symlink that sits in a symlinked directory to the right file. It wrote a new file elsewhere, or threw `WriteConflictError` when given an etag.
- `ConfigHandle.migrate` rewrites the file a symlinked project file or overlay points to. It replaced the link with a regular file.
- The machine file's loader reports a file it cannot reach, such as one in a directory without search permission, as `unreadable`. It read as missing, with no issue. A migration step that throws gives the defaults and one `invalid` issue; `load()` used to throw, and `write()` could not replace the file.
- `keyExists`, `leafSchema` and `resolveKeyPath` no longer take an inherited name such as `constructor` for a key.
- `jsonSchemaOf` also strips `title`, `examples`, `deprecated`, `enforcement`, `label`, `help`, `control`, `hidden`, `secret`, `stability` and `deprecation`, and keeps a definition (`$defs`) that has the name of a meta key.
- The scaffold and starter files quote a string that holds a line break or starts with `?`, and a key that is not a plain word or that YAML reads as `null`, `true` or `false`. They write a transformed field under a `.prefault()` object as the file would hold it, and keep the notes and detected entries of a record that has no default.
- `omitPath` returns the same object when a nested path does not resolve, as its documentation says.
