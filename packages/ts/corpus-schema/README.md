# @osdlc/corpus-schema

Facts kept as notes drift. A field gets misspelled, a link points at a file that was renamed, and
nothing notices. This package checks a folder of such notes the way a database checks its rows:
each record against its type's JSON Schema, and each link and reference against the files that
exist.

It is for people and tools that keep typed records as Markdown, YAML and JSON files in a folder,
edit them as plain notes (in Obsidian, on GitHub, in an editor) and want CI to catch mistakes. The
format is the [corpus-schema spec](https://github.com/osdlc/osdlc/blob/main/packages/conformance/corpus-schema/SPEC.md),
version 0. A corpus, a folder of notes and the files they link to, declares what it holds in a
root file, `<name>.corpus-schema.md` (or `.yaml`, `.json`), whose `<name>` is the corpus's name.
Each type has a folder in `_schema/` that holds its JSON Schema, and its records sit in the folder
at the corpus root with the type's name. Every rule this package checks comes from that spec or
from the corpus's own files.

The spec has levels. Level 0 is any folder of linked notes, and this package does not check it.
Level 1 adds the root file, type folders and records, with schemas optional. Level 2 gives every
type a schema. The root file can say `level: 2`, and then a type with no schema is an error.

It does not query notes or build an index of them: `loadCorpus` gives a tool that does the corpus
as data. Do not use it to check the structure of one Markdown document, or as a database for an
app with many concurrent writers. The comparison below names tools for those jobs.

## Install

```sh
npm install @osdlc/corpus-schema
```

`pnpm add @osdlc/corpus-schema` and `yarn add @osdlc/corpus-schema` work too. For the command line
alone, `npx @osdlc/corpus-schema validate <folder>`.

ESM only. Node.js 22 or later.

## A corpus

```text
evidence/
├── evidence.corpus-schema.md       the root file: `corpus-schema: 0`
├── _schema/
│   ├── harnesses/
│   │   └── harnesses.schema.md     the type "harnesses" and its JSON Schema
│   └── methods/
│       └── methods.schema.yaml
├── harnesses/                      the records of "harnesses": the folder has the type's name
│   ├── Claude Code.md              a record, id "Claude Code"
│   └── google/
│       └── Gemini CLI.md           records may sit at any depth in a type folder
└── methods/
    └── Survey/                     a record folder
        ├── Survey.md               the record, id "Survey"
        ├── count.py                these belong to the record
        ├── query.sql
        └── results/counts.csv
```

A type's schema sits in `_schema/<type>/<type>.schema.md` (or `.yaml`, `.json`). That folder may
hold other files about the type, and none of them is a record. The type folder is the folder at
the corpus root with the type's name: it holds the records.

A type whose corpus holds no records of it, such as a type others extend, has no type folder and
says so with `x-abstract: true` at the root of its schema. Any other type with no type folder is
an error, and so is a type folder beside `x-abstract: true`. That way a type folder that is
renamed does not quietly stop being checked. Git does not keep an empty folder, so a type that has
no records yet takes `x-abstract: true` until its first record.

A record folder is a folder in a type folder that holds a record named after it, such as
`methods/Survey/Survey.md`. It lets a record keep its own files beside it: here, the script, the
query and the CSV results of the method the record describes. Its other files are not records and
are not checked. The record links to them with relative links, such as
`[the counts](results/counts.csv)`, and those links are checked. A record folder inside another
one is an error. A folder with no record named after it, such as `harnesses/google/`, is a plain
folder of records.

A type's schema can say more about its records:

- `x-id-pattern` narrows the ids. The id is then the longest part of the name, ending before a
  `-`, that the pattern matches, so with `^P-[0-9]{4}$` the file `P-0002-be-kind.md` has the id
  `P-0002`. A record's data may hold `id`, and then it must be the record's id.
- `x-record-file: README.md` makes a folder holding `README.md` a record folder too, named by its
  folder: `decisions/D-0001-split/README.md` has the id `D-0001`. The type folder's own
  `README.md` documents the type.
- A folder whose name starts with `_`, such as `_attachments/`, holds narrative, not records.
- `x-files` says which other files the type's folder may hold, by pattern. See
  [Other files](#other-files).

### Other files

By default a type folder may hold any file besides its records. `x-files` in the type's schema
limits them, with one list for the files a record folder owns, one for the files of a folder that
holds no record, and one for the rest:

```yaml
# _schema/methods/methods.schema.yaml
x-files:
  type: ["README.md", "*.png"]
  record:
    - "*.sql"
    - "results/*.csv"
    - { files: "run-{n}.md", schema: { $ref: "#/$defs/run" } }
  no-record: ["failure.md", "index.md"]
$defs:
  run: { type: object, required: [status] }
```

With this schema, `methods/Survey/query.sql` and `methods/Survey/results/counts.csv` pass, and
`methods/Survey/notes.txt` is an error:

```text
methods/Survey/notes.txt: (file): matches no pattern in x-files.record of type methods
```

- `record` covers every file under a record folder but its record file. `type` covers the files
  no record folder owns: those in a `_` folder, the type folder's own `x-record-file`, and files
  that are not `.md`, `.yaml` or `.json`.
- A list that is present allows only what it names, and `[]` allows nothing. A `type` or `record`
  list that is absent leaves its level free.
- An entry with `files` and `schema` also checks the data of the files it matches: the frontmatter
  of a `.md` file, or the whole of a `.yaml` or `.json` one. A `$ref` points into the type's own
  schema file.
- `no-record` accepts a folder whose record was never written, such as one a failed run left:
  `methods/Pilot/` holding only `failure.md` is no error. The folder may hold only files the list
  names. Without the list, each `.md`, `.yaml` and `.json` file there is read as a record.
- In a pattern, `*` matches any characters but `/`, `?` matches one, `{n}` matches a number, and
  `**` as a whole part matches any number of folders. A pattern with no `/` matches a file name at any depth. A
  pattern with a `/` matches a path: from the record folder for `record`, from the folder
  itself for `no-record`, from the type folder for `type`.
- A type built on another with `x-extends` or `uses` can only narrow: a file must pass the list
  of every type up the chain.
- It only allows files. It does not require one to exist.

## References

`x-ref` in a schema makes a field a typed reference to records. It names a type, or lists several,
and a record of any of them, or of a type that extends one, matches:

```yaml
properties:
  successor: { type: string, x-ref: harnesses }
  depends_on: { type: array, items: { type: string, x-ref: [tasks, decisions] } }
  about: { type: string, x-ref: notes, x-ref-form: wikilink }
```

`x-ref-form` says how the value names its record:

| `x-ref-form`     | Value                             | Resolved                                    |
| ---------------- | --------------------------------- | ------------------------------------------- |
| `link` (default) | `"[Antigravity](Antigravity.md)"` | as a relative link, to a record of the type |
| `id`             | `T-0012`                          | by id, among the records of the type        |
| `wikilink`       | `"[[N-0001]]"`                    | by id, as `id` does; quote it in YAML       |

An id matches ignoring case and Unicode composition. A value may also give the whole file name
without its extension. A `null` value refers to nothing; the schema says whether it is allowed. An
`id` value reaches records of referenced corpora at any depth. A `wikilink` value reaches only this
corpus and the corpora it references directly. A field that refers by id is not checked as a link,
gets no wikilink warning, and `validate --fix` leaves it as it is.

A wikilink in a body or in any other field must hold a path from its file, as a Markdown link
does: `[[../harnesses/Claude Code]]`. A bare name, such as `[[Claude Code]]` from another folder or
`[[P-0002]]`, is a warning. The validator looks it up by path suffix, then by record id, and
`--fix` rewrites it as a relative Markdown link.

## Other corpora: extends, references and uses

A corpus can name other corpora in its root file, each under a prefix. Each one is a folder that
holds a corpus: an npm package, found as Node finds it from this folder, or a relative path.

- `extends` brings in types. A parent's types are named `<prefix>/<type>`, and a local type builds
  on one. Its records are not brought in. `extends` needs `level: 2`.
- `references` brings in records to link to. `sync` copies each referenced corpus into
  `_references/<prefix>/`, unless the reference is [in place](#records-in-place), and links and
  `x-ref` fields may point at its records. Its types can be
  named as `x-ref` targets, read-only. `references` works at any level.
- `uses` lists parent types that local folders hold as they are, with no schema file.

```yaml
corpus-schema: 0
level: 2
extends:
  sdlc: '@osdlc/corpus-profile-sdlc' # types, by package name
references:
  org: ../org-principles # records, by a path from this folder
uses: [sdlc/tasks, sdlc/decisions] # or sdlc/*
```

A prefix sits in one key. One corpus may sit under two prefixes, one in each key, to give both its
types and its records.

A package's corpus is the package folder, or the folder its `package.json` names in a `"corpus"`
field. A corpus package lists the corpora it extends or references as `peerDependencies`, with a
range, so the project installs one copy of each. pnpm and npm 7 or later install peers:

```json
{
  "peerDependencies": { "@osdlc/corpus-profile-claims": "^0.3.0" },
  "devDependencies": { "@osdlc/corpus-profile-claims": "^0.3.0" }
}
```

A project's own corpus lists them as `dependencies` or `devDependencies`. A git dependency, such as
`"acme-principles": "github:acme/principles#v3"`, suits a private corpus with no registry.

### Types: x-extends and uses

A local type builds on a parent's type with `x-extends` at the root of its schema. The fields add up
first: a type's `additionalProperties: false` or `unevaluatedProperties: false` admits its own
fields and those of every type it extends, as their root-level `properties` and
`patternProperties` declare them. A record then passes every schema up the chain, so a child can
add fields and tighten rules but not loosen them. A field the child declares again must still pass
the parent's rules for it, and a parent with `additionalProperties: false` admits no new ones:

```yaml
# _schema/rules/rules.schema.yaml
x-extends: sdlc/principles
additionalProperties: false # admits the parent's fields and team
properties:
  team: { type: string }
```

A folder at the corpus root named after a type in `uses` holds records of that type as it is:
`tasks/T-0001.md` is an `sdlc/tasks` record. A deeper folder, such as `notes/tasks/`, gets no
type from `uses`. The corpus must define no type of that name in `_schema/`; to add fields, take
the type out of `uses` and write `x-extends`. A folder named after no type, and not in `uses`, is
plain narrative. At the root, it warns when it holds notes and its name is one or two
letters from a parent's type, such as `task/` for `sdlc/tasks`.

`x-ref: sdlc/tasks` matches records of local types that extend or use `sdlc/tasks`, and records of
that type in referenced corpora. A type a referenced corpus reaches through its own references is
named by the path: `team/org/principles`.

### Records: references and the copy

To link to another corpus's records, name it in `references` and keep its copy in the corpus:

```sh
corpus-schema sync
```

`sync` writes `_references/<prefix>/`, a byte-for-byte copy of each referenced corpus with its own
`_references/`, and removes stale files. Commit the copy. Links such as
`[Be Kind](../_references/org/principles/Be%20Kind.md)` then work in Obsidian and on GitHub, and
`validate` resolves them in the installed corpus. `validate` never writes the copy. When the copy
is missing or differs, it says to run `corpus-schema sync`. A corpus needs the copy only when one
of its files links into it, or a `wikilink` reference names one of its records. A reference by id
needs no copy.

### Records in place

Corpora that sit side by side in one repository, such as one per work item, can link to each other
with no copy. Flag the reference `in-place`:

```yaml
corpus-schema: 0
references:
  item-101: { source: ../item-101, in-place: true }
```

A link then goes straight to the other corpus's file, `[R-1](../../item-101/results/R-1.md)`, and is
checked as a local link is, `x-ref` included. The two may name each other: a cycle is allowed when
every reference in it is in place. `sync` writes nothing for one. The source must be a relative path.
Each corpus is validated by itself, so the other corpus's own errors are not repeated here.

### Identity

A corpus in a package has an identity: its package URL ([purl](https://github.com/package-url/purl-spec)),
such as `pkg:npm/%40osdlc/corpus-profile-claims`. A type adds `#<type>` and a record
`#<type>/<id>`. Types with one identity are one type, so two installed copies of one package at
one version give one type for `x-ref`. A record reached through two chains of references is one
record. A corpus graph holds each corpus at one version, and two versions are an error. A schema
may state its type's identity in `x-identity`, and then it must match.

## Command line

```sh
corpus-schema validate [--fix] [--strict] [--no-rules] <folder>...
corpus-schema sync [<folder>...]
corpus-schema migrate [<folder>...]
corpus-schema new [--folder] [--json <data>] <corpus> <type> <id>
corpus-schema types [--out <file>] <folder>
```

`validate` checks every corpus at or below each folder. It prints one line per problem, as
`<file>: <field>: <message>` with the file relative to the corpus root, and `ok: <name>: <counts>`
for each corpus that passes. A problem that is not in one field puts a word in parentheses in the
field's place, such as `(data)` for frontmatter that does not parse. Warnings start with
`warning: `. `--fix` first rewrites every bare-name wikilink it can resolve as a relative Markdown
link, except in a field that refers by id and in a schema outside its prose keywords, such as a
`default`. A wikilink that holds a path stays. `--strict` fails a corpus that has warnings, as if they were
errors, so CI can hold a corpus to no warnings. Once a corpus passes, `validate` runs the [profile
rules](#profile-rules) of the corpora it extends; `--no-rules` skips them.

`sync` writes the `_references/` copies of every corpus at or below each folder, by default `.`. A
corpus syncs after the corpora it extends or references, so a chain of corpora in one repository
syncs in one run. It prints `wrote:` and `removed:` for each file it changes, and `synced: <name>: <counts>`.
Run it again and it changes nothing.

`migrate` moves a corpus written for an earlier layout, where a type's schema file sat in the
folder of its records, to `_schema/`: `tasks/tasks.schema.md` becomes
`_schema/tasks/tasks.schema.md`. It runs on every corpus at or below each folder, by default `.`.
Relative links keep naming the same files: those a moved schema file holds in its body and its
`title`, `description` and `$comment` strings, and those any `.md`, `.yaml` or `.json` file of the corpus holds to a moved file. A type whose folder held only its
schema file loses the folder and gets `x-abstract: true`. It prints `moved:`, `relinked:` and
`abstract:` for each file, and `migrated: <name>: <counts>`. It does not touch `_references/`:
migrate the corpora a corpus references, then run `sync`. Run it again and it changes nothing.

`types` writes TypeScript types for one corpus's records, to stdout or to `--out`: an interface
per type, with the fields of its whole `x-extends` chain (required ones not optional), a `Ref<T>`
string for each top-level `x-ref` field, and `CorpusTypes`, which maps each type name to its interface. It
exits 1, after printing the corpus's errors, when the corpus does not validate. The same source
comes from `generateTypes(loadCorpus(folder))`, which returns the module's source. JSON Schema keywords it does not model (`$ref`,
`if`, `not`, patterns) give `unknown`, and the types of corpora the corpus extends or references are not emitted.

`sync` owns `_references/` outright. It removes every file there that no referenced corpus holds,
so in a corpus with no `references` it empties the folder. It does not write through a symbolic
link there; it reports one instead. With any error in the root file, or a corpus it names that does
not resolve or has errors of its own, a cycle included, it writes nothing in that corpus.

`new` writes a record skeleton at `<type>/<id>.md` (or `.yaml`/`.json`, by the corpus's `formats`),
or with `--folder` as a record folder, `<type>/<id>/<id>.md` or the type's `x-record-file`. The
frontmatter holds every required field of the type and of the types it extends or uses, with each
`const` and `default` filled in, a `<a | b>` placeholder for each `enum`, and required nested
objects built out the same way. It refuses an id that breaks the id rules or `x-id-pattern`, is
taken, or gives a file that would be no record, and writes nothing. A skeleton is a template: its placeholders do not validate. With
`--json '<object>'` (or `--json -` for stdin) the fields it names are merged over the skeleton, and
the record is checked against the type's schemas before it is written, so one call writes one valid
record or nothing.

| Exit code | Meaning                                                                                                          |
| --------- | ---------------------------------------------------------------------------------------------------------------- |
| `0`       | Every corpus is valid, or synced. Without `--strict`, warnings may have been printed.                            |
| `1`       | A corpus has an error, or a warning under `--strict`. Or a folder holds no corpus, or cannot be read or written. |
| `2`       | Bad usage: an unknown verb or option, `validate` with no folder, `new` without its three arguments, or `types` without its one folder.             |

## Library

```ts
import { findCorpora, validateCorpus } from '@osdlc/corpus-schema'

/** Every problem in every corpus at or below `folder`, each line led by its corpus's name. */
export function check(folder: string): string[] {
  const problems: string[] = []
  for (const root of findCorpora(folder)) {
    const report = validateCorpus(root)
    problems.push(...report.errors.map((e) => `${report.name}: ${e}`))
  }
  return problems
}
```

`findCorpora(dir)` finds every corpus at or below a folder by its root file. It throws when a
folder outside every corpus cannot be read. `validateCorpus(root, { fix })` checks one corpus and
returns a `CorpusReport`. Every problem it finds is a line in the report, never a throw. A report
holds `root`, `name` (the `<name>` of the root file), `identity` and `version` (the package's, when the corpus is one), `id` and
`level` (the level the root file states), `records` (valid records by type, then id, each record's
`Data`), `files` (the corpus-relative path of each of those records), `errors`, `warnings`,
`problems` and `fixed`.

`problems` holds each error and warning as data, a `ValidationProblem`, so a caller can match on
its `code` and not on wording:

```ts
import { type ProblemCode, validateCorpus } from '@osdlc/corpus-schema'

/** The files of the corpus at `root` with a problem of the kind `code`. */
export function filesWith(root: string, code: ProblemCode): string[] {
  const { problems } = validateCorpus(root)
  return [...new Set(problems.filter((p) => p.code === code).map((p) => p.file))]
}
```

A problem has `severity`, `code`, `file`, `field`, `path` (the field's place in the file's data),
`message`, and for a value that fails a schema the JSON Schema `keyword` it fails. The guide lists
every [code](docs/guide/corpus-schema.md#problem-codes).

`recordSkeleton(root, type, values)` returns the frontmatter `new` starts from, as `Data`. `values`
are the fields already known: they are in the result, and they pick the `then` or `else` of each
`if` in the schema, so a type that routes its fields by a `kind` gives the fields of that kind.
`newRecord(root, type, id, { folder, values })` writes the record and returns its path relative to
the corpus. It throws, one problem a line, and writes nothing, when the id or `values` are refused.
Use them to build an `add` command of your own.

`syncCorpus(root)` writes one corpus's `_references/` copies and returns a `SyncReport`: `root`,
`name`, `written` and `removed` (corpus-relative paths) and `errors`. It writes nothing when the
root file has an error, or a corpus it names does not resolve or has errors of its own.

`migrateCorpus(root)` moves one corpus's schema files into `_schema/`, as `migrate` does, and
returns a `MigrateReport`: `root`, `name`, `moved` (each `from` and `to`), `rewritten` and
`abstract` (corpus-relative paths) and `errors`.

Writers of records can use the same rules the validator reads with:

| Export                     | Use                                                        |
| -------------------------- | ---------------------------------------------------------- |
| `idProblem(id)`            | Why an id breaks the id rules, or `undefined`.             |
| `fold(s)`                  | The key two ids are compared by: NFC and case folding.     |
| `markdownLink(text, path)` | A relative Markdown link, with the path and label escaped. |
| `encodePath(path)`         | A path as a link destination.                              |

`npmPackageUrl(name, version?, subpath?)` builds the package URL of an npm package, and of a type
or record in it: `npmPackageUrl('@acme/org', '1.0.0', ['principles', 'Be Kind'])` is
`pkg:npm/%40acme/org@1.0.0#principles/Be%20Kind`. `packageUrl(parts)` builds one from a
`PackageUrl`, for any purl type.

The TSDoc in `dist/index.d.ts` describes each export. `examples/usage.test.ts` uses each one.

## Load a corpus as data

`loadCorpus(root)` reads one corpus the way `validateCorpus` does and returns everything it read
and resolved: the types, the records, and each reference between records, with its target. A site
build, a query tool or a server works from that and parses nothing again.

```ts
import { getRecord, loadCorpus, resolveTarget } from '@osdlc/corpus-schema'

/** What the record `type`/`id` refers to, and what refers to it, one line each. */
export function neighbours(root: string, type: string, id: string): string[] {
  const corpus = loadCorpus(root)
  const record = getRecord(corpus, type, id)
  if (record === undefined) return []
  const out = record.references.map((r) =>
    r.target === null
      ? `${r.pointer}: unresolved, ${r.unresolved}`
      : `${r.pointer}: ${resolveTarget(corpus, r.target)?.title}`,
  )
  const back = record.incoming.map((b) => `from ${b.from.type}/${b.from.id}`)
  return [...out, ...back]
}
```

The model is plain data: strings, numbers, booleans, null, arrays and objects. `JSON.stringify`
writes all of it and `JSON.parse` gives it back. Records point at each other by a `RecordTarget`
(corpus key, type, id and path), never by object. Every list has a fixed order, so two loads of the
same files give the same JSON on any platform. `root` is the one value that depends on where the
corpus sits on disk.

```text
LoadedCorpus            a CorpusModel, plus:
  corpora               every corpus it extends or references, at any depth, once, by key
CorpusModel
  key                   '' for the loaded corpus, else its prefix chain: 'org', 'org/base'
  name, root, rootFile, id, level, identity, version
  extends, references   prefix -> corpus key
  errors, warnings      the lines validateCorpus reports
  problems              the same, each as data with a stable code
  types[]               CorpusType, by name
    name, dir, origin   origin: 'local', 'extends' (x-extends) or 'uses'
    abstract            whether the schema says x-abstract: true
    schemaFile, schema  the type's own schema, as written
    flattened           the spec's flattened schema
    title, description, identity, recordFile
    chain[]             TypeRef: the type, then each type it builds on
    fields[]            CorpusField: name, schema, declaredBy, required, ref
      ref               FieldRef: types, targets, form, items (null with no x-ref)
  records[]             CorpusRecord, by type, id and path
    id, type, path, name, title, format, valid, identity
    data                the frontmatter, or the whole .yaml or .json file
    body                the Markdown after the frontmatter (.md only)
    folder, files       the record folder and its other files
    references[]        RecordReference: field, pointer, value, form, target, unresolved
    links[]             RecordLink: a body link to a record, with its place in body
    incoming[]          Backlink: from, via ('reference' or 'link'), pointer
```

A `TypeRef` is `corpus`, `type` and `name`, the name being the type as the corpus writes it, such
as `org/principles`. A `RefForm` is `link`, `id` or `wikilink`. `fields` holds the top-level
properties of the whole chain, the parents' first. `references` holds every value of every `x-ref`
field, with a JSON Pointer such as `/owner`, `/sources/2` or `/lines/0/items/1`. `x-ref` works on
a property at any depth, inside objects and lists of objects, and on a list's `items`. A reference
in a nested field has the dotted field `lines.items`, and the top-level field's `ref` is null.
`links` holds only the body links that point at a record's file. A reference or a link into a referenced corpus has that
corpus's key in its target, and the record is in `corpora`.

A corpus with errors still loads. `errors` holds the lines, and the rest is what could be read: a
folder with no root file has no types and no records, a record that fails its schema is in
`records` with `valid: false`, and a reference that names no record has `target: null` and the
reason in `unresolved`. With no errors, every record is valid and every reference has a target.
`loadCorpus` writes nothing and reads referenced corpora where they are installed, so it does not
need the `_references/` copies. A copy that is missing or stale is only an error line.
`loadCorpus(root, { bodies: false })`, a `LoadOptions`, leaves each `body` null.

These read a model, or a copy of one read back from JSON:

| Export                              | Returns                                                    |
| ----------------------------------- | ---------------------------------------------------------- |
| `getCorpus(model, key?)`            | The `CorpusModel` with that key. `''` is the loaded one.   |
| `getType(model, name, corpus?)`     | The `CorpusType` of that name.                             |
| `recordsOf(model, type, corpus?)`   | The records of a type, by id.                              |
| `getRecord(model, type, id, corpus?)` | The record with that id, compared as `fold` compares.    |
| `resolveTarget(model, target)`      | The record a `RecordTarget` names, in any corpus.          |

## Profile rules

A profile whose records relate to each other can ship checks that JSON Schema cannot express one
record at a time: a statement that cites a passing result must cite a result that passed, or
`depends_on` links that must not form a cycle. The package names a rules module in its
package.json, as a path inside the package:

```json
{ "name": "acme-profile", "corpus-schema": { "rules": "./dist/rules.js" } }
```

The module exports `check(corpus: LoadedCorpus): Problem[]`, which may be async. A `Problem` is
`{ file, field, message, severity? }`, with the file relative to the root of the corpus being
validated and `severity` `error` (the default) or `warning`.

`validate` runs the rules of every corpus the validated one extends, at any depth, only after
the corpus passes schema validation with no errors. It prints their problems in the usual
`<file>: <field>: <message>` form, so they count toward the exit status and `--strict`. A module
that is missing, outside its package, throws or returns something else is an error of the
corpus, with the field `(rules)`. `runRules(loadCorpus(root))` does the same from the library.

Rules come only from `extends` packages: not from the corpus itself, not from a corpus it
references, not from a corpus in no package, and not from a parent in the validated corpus's own
package. Another implementation of the spec may leave
rules out, as it leaves out `format` checks: they are not part of schema conformance.

## Trust

A corpus's schemas run on its data. JSON Schema `pattern` and the spec's `x-id-pattern` are regular
expressions the corpus supplies, and a badly written one can take a very long time on some input
(ReDoS). Validate a corpus from a source you do not trust only with a time limit, for example in a
CI job with a timeout.

A parent's schemas run on the corpus's records too. Treat a corpus package you extend or reference
as you treat the corpus.

A parent's rules module is code, and `validate` runs it with your permissions. That is the trust of
installing the package. Pass `--no-rules` to validate a corpus whose parents you do not trust.

`--fix` and `validateCorpus(root, { fix: true })` rewrite files in place. They change only
bare-name wikilinks, and they leave a file alone if the rewrite would change its data, but they do not keep a
backup. Run them on files under version control.

## How it compares

- The [mdbase spec](https://github.com/mdbase-dev/mdbase-spec), with its TypeScript implementations
  [`@callumalpass/mdbase`](https://www.npmjs.com/package/@callumalpass/mdbase) and
  [`mdbase-cli`](https://www.npmjs.com/package/mdbase-cli), is the closest. It also types Markdown
  records and validates them, and the corpus-schema spec borrows several of its rules. It declares types in
  type notes under `_types/` and resolves links from each collection's root. corpus-schema keeps each
  type's JSON Schema in the corpus's `_schema/` folder, so a corpus carries its rules when it moves,
  and uses relative links, which GitHub and site generators follow.
- MarkdownDB ([`mddb`](https://www.npmjs.com/package/mddb)) parses a folder of Markdown into a
  SQL database for queries. It does not check records against schema files in the folder.
- [`@synstack/markdown-db`](https://www.npmjs.com/package/@synstack/markdown-db) uses Markdown files
  with frontmatter as a database from TypeScript code. It has no written spec for the folder.
- [`markdown-corpus`](https://github.com/osdlc/osdlc/tree/main/packages/rust/markdown-corpus#readme),
  a Rust crate in this repository, models any corpus: its files, links and frontmatter. It does not
  apply the corpus-schema rules.
- [`@osdlc/markdown-contract`](https://github.com/osdlc/osdlc/tree/main/packages/ts/markdown-contract#readme)
  checks the sections and blocks of one Markdown document. This package checks a whole corpus:
  data against JSON Schema, and links, ids and references across files.

This package exists because the rules should live in the folder and in a written spec, not only in
code, so that a validator in any language checks a corpus the same way. Its conformance cases sit
beside the spec for that reason.

## Tests

`pnpm run build`, then `pnpm run test`. The CLI tests run the built program.
`tests/conformance.test.ts` runs the spec's conformance cases from
[`packages/conformance/corpus-schema/`](https://github.com/osdlc/osdlc/tree/main/packages/conformance/corpus-schema#readme). A case compares
only the `<file>: <field>` prefix of each problem, as a set. Message text and order are not part of
it.

## Known gap

A link that `@osdlc/markdown-link` finds has no link text, so `src/links.ts` finds Markdown links
with its own pattern. The pattern misses a link whose text holds an unescaped bracket, such as
`[![badge](badge.svg)](status.md)`, where only the image is checked, and a reference-style link,
`[text][label]`. [osdlc/osdlc#635](https://github.com/osdlc/osdlc/issues/635) tracks one shared
scanner; the local pattern goes once it fits.

## Stability

This is a 0.x package that follows version 0 of its spec. A minor release may change any export,
and the CHANGELOG marks the change as breaking. A patch release does not. The spec fixes the
`<file>: <field>` prefix of each problem line, not its message text, so a message may change in any
release.

The experimental exports, which may change in any release:

- `runRules`, `Problem` and `RulesReport`, while profile rules are new
- `ValidationProblem`, `ProblemCode` and the problems in a report or a model, while the codes are
  new. A code that changes or goes is marked as breaking
- `recordSkeleton`, `newRecord` and `NewRecordOptions`, while the verb that writes them is new
- `generateTypes`, while the generated types' shape settles
- `npmPackageUrl`, `packageUrl` and `PackageUrl`, while the spec's Identity section is new
- `loadCorpus`, `getCorpus`, `getType`, `recordsOf`, `getRecord`, `resolveTarget`, and the model's
  types `LoadedCorpus`, `LoadOptions`, `CorpusModel`, `CorpusType`, `CorpusField`, `FieldRef`,
  `TypeRef`, `CorpusRecord`, `RecordReference`, `RecordLink`, `RecordTarget`, `Backlink` and
  `RefForm`, while the first tools are built on the model

## Runtimes and platforms

Node.js 22 or later, ESM only. The tests run on Linux and macOS. Windows is not tested.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and
[LICENSE-APACHE](./LICENSE-APACHE).
