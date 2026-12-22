---
"@osdlc/yaml-splice": patch
---

Fixed: how `!!float` digits are read, and edits that were written wrong or threw a `TypeError` instead of an `EditError`. The README and TSDoc are corrected too.

- `!!float` on plain digits reads as a float: `!!float 3` is `3`, as the crate reads it, and as a key its text is the number's (`!!float 03` is `'3'`). It read as a string, so a `Set` to `'3'` changed nothing. On a sequence item or inside a flow collection the tag stays, so a string of digits set there is now refused as `InvalidResult`; it was written after the tag, where it reads as a float.
- A `Date`, a `Set`, a `RegExp`, a typed array, a boxed string or another built-in object in a value, and an object with a `Symbol.toStringTag`, is refused as `InvalidEdit`. A built-in was written as `{}`, or as a mapping of its indices. The types already ruled these out.
- A hole in a sparse array is refused as `InvalidEdit`, in the edits, a path or a value. It threw a `TypeError` or gave another code.
- A path segment with no string form, such as `Object.create(null)`, is refused as `InvalidEdit`. It threw a `TypeError`.
- The messages of a nested `AmbiguousKey` and of a sequence with an empty item no longer say what is not so: a nested key was called top-level, and anchored and tagged items are edited.
