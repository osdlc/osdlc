# @osdlc/corpus-schema

## [Unreleased]

## [0.11.0] - 2026-12-28

### Changed

- 2619549: **Breaking:** an `x-files` pattern that meant the characters `{n}` now matches digits.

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

## [0.10.1] - 2026-12-27

### Changed

- Updated dependencies:
  - @osdlc/markdown-link@0.13.0

## [0.10.0] - 2026-12-25

### Changed

- 513c6ea: validate: a profile can ship cross-record rules. A package names a module in package.json (`"corpus-schema": { "rules": "./rules.js" }`) that exports `check(corpus)` and returns problems. After a corpus passes schema validation, `validate` runs the rules of every corpus it extends, at any depth, and reports their problems in the usual `<file>: <field>: <message>` form, as errors or warnings. `--no-rules` skips them. New experimental exports `runRules`, `Problem` and `RulesReport`. Rules come only from `extends` packages, and the spec says a validator may leave them out.
- Updated dependencies:
  - @osdlc/markdown-link@0.12.2

## [0.9.1] - 2026-12-23

### Fixed

- ff49a51: what is checked and written, with corrections to the README, the guide and TSDoc.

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

## 0.9.0

### Minor Changes

- ea5311a: Breaking: types move to `_schema/`. A type is now a folder in `_schema/` at the corpus root that holds its schema file, `_schema/tasks/tasks.schema.md`, and its records sit in the type folder, the folder at the corpus root with the type's name. A schema file left in the folder of its records, `tasks/tasks.schema.md`, is an error that names the fix. `corpus-schema migrate [<folder>...]`, and `migrateCorpus(root)` in the library, move a corpus to the new layout: they move each schema file, rewrite the relative links the move would break, and mark a type whose folder held only its schema file. Run `migrate` on each corpus, then `sync` for the `_references/` copies.
  
  `x-abstract`, a new schema keyword: a type with no type folder says `x-abstract: true` at the root of its schema. A type with no type folder and no `x-abstract: true` is an error, and so is a type folder whose type says it. So a type folder that is renamed is reported, not left unchecked. `newRecord` refuses an abstract type, and a loaded type has `abstract`.
  
  A folder in `_schema/` with no schema file named after it is an error, and so is a corpus nested in `_schema/`. Other files in a type's `_schema/` folder are narrative. With `uses`, the error for a type that also has a schema is now reported for a type in `_schema/` named after the used type.

## 0.8.1

### Patch Changes

- Updated dependencies [78c3f81]
  - @osdlc/markdown-link@0.12.0

## 0.8.0

### Minor Changes

- 2e6ae37: `x-files`, a new schema keyword: a type lists, by pattern, the files its type folder may hold besides its records. It has two lists. `record` covers the files a record folder owns, with paths from that folder, and `type` covers every other file that is not a record. A list that is present allows only what it names, an empty list allows no file, and a list that is absent leaves its level free. In a pattern `*` and `?` match within one path part and `**` matches any number of parts; a pattern with no `/` matches a file name at any depth. A file must pass the list of every type up its chain, so a type built with `x-extends` or `uses` can only narrow. A file that matches no pattern is an error: `<file>: (file): matches no pattern in x-files.record of type <type>`. Corpora with no `x-files` are checked as before.

## 0.7.0

### Minor Changes

- 0a7762c: new: a `corpus-schema new [--folder] [--json <data>] <corpus> <type> <id>` verb that writes a record skeleton from its type's schema: every required field, with `const` and `default` values, a `<a | b>` placeholder for each `enum`, and required objects built out, across `x-extends` and `uses`. It checks the id against the id rules and `x-id-pattern`, and refuses a taken one. With `--json` the fields fill the skeleton and the record is validated before it is written. The library exports `recordSkeleton(root, type)` and `newRecord(root, type, id, options)`.

## 0.6.0

### Minor Changes

- fb0034a: `x-ref` and `x-ref-form` may sit at any depth: on a property of a nested object, on the items of a list nested in one, and on a list of objects' own properties, such as `hasEvidenceLines[].hasEvidenceItems[]`. Each value is checked as a top-level one is. An error line names the field with its path, such as `lines.0.items`. In `loadCorpus()`, a reference's `field` is the dotted property names and its `pointer` the full JSON Pointer, such as `/lines/0/items/1`. Other positions, such as under `allOf`, are still an error.
- f9fc6f0: Add `corpus-schema types [--out <file>] <folder>` and `generateTypes(model)`: TypeScript types for a corpus's records, generated from its type schemas. One interface per type with the fields of the whole `x-extends` chain, `Ref<T>` for `x-ref` fields, and a `CorpusTypes` map from type name to interface.

### Patch Changes

- 3e9f995: validate: a file outside a record folder that fails as a record now gets a hint when it may be supporting data. That means it sits in a subfolder with no record file, or is a `.yaml`/`.json` file among mostly `.md` records. The hint says to add the record file (or set `x-record-file`) or to move the files under a `_` folder, and stays on the error's line. The `.yml` error gets one too. Messages only: which files are records is unchanged.

## 0.5.3

