---
'@osdlc/corpus-schema': patch
---

Fixed: what is checked and written, with corrections to the README, the guide and TSDoc.

Links:

- A Markdown link whose text wraps onto the next line, or whose title is in parentheses, is now checked. A broken one used to pass, so a corpus can get new errors. An escaped link, `\[text](path)` or `\[[target]]`, is no longer read as one.
- `validate --fix` and `migrate` no longer rewrite a link in a schema outside its prose keywords, such as the `default` of an `x-ref` field or an `enum` value. That changed the schema. `validate` no longer checks a `title` or `description` inside such a value.

Records:

- `new`, `recordSkeleton` and `newRecord` keep the value a base type gives a field when a type built on it requires, describes or narrows that field again. It became an empty string, so `new --json` refused a good record.
- Of a `oneOf` or `anyOf`, they take the branch that fits the field's `const`, `default` and other rules. They always took the first, even over a `default`.
- `new` and `newRecord` refuse an id whose file would be no record, such as a record folder whose name starts with `_`, or the type folder's own `x-record-file`.

Types:

- `generateTypes` allows `null` in a list of references whose items may be null, and types an object with `patternProperties` as open. With `additionalProperties: false` it came out as `Record<string, never>`.

Other:

- A dot file named like a root file, such as the `._x.corpus-schema.md` macOS writes, no longer marks a corpus.
- `sync` updates a copy that took the read-only mode of its source.
- `migrate` gives a type with no records `x-abstract: true` when its schema said `x-abstract: false`.
- An error line names a field with `/` or `~` in its name as it is written, not as `~1` or `~0`.
- `corpus-schema types` reports a folder it cannot read in one line, not as a stack trace. A `package.json` that holds `null` no longer throws.
- `packageUrl` lowercases a GitHub name whatever the case of `type`, and `formats: [[md]]` is an error.
