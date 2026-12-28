---
"@osdlc/corpus-schema": minor
---

**Breaking:** an `x-files` pattern that meant the characters `{n}` now matches digits.

**Breaking:** `CorpusModel` and `LoadedCorpus` have a new required member, `problems`. Code that builds one by hand, such as a test double, must add it; `[]` means none.

Added:

- `x-files` entries can give the files they match a schema: `{ files: "item-{n}.md", schema: { $ref: "#/$defs/item" } }`. The frontmatter of a matching `.md` file, or the whole of a `.yaml` or `.json` one, is checked against it.
- `{n}` in an `x-files` pattern matches a number.
- `x-files.no-record` names the files a folder with no record may hold, so a folder that a failed run left is no longer an error.
- `validateCorpus` and `loadCorpus` return `problems`: each error and warning as data, with a stable `code`, `file`, `field`, `path` and `message`. New experimental types `ValidationProblem` and `ProblemCode`. `errors` and `warnings` are still lines of text.
- `recordSkeleton` takes the values already known. It and `newRecord` add the fields of the `then` or `else` those values settle.

Fixed:

- `new`, `recordSkeleton` and `newRecord` find a type that `uses` gives before its folder exists. `new` and `newRecord` make the folder.
- The warning for a file `--fix` leaves as it is has a field, `(data)`, like every other line.
- A field that `unevaluatedProperties: false` refuses is named in its error line, which had `(data)` there, and each one has its own line. The message says that the field is unknown or belongs to a rule that did not pass, such as a `then`, because the keyword refuses both.