### Patch Changes

- 3e9f995: validate: a file outside a record folder that fails as a record now gets a hint when it may be supporting data. That means it sits in a subfolder with no record file, or is a `.yaml`/`.json` file among mostly `.md` records. The hint says to add the record file (or set `x-record-file`) or to move the files under a `_` folder, and stays on the error's line. The `.yml` error gets one too. Messages only: which files are records is unchanged.

## 0.5.2

### Patch Changes

- Updated dependencies [c2c14f1]
  - @osdlc/markdown-link@0.11.0

## 0.5.1

### Patch Changes

- Updated dependencies [8694223]
  - @osdlc/markdown-link@0.10.0

## 0.5.0

### Minor Changes

- cc900b3: `loadCorpus(root)` returns one corpus as plain data, so a site build, a query tool or a server can
  work from it without parsing anything again. The model holds the corpus (name, level, identity,
  version, and the errors and warnings `validateCorpus` reports), each type (its own schema, its
  flattened schema, its chain, where it comes from, and its fields with their `x-ref`), and each
  record (id, type, path, format, data, Markdown body, record folder and its files). Every value of
  an `x-ref` field and every body link to a record is resolved to its target, or carries the reason
  it names none, and each record lists what points at it. Records of referenced corpora are in the
  model too, by prefix, each corpus once. The model has a fixed order and survives
  `JSON.stringify`. A corpus with errors still loads, with `valid: false` on the records that have
  them. `getCorpus`, `getType`, `recordsOf`, `getRecord` and `resolveTarget` look things up in a
  model. `loadCorpus` writes nothing and does not need the `_references/` copies. These exports are
  experimental. `validateCorpus` reports what it did before.

## 0.4.0

### Minor Changes

- 3d0f6d7: The root file is now `<name>.corpus-schema.md`, `.yaml` or `.json`, one per folder, and `<name>` is
  the corpus's name: lowercase letters, digits and `-`. The folder's name no longer matters, so the
  name survives a folder rename, a copy under `_references/<prefix>/` and a package subfolder. A bare
  `corpus-schema.md` is no longer a root file: rename it to `<name>.corpus-schema.md`. A report's
  `name` is the root file's `<name>`.
  
  Type folders sit at the corpus root only. A folder below the root that holds a schema file named
  after it is an error, and its files are not its records.
  
  A wikilink must hold a path relative to the file that holds it, as a Markdown link does, such as
  `[[../harnesses/Claude Code]]`. The extension of a record may be left out, and the case must match.
  Such a wikilink gets no warning, and `validate --fix` leaves it as it is. A bare name, such as
  `[[oats]]` or `[[P-0002]]`, is a warning, so `validate --strict` fails on it. It is looked up by
  path suffix, or by record id, and `validate --fix` rewrites it as a relative Markdown link. A
  wikilink path into a copy's own `_references/` is an error: a wikilink reaches only the corpus and
  the corpora it references directly. Fields with `x-ref-form: id` or `wikilink` keep bare ids.
  
  A corpus can name other corpora in its root file, under three new keys, each for one purpose.
  
  - `extends` maps a prefix to a parent whose types the corpus builds on: an npm package name, found
    as Node finds it from the corpus folder (with an optional `"corpus"` field in its package.json),
    or a `./` or `../` path. A parent's types are named `<prefix>/<type>`. Its records are not
    brought in, so a local record may share a parent record's id, and a link into a parent is an
    error. `extends` needs level 2.
  - `references` maps a prefix to a corpus whose records the corpus links to, in the same source
    forms. Links, `x-ref` links and references by id or wikilink may point at its records. Its types
    can be `x-ref` targets, but not built on. `references` works at level 1 and level 2. A type
    through further references is named by the path, such as `team/org/principles`.
  - `uses` lists parent types (`[sdlc/tasks, sdlc/decisions]`, or `sdlc/*`) that local folders hold
    as they are: a folder at the corpus root named after the type, with no schema file, holds its
    records. A deeper folder gets no type from `uses`. A schema file in such a folder, or two used
    types with one name, is an error. A root folder with no schema file that is not in `uses` and is
    named like a parent type warns.
  
  A prefix sits in one key. Named corpora load transitively, and a cycle is an error. Each named
  corpus is validated by its own rules, and one with errors is an error of the corpus that names it.
  
  The new `corpus-schema sync [<folder>...]` command, and `syncCorpus`, write a copy of each
  referenced corpus into `_references/<prefix>/`, with its own `_references/` nested inside, and
  remove stale files. `extends` gets no copy. Links into `_references/` resolve in the installed
  corpus. `validate` checks that the copy matches and says to run `sync` when it does not, and never
  writes the copy. A corpus needs a copy only when one of its files links into it, or a `wikilink`
  reference names one of its records. `sync` writes nothing when a named corpus does not resolve or
  has errors, a cycle included, and it replaces a path that turned from a folder into a file or
  back. `_references/` holds no local types or records, and `findCorpora` does not search it.
  
  Corpora, types and records in packages have an identity: a package URL (purl), such as
  `pkg:npm/%40osdlc/corpus-profile-claims#statements`. Types with one identity are one type, so two
  installed copies of one package at one version give one type for `x-ref`. A record reached through
  two chains of references is one record, taken through the shortest chain. Each corpus appears at
  one version across the whole graph, and two versions are an error. A schema's new `x-identity`
  key, when present, must be its type's unversioned identity. `CorpusReport` gains `identity` and
  `version`. The new experimental exports `npmPackageUrl`, `packageUrl` and `PackageUrl` build
  package URLs.
  
  A schema's new `x-extends` key builds a type on a parent's type (`org/principles`) or a local type.
  The chain's fields are merged before a closing keyword applies: a type's
  `additionalProperties: false` or `unevaluatedProperties: false` admits the root-level `properties`
  and `patternProperties` of every type up its chain, so a closed child does not have to list its
  parent's fields. A record still passes every schema up the chain, so a field the child declares
  again keeps the parent's rules. A parent with `additionalProperties: false` admits no new fields,
  and a child that declares one gets an error at that field. `x-ref` accepts records of types that
  extend or use the named type.
  
  `x-ref` can list several types, as in `x-ref: [tasks, decisions, milestones]`. A record of any of
  them, or of a type that extends one, matches. The single name still works.
  
  The new `x-ref-form` keyword, beside `x-ref`, says how a value names its record: `link` (the
  default, a relative link), `id` (a bare id such as `T-0012`) or `wikilink` (`"[[N-0001]]"`). An id
  resolves among the matching records of the corpus and of every corpus it references, at any depth,
  matching ignoring case and Unicode composition. A `wikilink` value, like any wikilink, reaches
  only the corpus and the corpora it references directly. No match, or more than one, is an error.
  An `id` or `wikilink` field is not checked as a link, gets no wikilink warning, and
  `validate --fix` leaves it as it is.
  
  With `x-id-pattern`, a record's id is the longest part of its name, ending before a `-`, that the
  pattern matches: `P-0002-be-kind.md` has the id `P-0002`. A name the pattern matches whole keeps it
  as its id. A record's data may hold `id`, which must then be the record's id. A reference by id may
  also give the whole file name. The new `x-record-file` schema keyword, such as `README.md`, makes a
  folder holding that file a record folder, named by its folder. A folder in a type folder whose name
  starts with `_` holds narrative. A `null`
  `x-ref` value refers to nothing. Links in a schema are checked only in `title`, `description` and
  `$comment`, so a `pattern` or `enum` value holding `[[` is not read as a wikilink.
  
  The new `validate --strict` flag fails a corpus that has warnings, as if they were errors.
  
  `x-ref` messages name the type as "a record of type org/principles", in place of "a org/principles
  record". A field whose `x-ref` names no type is an error in the schema only: its values are not
  checked as well.

