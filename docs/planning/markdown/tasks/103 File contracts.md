---
number: 103
title: File contracts
detail: required files, allowed extensions
status: doing
type: functional
milestone: "[m-spec](../milestones/m-spec.md)"
prs:
  - "[osdlc/osdlc#1196](https://github.com/osdlc/osdlc/pull/1196)"
---

File structure contracts in corpus-schema: a corpus or a type says which files must exist, which
may exist, and which file extensions are allowed. Not designed yet. It comes after the design of
body contracts ([57 Body contract](57%20Body%20contract.md)), which is discussed first.

## First step: the other files a type allows

Agreed 2026-12-05, and built: the spec's Other files section, the validator and four conformance
cases hold it. A type lists, by pattern, the files its folder may hold besides its records. It
is one keyword at the root of the type's schema, with two lists:

```yaml
# _schema/methods/methods.schema.yaml
x-files:
  type: ["README.md", "*.png"]
  record: ["*.sql", "*.py", "results/*.csv"]
```

- **Other files** are every file under the type's folder of records that is not a record.
- **`record`** covers the files a record folder owns: every file under it but the record file.
- **`type`** covers the rest: files that no record folder owns, such as a README, attachments and
  the files in a `_` folder.
- **A list that is present allows only what it names.** A file at that level that matches no
  pattern is an error at that file. An empty list allows no file. **A list that is absent allows
  any file** at that level, as today. With no `x-files`, both levels are free.
- **It only allows.** It does not say that a file must exist. That is the rest of this task.
- **Patterns.** `*` matches any characters but `/`, `?` matches one, and `**` as a whole path part
  matches any number of parts. Matching is case-sensitive. These are mdbase's glob rules (chapter
  02). A pattern with no `/` matches a file's name at any depth, as in `.gitignore`. A pattern with
  a `/` matches a path. For `record`, the path starts at the record folder, so `results/*.csv` means
  the same in every record. For `type`, the path starts at the type's folder.
- **A child narrows.** A file must be allowed by every type up the chain that has the list, each
  checked alone. A child cannot allow a file that a parent's list leaves out.
- **It needs no new level.** It is a schema keyword, so it works wherever a type has a schema.
- **`formats` is untouched.** It still says which formats a record may have.

## Where it stands

Today `formats` in the root file limits record formats only. Narrative may be any file, anywhere.
`x-record-file` names a record folder's record file, and nothing says what else the folder holds.

An earlier sketch of the whole feature, not agreed. Each rule sits where its scope is:

- **On the type, for one record folder.** It belongs in the type's schema, so a profile can ship
  it. Shaped like JSON Schema's `required` and `additionalProperties`:

  ```yaml
  # _schema/methods/methods.schema.yaml
  x-files:
    required: [query.sql]
    optional: ["results/*.csv", "*.py"]
    additional: false
  ```

- **In the root file, for the whole corpus:**

  ```yaml
  files:
    extensions: [md, yaml, png]
    required: [README.md]
  ```

A known gap: `extends` brings types, not root-file settings. So a profile cannot say that every
corpus built on it must hold a `decisions/` folder and a README. That would be a new kind of
inheritance.

## Open questions

1. **What must exist?** "Files of certain types have to exist" can mean any of these:
   - files beside a record in its record folder, such as `query.sql` beside a method;
   - narrative files in the corpus, such as a README at the root or in each type folder;
   - type folders, such as `tasks/` and `decisions/`;
   - records: one or more records of a type, or a record with a given id.
2. **Can a profile impose corpus-level rules** on the corpora that extend it?
3. **Must it work on a plain folder with no root file?** If so, file structure becomes its own
   spec beside corpus-schema, as markdown-contract is. If not, it stays as keywords in the type
   schema and the root file.
4. **Allow or disallow?** Is the extension rule a list of allowed extensions, a list of refused
   ones, or both? Does it cover narrative, files in record folders, or every file?
5. **How does it meet `formats`?** `formats` already lists record formats. One key could replace
   both, or the two could stay apart.
6. **Are globs needed?** `x-files` above uses path patterns. corpus-schema has no pattern language
   for paths today.
