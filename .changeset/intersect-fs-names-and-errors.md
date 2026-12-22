---
"@osdlc/intersect": patch
---

Fixed: `./fs` skipped files and could read the wrong folder, and some arguments of the wrong type gave a plain `TypeError`.

- `filesInScope` and `resolveIntersection` list the files under a directory whose name holds a line break. They left them out, with no error.
- On Linux and macOS, a `cwd` with a `\` in its name is that directory. The `\` was read as `/`, so `x\y` listed `x/y`, or threw `IO_ERROR` when there was no such directory.
- `index()` given something other than a list of entries, a `cwd` that is not a string, and the `./segments` functions given something other than arrays of strings (a glob string, for example), throw `IntersectError` with code `INVALID_ARGUMENT`, as the README says.
- The `INVALID_ARGUMENT` message for an array of strings no longer says that the array holds a non-string element.

The docs now also say that `[...]` does not match a leading `.` by default, that an unclosed `{` counts towards the nesting limit, and why `witness` skips a path that ends in an empty segment.