## 0.3.0

Not published. Its changes were released as 0.4.0.

## 0.2.1

### Patch Changes

- Updated dependencies [e7a4300]
  - @osdlc/markdown-link@0.9.0

## 0.2.0

### Minor Changes

- ab1aa21: Record folders. A folder inside a type folder that holds a record named after it, such as `methods/Survey/Survey.md`, is one record with the folder's name as its id. Every other file under the folder belongs to the record: it is not a record and is not checked. Links from the record to those files resolve, as do links into another record's folder. A record folder inside another one is an error, reported as `<folder>: (folder)`. A folder with no record named after it stays a plain folder, as before. The spec states this as part of level 1.

## 0.1.0

### Minor Changes

- 45562f5: First release, moved from osdlc/skillwright, where it was called markdown-db. A validator for version 0 of the corpus-schema spec (`packages/conformance/corpus-schema/SPEC.md`): what a corpus, a folder of notes, declares about itself in a `corpus-schema.md` root file. Typed records are kept as Markdown, YAML and JSON files, with a JSON Schema per type, and are checked against the schemas, ids, links and `x-ref` references the folder holds.
  
  - `findCorpora(dir)` finds every corpus at or below a folder by its root file. It throws a one-line error when a folder outside every corpus cannot be read. `validateCorpus(root, { fix })` returns a `CorpusReport`: valid `records` and their `files` by type, then id, and `errors`, `warnings` and `fixed`. With `fix`, it first rewrites each wikilink it can resolve as a relative Markdown link. A file or folder it cannot read is an error in the report, not a throw.
  - The spec has levels: 1 for a root file and types with optional schemas, 2 for a schema on every type. A root file may state `level: 1` or `level: 2`, and the report gives it as `level`. At level 2 an untyped type is an error. The root keys `dialect` and `profiles` are reserved: they warn that they are not checked yet, not that they are unknown.
  - For tools that write records: `idProblem(id)`, `fold(s)`, `markdownLink(text, path)` and `encodePath(path)`, the rules the validator reads with.
  - The `corpus-schema validate [--fix] <folder>...` command prints one `<file>: <field>: <message>` line per problem and exits 1 on any error. A problem that is not in one field names a word in parentheses as its field, such as `(data)` for frontmatter that does not parse, with the line and column. A symlink in a type folder is not followed and warns.
