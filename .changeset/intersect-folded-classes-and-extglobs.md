---
"@osdlc/intersect": patch
---

Fixed: overlaps that were missed, and an extglob that was read as text. The Rust crate `glob-intersect` has the same fixes, and both run the same new cases.

- With `caseInsensitive`, `intersects` and `witness` find the overlap of a negated class whose range covers `A` to `Z` and so rules out `a` to `z` too. ``[!\0-`]`` (from NUL to the backtick) and `?` share `{`. They said there was none.
- They find the overlap of a class with a range that ends at U+D7FF, just below the surrogates.
- An extglob that holds a `/`, such as `+(a/b)`, throws `UNSUPPORTED_SYNTAX`, as the README says of extglobs. It was read as plain text, so it matched only a path spelled that way. To match that text, escape the `(`.
- The message of an `UNSUPPORTED_SYNTAX` error names the whole pattern for a number range or an extglob, as it did for the other kinds. It named one segment.
