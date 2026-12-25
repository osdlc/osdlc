# corpus-schema, version 0

**Status: in force, version 0.** Accepted 2026-11-05. It is rewritten in place while it is at
version 0. It was first called markdown-db, and its [design review](../../../docs/parley/markdown-db-v0.json)
keeps that name. It lives here, beside its [conformance cases](README.md).

## Purpose

A [corpus](../../../docs/terms/corpus.md) is a folder of Markdown notes and the files they link
to. corpus-schema is what a corpus can declare about itself on top of that: that it is a corpus,
which types of records it holds, and the JSON Schema each type follows. People still browse and
edit the files as plain notes, and tools validate them.

The folder is pure data. Every rule a tool enforces is written in this spec or in the corpus's own
files, never only in code. Code is one implementation of it; the reference validator is the
[`@osdlc/corpus-schema`](../../ts/corpus-schema/README.md) package.

The key words MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119.

## Rule

### Levels

The spec has three levels. A corpus at a level follows the rules of that level and of the levels
below it.

| Level | The corpus declares                                     | Rules it adds                                                                   |
| ----- | ------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 0     | Nothing. Any folder of linked notes, with no root file. | Its relative Markdown links resolve (see Links).                                |
| 1     | A root file marks it as a corpus.                       | Type folders, record folders, ids, YAML and JSON records. Schemas are optional. |
| 2     | A JSON Schema for each type.                            | Every record is checked against its type's schema. `x-ref` links.               |

- At level 1 a type MAY be untyped: its schema file is empty (see Types). A type that has a schema
  is checked against it at any level.
- At level 2 every type MUST have a schema that is not empty.
- A validator checks levels 1 and 2. Level 0 has no root file, so a validator does not find it.
- The root file MAY state its level with `level: 1` or `level: 2`. When it states 2, an untyped
  type is an error. When it states no level, a validator does not ask for level 2.
- `references` works at level 1 and level 2. `extends` and `uses` need a stated `level: 2`. A level
  0 folder names no other corpora, and no corpus can name it, since it has no root file (see Other
  corpora).

The rest of this spec is about corpora at level 1 or 2: from here on, a corpus is a folder that
holds a root file.

### Terms

- **Corpus**: a folder holding a root file, and everything under it.
- **Root file**: `<name>.corpus-schema.md`, `<name>.corpus-schema.yaml` or
  `<name>.corpus-schema.json`, where `<name>` is the corpus's name. The suffix matches exactly,
  case included, so a corpus is the same on every file system.
- **Type**: a folder in `_schema/` holding a schema file named after the folder.
- **Type folder**: the folder at the corpus root with a type's name. It holds the type's records.
- **Record**: one file of a type. Its id is its file name.
- **Narrative**: every other file in a corpus.

The [corpus-schema term](../../../docs/terms/corpus-schema.md) says how this use of corpus relates
to the rest of osdlc.

### Corpus

- A corpus is a folder holding a root file. A folder MUST NOT hold more than one root file.
- The corpus's name is the `<name>` part of its root file's name: `houses.corpus-schema.md` names
  the corpus `houses`. The folder's name does not matter. So the name stays the same when the
  folder is renamed, copied under a prefix (see The copy) or kept in a package's subfolder.
- A name holds only lowercase letters, digits and `-`, and MUST NOT be empty. Any other name is an
  error.
- A file named `corpus-schema.md`, `corpus-schema.yaml` or `corpus-schema.json`, with no name in
  front, is not a root file.
- A corpus holds every file under its folder, except:
  - any path with a component that starts with `.` (`.git/`, `.obsidian/`, `.DS_Store`);
  - any path with a component named `node_modules`;
  - a symbolic link, to a file or to a folder. A tool does not follow it, so a link to it does not
    resolve. A validator SHOULD warn on a symbolic link in a type folder, since a record there is
    not checked;
  - a folder holding its own root file. That folder is a separate corpus, and the outer corpus
    stops at it;
  - the folder `_references` at the corpus root, which holds copies of the corpora it references
    (see The copy).
- The folder `_schema` at the corpus root is reserved for the corpus's types (see Types). It is
  part of the corpus, and no file in it is a record.
- A corpus MUST NOT sit inside a type folder, or inside `_schema/`.

The root file has a fixed suffix so that a tool finds every corpus in a vault by its file name
alone, without reading files. It works like `.git` for a repository or `package.json` for a
package. The name in front gives each corpus's root file its own name, so search and Obsidian's
quick switcher tell corpora apart.

### Root file

In a `.md` root file the data is the YAML frontmatter, and the body is the corpus's front page.
The body MAY be empty. In a `.yaml` or `.json` root file the whole file is the data. The data MUST
be a mapping.

| Key             | Required | Holds                                                                |
| --------------- | -------- | -------------------------------------------------------------------- |
| `corpus-schema` | yes      | The spec version: `0` for this document.                             |
| `id`            | no       | A stable handle for the corpus, such as `reading-list` or a UUID.    |
| `formats`       | no       | The record formats the corpus allows. Default `[md]`.                |
| `level`         | no       | The corpus's level: `1` or `2`. See Levels.                          |
| `extends`       | no       | The parents whose types it builds on, by prefix. See Other corpora.  |
| `references`    | no       | The corpora whose records it links to, by prefix. See Other corpora. |
| `uses`          | no       | Parent types its folders hold as they are. See Other corpora.        |
| `dialect`       | no       | Reserved. Not checked yet.                                           |
| `profiles`      | no       | Reserved. Not checked yet.                                           |

- A tool MUST refuse a corpus whose `corpus-schema` version it does not support.
- `id` lets an app find its corpus after a user moves or renames the folder: the app scans for root
  files and picks the one with its id. Links never use `id`. A tool that sees two corpora with one
  `id` SHOULD warn.
- A `level` other than `1` or `2` is an error.
- `dialect` and `profiles` are kept for later versions. A `dialect` will name the Markdown a
  corpus's notes are written in. There will be a baseline that every tool supports, and named
  dialects on top of it, such as `obsidian`. `profiles` stays reserved and unused: `extends`
  replaces it, and a profile is a parent corpus that holds types. v0 checks neither. A validator
  SHOULD say that it does not check them, and MUST NOT treat them as unknown keys.
- A validator SHOULD warn on any other key. Later versions add keys.

### Formats

`formats` lists the record formats a corpus allows, from this table. `[md]` keeps every record a
note, browsable in Obsidian. `[md, yaml, json]` is a hybrid corpus: data-only records may sit beside
notes, even in one type.

| Format | Extension | The record's data                                                     |
| ------ | --------- | --------------------------------------------------------------------- |
| `md`   | `.md`     | The YAML frontmatter, fenced by `---` lines. A Markdown body follows. |
| `yaml` | `.yaml`   | The whole file, one YAML mapping.                                     |
| `json` | `.json`   | The whole file, one JSON object.                                      |

- A record in a format the corpus does not list is an error.
- A `.yml` file in a type folder is an error. The extension is `.yaml`.
- Extensions are lower case. A file in a type folder whose extension is `.md`, `.yaml`, `.json` or
  `.yml` in any other case, such as `X.MD`, is an error.

### Types

```text
team-rules/
├── team-rules.corpus-schema.md
├── _schema/
│   ├── tasks/
│   │   └── tasks.schema.md         the type "tasks"
│   └── notes/
│       └── notes.schema.yaml       the type "notes", which is abstract
└── tasks/                          the type folder of "tasks": its records
    └── T-0001.md
```

- A type is a folder directly in `_schema/` holding a schema file named after the folder:
  `_schema/harnesses/harnesses.schema.md`, `.yaml` or `.json`, matched exactly, case included. The
  folder MUST NOT hold more than one.
- The type's name is the name of that folder. Type names MUST be unique within a corpus: no two
  match (see Ids).
- A folder directly in `_schema/` that holds no schema file named after it is an error. Version 0
  keeps such folders free for types below the corpus root (see Future work).
- The folder in `_schema/` MAY hold other files that describe the type, and folders of them. They
  are narrative. A file directly in `_schema/` is narrative too.
- **The type folder** is the folder at the corpus root with the type's name: `harnesses/` for the
  type `harnesses`. It holds the type's records (see Records). A folder gets its type by its name
  alone. There are no match rules.
- A type with no type folder is **abstract**: the corpus holds no records of it. It is a type that
  others extend or use, or one that has no records yet. It MUST say so with `x-abstract: true` at
  the root of its schema. A type with no type folder and no `x-abstract: true` is an error, and so
  is a type folder whose type says `x-abstract: true`. `x-abstract` anywhere but the schema's
  root, or with a value that is not a boolean, is an error. `x-abstract: false` says nothing.
- `x-abstract` is about this corpus only. A corpus that extends or uses an abstract type holds
  records of its own type as usual.
- A schema file named after its folder that sits outside `_schema/`, such as
  `harnesses/harnesses.schema.md` or `research/claims/claims.schema.md`, is an error. It defines
  no type, and it is not a record. It is still checked for links.
- The schema is a JSON Schema, draft 2020-12, for a record's data. In `.md` the schema is the
  frontmatter and the body documents the type. In `.yaml` and `.json` it is the whole file.
- Each type's schema stands alone. Two types MAY give their schemas the same `$id`, and a `$ref`
  in one type's schema does not resolve to another type's schema.
- An empty schema (an empty file, empty frontmatter, a `.md` file with no frontmatter, or `{}`)
  makes an untyped type. Its records are not checked against a schema. Their ids, formats and links
  are. A schema that holds only `x-abstract` is empty too. A level 2 corpus has no untyped types.
- Renaming a type means renaming its folder in `_schema/`, its schema file and its type folder.

The types sit together in `_schema/`, apart from the records, for three reasons. A type's schema
names things outside any one folder, such as an `x-ref` to another type, so the corpus is the unit
that moves, not the folder. A type can hold more than one file, and beside records each of those
files would be read as a record. And a type with no records needs no folder that holds only its
schema. The schema file is named after the type so that search and Obsidian's quick switcher find
it by the type's name.

A type and its records are joined by name alone. `x-abstract` is what keeps that safe: when a type
folder is renamed, its type is left with no type folder and no `x-abstract`, which is an error, so
the records do not go unchecked in silence.

### Records

- Every `.md`, `.yaml` and `.json` file under a type folder, at any depth, is a record of that type,
  except the files a record folder owns (see Record folders), the files in a narrative folder and
  those in a folder with no record (see Other files).
  Other files there are narrative, such as attachments.
- A folder in a type folder, at any depth, whose name starts with `_`, such as `_attachments/`, is a
  narrative folder. Every file under it is narrative. This tells it apart from the other kinds
  of folder in a type folder: a record folder holds its record file, a plain folder holds
  records, and a folder with no record holds only the files its type allows there (see Other files).
- A record's type comes from its folder. A record carries no type field.
- A record's data MUST be a mapping. A `.md` record with no frontmatter has empty data. Its body MAY
  be empty.
- A record's data MUST validate against its type's schema.

### Record folders

A record can keep files of its own beside it, such as the script, the query and the CSV results of
a method that the record describes.

- A folder inside a type folder that holds a record file is a record folder. The record file is
  named after the folder, `<folder>.md`, `<folder>.yaml` or `<folder>.json`, or it has the name the
  type's `x-record-file` gives. The name matches exactly, case included. The record file is one
  record, and its id comes from the folder name (see Ids): `methods/Survey/Survey.md` has the id
  `Survey`.
- `x-record-file` at the root of a schema names a record file for the type's record folders: a file
  name with no path and a `.md`, `.yaml` or `.json` extension, such as `README.md`. With
  `x-record-file: README.md`, `decisions/D-0001-split/README.md` is a record with its folder's id.
  A type with no `x-record-file` of its own takes the one of the nearest type up its chain, so a
  type that `uses` a parent type or builds on it gets the parent's. Any other value is an error.
- The type folder's own file of that name, such as `decisions/README.md`, documents the type. It
  is narrative, not a record.
- With `x-record-file`, every folder in the type folder that holds that file is a record folder,
  and every other file under it belongs to the record. A folder such as `decisions/archive/` with a
  `README.md` beside `D-0001.md` is one record, `archive`, and `D-0001.md` is not a record. Keep
  other records out of a folder that holds the record file.
- A record folder holds one record file. A folder that holds two, such as `<folder>.md` and the
  `x-record-file`, is an error at the second.
- This holds whatever the corpus's `formats` lists. A record file in a format the corpus does not
  allow still makes a record folder, and the file is an error (see Formats).
- Every other file under a record folder, at any depth, belongs to the record. It is not a record
  itself, so it is not checked against the schema and its id is not checked. Validation ignores it,
  as it ignores narrative, unless the type's `x-files` says otherwise (see Other files).
- Links from the record file to its own files resolve, as any relative link does:
  `[the counts](results/counts.csv)`. Links into another record's folder resolve too:
  `[the list](../Pilot/harnesses.csv)`. An `x-ref` links to the record file, not to the folder.
- A record folder MUST NOT hold another record folder, at any depth. That is an error, and the
  inner folder's files belong to the outer record. A folder in a record folder whose only record file is
  the `x-record-file`, such as a `README.md`, is not a record folder: its files belong to the outer
  record, with no error. A record folder holds no type folder, since a type folder sits at the
  corpus root (see Types).
- The id rules apply across both shapes: `methods/Survey/Survey.md` and `methods/survey.md`
  collide.
- A folder inside a type folder with no record file is not a record folder. Unless its name starts
  with `_` or it is a folder with no record (see Other files), it is a plain folder: each `.md`, `.yaml` and `.json` file in it is a record of the
  type.

This is the shape osdlc calls a [bundle](../../../docs/terms/corpus.md#not-to-be-confused-with): a note's folder holding `<name>/<name>.md` and the files
beside it. Moving the folder moves the record and its files together, and their relative links
keep working.

### Other files

A type can say which files its folder may hold besides its records. `x-files` at the root of a
schema lists them by pattern, in three lists:

```yaml
# _schema/methods/methods.schema.yaml
x-files:
  type: ["README.md", "*.png"]
  record:
    - "*.sql"
    - "results/*.csv"
    - { files: "run-{n}.md", schema: { $ref: "#/$defs/run" } }
  no-record: ["failure.md", "index.md"]
```

- The other files of a type are every file under its type folder that is not a record. The files
  in `_schema/` are not among them. A file that is already an error as a record, such as a `.yml` file or a
  record in a format the corpus does not allow, is not one of them.
- `record` covers the files a record folder owns: every file under it, at any depth, but its
  record file.
- `no-record` covers the files of a folder with no record, at any depth.
- `type` covers the rest: the files no record folder and no folder with no record owns. These are
  the files in a narrative folder, the type folder's own file of the `x-record-file` name, and every file whose extension
  is not a record's, such as an image.
- A list that is present allows only what it names. A file at that level MUST match one or more
  of its patterns. A file that matches none is an error at that file. An empty list allows no
  file.
- A `type` or `record` list that is absent allows any file at that level.
- A **folder with no record** is a folder a record has not been written to yet, such as the one a
  failed run leaves. It is a folder inside the type folder, at any depth, that is not narrative,
  holds one or more files, sits in no record folder and holds none, and whose every file, at any
  depth, matches the `no-record` list of every type up the type's chain that has one. Its files are not records. A folder inside it is part of
  it. A folder with a file that does not match is a plain folder, so each file in it with a
  record's extension is a record. With no
  `no-record` list up the chain, no folder is one.
- `x-files` only allows. It does not say that a file must exist.
- A pattern is parts joined by `/`. In a part, `*` matches any run of characters and `?` matches
  one character, and neither matches `/`. `{n}` matches a number, one or more of the digits `0`
  to `9`: `item-{n}.md` matches `item-12.md` and not `item-draft.md`. A part that is `**` matches
  any number of path parts, none included. Every other character matches itself, with the same
  case, any other brace included: there are no character classes or escapes.
- A pattern with no `/` matches a file's name, at any depth: `*.sql` matches `query.sql` and
  `old/query.sql`. A pattern with a `/`, and `**` alone, matches the file's whole path. For
  `record` the path starts at the record folder, so `results/*.csv` means the same in every
  record. For `no-record` it starts at the folder with no record, and for `type` at the type folder.
- An entry of a list is a pattern, or a mapping with the keys `files`, a pattern, and `schema`, a
  JSON Schema that is a mapping. The data of a file that matches such an entry, read as a record's data is, MUST
  validate against the schema of every such entry it matches. A `$ref` in the schema resolves
  against the type's whole schema file, so `#/$defs/run` names a schema there. A file that matches
  such an entry and is not a `.md`, `.yaml` or `.json` file is an error. The file is still not a
  record: it has no id, its links are not checked, and `x-ref` in the entry's schema is an error.
- A pattern MUST NOT be empty, start with `/`, hold `\`, hold an empty part, hold a part that is
  `.` or `..`, or hold `**` as part of a longer part. Such a pattern is an error, and so is a
  value that is not a mapping, a key other than `type`, `record` and `no-record`, a list that holds
  anything but strings and mappings, and a mapping with no `files` or `schema` or with another
  key. A validator does not check the files of a level whose list has an error. For `no-record` it
  still leaves out of the records each folder that the list's other patterns accept. A `schema` that
  is no valid JSON Schema is an error too, but the list still holds: only that schema goes
  unchecked.
- A file MUST be allowed by every type up the type's chain that has a list for its level, each
  checked alone, and pass the schemas each gives it. So within a level a child narrows: its list
  cannot allow a file that a parent's list for that level leaves out. A type that `uses` a parent type takes the parent's lists. A
  child MAY add a `no-record` list where no parent has one, and then the files of a folder it
  accepts are at that level, no longer records or files of the `type` level.
- `x-files` anywhere but the schema's root is an error.

The patterns follow the path globs of [mdbase](https://github.com/mdbase-dev/mdbase-spec) v0.3.0
(MIT), without its character classes, and add `{n}` and the rule for a pattern with no `/`.

### Ids

A record's id comes from its name: its file name without the extension, or for a record folder's
record, the folder name. `harnesses/Claude Code.md` has the id `Claude Code`. An id is a human
display name.

- A type MAY narrow its ids with `x-id-pattern`, a regular expression at the root of its schema
  (ECMA-262 syntax, Unicode mode). `^[a-z0-9-]+$` allows only slugs. With a pattern, the id is the
  longest of these that every `x-id-pattern` up the type's chain matches: the whole name, or a
  part of it that ends just before a `-`. With `x-id-pattern: "^P-[0-9]{4}$"`,
  `P-0002-favor-deterministic.md` has the id `P-0002`, and the rest of the name is a slug for
  people. A name the patterns match whole keeps the whole name as its id. A name with no matching
  part is an error.
- A record's data MAY hold `id`. When it does, it MUST be a string that matches the record's id.
  Anything else is an error at `id`.
- An id MUST NOT contain `/ \ : * ? " < > |`, which some file systems refuse, or `[ ] # ^`, which
  break links. It MUST NOT contain control characters.
- An id MUST NOT start or end with a space or a dot.
- Two names **match** when they are equal ignoring case and Unicode composition: after Unicode NFC
  normalization and Unicode case folding. So `Kiro` matches `kiro`, and `é` written as one
  character matches `e` followed by a combining accent. Ids, type names and the names a wikilink
  is looked up by compare this way. Elsewhere in this spec, "matches, ignoring case and Unicode
  composition" means this.
- Ids MUST be unique within a type: no two ids of one type match, across every folder and every
  extension. `Kiro.md`, `kiro.json` and `aws/Kiro.md` collide.
- Type names follow the same rules.

### Narrative

Every file in a corpus that is not the root file, a schema file or a record is narrative: READMEs,
guides, essays, daily notes, attachments. Narrative is allowed anywhere in a corpus, and validation
ignores it. The one limit is a type's `x-files`, which says which files its type folder may hold
(see Other files).

### Links

The canonical link is a relative Markdown link: `[Claude Code](../harnesses/Claude%20Code.md)`.
Relative links keep a corpus byte-identical when it moves, and GitHub, docs generators and Obsidian
follow them.

Obsidian writes links as its settings say, under Settings → Files and links:

- `Use [[Wikilinks]]`, on by default, makes Obsidian write wikilinks. Turned off, it writes
  Markdown links.
- `New link format` sets the path a new link holds. The default, `Shortest path when possible`,
  writes the shortest path that is unique in the vault, which depends on the vault. `Relative path
  to file` writes a path relative to the note, as this spec asks.
- `Automatically update internal links`, when on, makes Obsidian update the links to a file when
  the file is renamed.

With `Use [[Wikilinks]]` off and `New link format` set to `Relative path to file`, Obsidian writes
the canonical form.

- A Markdown link is an inline link, as in CommonMark: `[text](path)`, with an optional title in
  `"…"`, `'…'` or `(…)` after the path. Its text may wrap onto the next line of its paragraph. A `[`
  after an odd number of backslashes is escaped, and starts no link and no wikilink.
- The path is relative to the file that holds the link. A space is written `%20`, or the body form
  wraps the path in `<…>`.
- In frontmatter a link is a string holding the whole link:
  `successor: "[Antigravity](Antigravity.md)"`. A bare path such as `"Antigravity.md"` is not a
  link.
- A validator checks the links in records, root files and schema files: their bodies, every string
  in the data of records and root files, and in a schema the strings of its prose keywords,
  `title`, `description` and `$comment`, at any depth. Other strings in a schema, such as a
  `pattern`, a `const` or an `enum` value, are not text and hold no links. It skips links with a
  URL scheme (`https:`, `mailto:`) and links to a fragment only (`#usage`).
- A relative path MUST resolve, after percent-decoding, to a file or folder that exists, with the
  same case. A validator MUST NOT fall back to matching by name, as Obsidian does: a broken path is
  always an error. A fragment (`#heading`) is not checked.
- A path that starts with `/` is an error. Links in a corpus are relative.
- A link into the folder of a corpus referenced in place is a link to that corpus's file (see In
  place).
- A link into `_references/<prefix>/` is a link to a file of a corpus the corpus references (see
  The copy). It stays in the corpus.
- A link that leaves the corpus, above its root, into a nested corpus or into a path the corpus
  excludes (a `.` component or `node_modules`), is a link between corpora. v0 does not define
  those. A validator SHOULD warn and MUST NOT report an error, except for `x-ref` (see Typed
  references).
- A reference in the `wikilink` form is not a link of this kind: it names a record by id (see
  Typed references).

Wikilinks are accepted but not canonical: `[[target]]`, `[[target|text]]`, `[[target#heading]]`
and `![[target]]`.

- A wikilink MUST hold a path relative to the file that holds it, as a Markdown link does:
  `[[../harnesses/Claude Code]]`. The path is not percent-encoded. The extension of a record MAY be
  left out. It resolves as a Markdown link does, to a file, with the same case.
- A target that starts with `/` is an error, as in a Markdown link. A wikilink path that leaves the
  corpus warns, as a Markdown link does.
- A wikilink whose target does not resolve as a path is a bare name, such as `[[oats]]` or
  `[[P-0002]]`. A bare name is a warning, so `validate --strict` fails on it. A validator looks it
  up, to report it and so that `validate --fix` can rewrite it as a relative Markdown link: first
  by path suffix among the files a wikilink reaches, then, when it holds no `/`, as the id or whole
  file name of a record it reaches. Names match, ignoring case and Unicode composition (see Ids).
  `[[P-0002]]` finds `principles/P-0002-favor-deterministic.md`. A bare name that finds no file, or
  more than one, is an error. One that finds a file only in a nested corpus leaves the corpus, and
  warns as a Markdown link does.
- The spec states this rule. It cannot make other apps follow it: an editor may still write a bare
  name. A validator reports it, and `validate --fix` repairs it.
- A wikilink reaches the corpus's own files and those of the corpora it references directly,
  through their copies in `_references/<prefix>/`. It does not reach a corpus further away, such as
  a corpus that a referenced corpus references. This holds for a wikilink path into
  `_references/`, for the lookup of a bare name, and for a value in the `wikilink` form (see Typed
  references). A record further away is named in the `id` form, which reaches any depth.

For example, `health` references `nutrition`, and `nutrition` references `usda`. After `sync`,
health holds both copies:

```text
health/
├── health.corpus-schema.md     references: { nutrition: … }
├── meals/
│   └── 2026-11-10-breakfast.md
└── _references/
    └── nutrition/              a direct reference: in reach
        ├── foods/
        │   └── oats.md
        └── _references/
            └── usda/           nutrition's own reference: out of reach for health
                └── foods/
                    └── usda-0123.md
```

In `meals/2026-11-10-breakfast.md`, `[[../_references/nutrition/foods/oats]]` resolves.
`[[../_references/nutrition/_references/usda/foods/usda-0123]]` is an error, though the file is on
disk. A field with `x-ref: nutrition/usda/foods` and `x-ref-form: id` names `usda-0123`, since the
`id` form reaches any depth. To reach it with a wikilink, health names `usda` in its own
`references`. The reach is kept small so that what a corpus's references reference cannot change
what its wikilinks find.

### Typed references

`x-ref` is a schema keyword that makes a field a typed reference to records, like a foreign key.
Its value names a type, or lists one or more types. Each name is a type in the same corpus, or a
type of another corpus by the Namespace rule, such as `org/principles` (see Other corpora):

```yaml
successor: { type: string, x-ref: harnesses }
cites: { type: string, x-ref: org/principles }
after:
  {
    type: array,
    items: { type: string, x-ref: [tasks, decisions, milestones] },
  }
depends_on:
  { type: array, items: { type: string, x-ref: tasks, x-ref-form: id } }
about: { type: string, x-ref: notes, x-ref-form: wikilink }
```

- `x-ref` sits on a property, or on the `items` of a list property. The property may be top-level
  or inside an object, or inside the items of a list of objects, at any depth: through
  `properties`, and through `items` then `properties`. On `items`, each item is a reference. A
  validator MUST report `x-ref` anywhere else, such as under `additionalProperties`, `allOf` or
  `patternProperties`. It checks each value the data holds at the place: a level that is absent,
  null or not an object holds none there, and so does an inner list that is not a list. On the
  last name, a list property that holds a non-list is one value. The schema says whether that is
  allowed. An error line names the value's field: the property names down to it
  joined with `.`, with the index of each list before the last name, such as
  `hasEvidenceLines.0.hasEvidenceItems` for the value at `hasEvidenceLines.0.hasEvidenceItems.1`.
  The Links rules do not apply to the value of a reference by `id` or `wikilink`.
- A list MUST hold one or more names, each a string. Every name MUST name a type that exists, in
  the corpus or in the corpus its prefixes name. A validator does not check the values of a field
  whose `x-ref` names no type: that is already an error in the schema.
- A reference matches a record of a named type, or of a type whose chain holds it, through
  `x-extends` or `uses`, at any depth. A record of a local type that extends `org/principles` is an
  `org/principles` record. So is a record of a local type that extends a local type named in
  `x-ref`. Types compare by identity (see Identity).

`x-ref-form`, beside `x-ref`, says how a value names its record. It is one of three forms. With no
`x-ref-form`, the form is `link`.

| Form       | The value                                                                  | Example                           |
| ---------- | -------------------------------------------------------------------------- | --------------------------------- |
| `link`     | One link, as in Links. It MUST resolve to a matching record.               | `"[Antigravity](Antigravity.md)"` |
| `id`       | A string: the id of a matching record.                                     | `T-0012`                          |
| `wikilink` | A string `[[<id>]]` or `[[<id>\|<text>]]`, naming a matching record by id. | `"[[N-0001]]"`                    |

- For `link`, an `x-ref` link that leaves the corpus is an error. A link to a referenced corpus's
  record goes through `_references/<prefix>/`.
- For `id`, the id resolves among the matching records of the corpus and of every corpus it
  references, at any depth. For `wikilink`, it resolves among the matching records a wikilink
  reaches (see Links). A parent gives no records. An id matches, ignoring case and Unicode
  composition (see Ids), so `t-0012` names `T-0012.md`. A record's folder and extension do not
  matter. A value may also name the record by its whole file name without the extension, or its record
  folder's name, where that is longer than its id. An id that names no matching record is an
  error. An id that names more than one, such as two records
  of two listed types, is an error. Records with one identity are one record, however many chains
  reach them (see Identity).
- A `wikilink` value holds an id, not a path: `[[tasks/T-0012]]`, a heading (`#`) or a block (`^`)
  is an error. In YAML it MUST be quoted, since `[[N-0001]]` unquoted is a list in a list.
- A `null` value, as a field or as an item, refers to nothing and is not checked as a reference.
  The schema says whether `null` is allowed.
- A field in the `id` or `wikilink` form holds no link. The Links rules do not apply to its values,
  a validator does not warn on its wikilinks, and `validate --fix` does not rewrite them.
- A `wikilink` value that names a referenced corpus's record is a link into its copy, since a tool
  such as Obsidian resolves it there. It needs `_references/<prefix>/` (see The copy). An `id`
  value needs no copy.
- `x-ref-form` anywhere but beside an `x-ref`, or with another value, is an error.

`x-ref`, `x-ref-form`, `x-id-pattern`, `x-extends`, `x-identity`, `x-record-file`, `x-files` and
`x-abstract`
are corpus-schema's vocabulary. JSON Schema validators reject unknown keywords in strict mode, so
a validator MUST register all eight.

### Other corpora

A corpus can name other corpora in its root file. Three keys do it, each for one purpose:

- `extends` names parents, whose **types** the corpus builds on. A parent's records are not
  brought in.
- `references` names corpora whose **records** the corpus links to. Their types can be read, as
  `x-ref` targets, but not built on.
- `uses` names parent types that local folders hold **as they are**, with no type of their own.

```yaml
corpus-schema: 0
level: 2
extends:
  sdlc: "@osdlc/corpus-profile-sdlc" # a package name
references:
  org: "../org-principles" # a path from the corpus root
uses: [sdlc/tasks, sdlc/decisions]
```

`extends` and `uses` need `level: 2`, since they are about schemas. `references` works at level 1
and level 2: a corpus with no schemas can still link to another corpus's records. A level 0 folder
has no root file, so it names no corpora, and no corpus can name it.

#### Sources

- `extends` and `references` MUST each be a mapping. Each key is a prefix: lowercase letters,
  digits and `-`. Each value is a source, a string. In `references` a value MAY instead be a
  mapping with the keys `source`, a source, and `in-place`, `true` or `false` (see In place).
- A prefix MUST NOT appear in both keys. One corpus MAY sit under two prefixes, one in each key,
  to give both its types and its records. It is still one corpus.
- A source that starts with `./` or `../` is a path from the corpus root. Any other source is a
  package name.
- A package is found the way Node.js finds one from the corpus folder: in `node_modules/<name>/`
  in the corpus folder, then in each folder above it. The package's corpus root is the package
  folder, or the folder that the `"corpus"` field of its `package.json` names, relative to the
  package folder. A package folder with no `package.json` has no `"corpus"` field.
- The spec does not depend on npm. It needs only that each source resolves to a folder. A tool
  MUST resolve both forms above, and MAY offer others.
- The folder a source names MUST hold a root file. A source that does not resolve, or names a
  folder with no root file, is an error.
- Named corpora load transitively: each one's own `extends` and `references` resolve from its own
  folder. A cycle, where a corpus reaches itself through `extends` or `references` in any mix, is
  an error, unless every step of it is a reference in place. So two corpora can reference each
  other only in place.
- A folder reached twice, through two prefixes or two paths, is one corpus, with one set of types
  and records.
- Each named corpus is validated by its own rules, as a corpus of its own. A named corpus with
  errors is an error of the corpus that names it, at its `extends.<prefix>` or
  `references.<prefix>` field, except for a reference in place.
- `extends` or `uses` in a corpus that does not state level 2 is an error, and the corpus has no parents and uses no types.

#### Namespace

One rule says which types a corpus can name:

> A corpus names its own types as `<type>`, a parent's types as `<prefix>/<type>`, and the types of
> a corpus it references as `<prefix>/<type>`, extended by each further reference:
> `b/c/principles` is type `principles` of the corpus that `c` names in the `references` of the
> corpus that `b` names. Every such name can be read, by `x-ref`. Only a local type and a parent's
> `<prefix>/<type>` can be built on, by `x-extends` and `uses`.

A prefix in a named corpus's own schemas is that corpus's own prefix. Each corpus's prefixes are
its own. A corpus sees a grandparent's types only by extending the grandparent too.

#### Extends

- An inherited type is read-only. A corpus uses one through a local type: one whose schema names
  it in `x-extends`, or one that `uses` gives a folder.
- `x-extends` at the root of a schema names the one type it builds on: a local type name, or
  `<prefix>/<type>` of a parent. The types it reaches that way, one after another, are the type's
  chain.
- Each type has a flattened schema. It is the type's own schema, with its top-level `properties`
  extended: every top-level property that a type up its chain declares, and the type does not
  declare itself, is added with the schema `true`. Its top-level `patternProperties` is extended
  the same way. So the fields add up first, the parents' fields and then the type's own, and a
  closing keyword at the root, `additionalProperties` or `unevaluatedProperties`, applies to the
  merged set.
- A record of the type MUST validate against the flattened schema of the type and of every type up
  the chain, as if they were joined by `allOf`. This includes each type's `required`,
  `x-id-pattern` and `x-ref` fields.
- So a child can add fields and tighten rules, never loosen them:
  - A field the child declares again keeps the parent's rules for it. A value MUST pass the
    parent's schema for the field and the child's.
  - A parent with `additionalProperties: false` at its root admits no field outside its own merged
    set. A type up whose chain such a parent sits MUST NOT declare a top-level property outside
    that set, since no record could hold it. That is an error at the property.
  - A parent with `unevaluatedProperties: false` at its root is closed too, but it also admits the
    fields its schema evaluates elsewhere, such as in `allOf` or through `$ref`. A validator does
    not report a child's field against it. A record with a field the parent does not admit still
    fails the parent's schema.
- Only root-level `properties` and `patternProperties` join the merged set. A field a type
  declares elsewhere, such as in `allOf`, `$ref` or `if`/`then`, does not. A closed child lists
  such a field itself.

  ```yaml
  # sdlc/_schema/principles/principles.schema.yaml: open
  properties:
    statement: { type: string }
    status: { enum: [draft, kept] }
  # _schema/rules/rules.schema.yaml: closed, and it sees statement and status
  x-extends: sdlc/principles
  additionalProperties: false
  properties:
    team: { type: string }
    status: { enum: [kept] } # tighter: a value must pass both enums
  ```

  A `rules` record may hold `statement`, `status` and `team`, and nothing else. Its `status` must
  be `kept`.

- A schema that holds only `x-extends`, such as `x-extends: claims/statements`, uses the parent's
  type as it is, under a new name.
- `x-extends` anywhere but the schema's root is an error. So are a name that matches no type, a
  prefix that `extends` does not declare, a type of a referenced corpus, and local types whose
  `x-extends` chain loops.
- A parent's records are not the corpus's. A local record MAY share an id with a parent's record.
  A link into a parent is an error: `_references/` holds only referenced corpora.

#### Uses

`uses` gives local folders a parent's type with no type of their own in `_schema/`. Its value is
one entry or a list of entries. Each entry is `<prefix>/<type>`, naming one type of a parent, or
`<prefix>/*`, naming every type of the parent.

- `uses` applies to folders at the corpus root only, where every type folder sits (see Types). A
  folder below the root gets no type from `uses`, whatever its name.
- A folder at the corpus root named after a used type, by its type name, is the type folder of a
  local type of that name that uses the parent's type as it is. Its files are records of it, as
  in Records. The local type's chain is the parent's type and the parent type's chain. The parent
  type MAY be abstract in its own corpus.
- A type in `_schema/` named after a used type is an error. To add fields, take the type out of
  `uses` and write `x-extends` in the schema.
- Two used types with the same name, such as `sdlc/tasks` and `other/tasks`, are an error, and
  neither is used. Build the folder's type with `x-extends` instead.
- A used type with no folder of its name is fine: the corpus has no records of it yet.
- An entry that names no parent, a prefix in `references` rather than `extends`, or a type the
  parent does not have, is an error at `uses`.
- A folder named after no type that `uses` does not name stays a plain folder. Inside a type
  folder it holds that type's records; elsewhere its files are narrative. When such a folder sits
  at the corpus root, holds record files (`.md`, `.yaml`, `.json`), and has a name that a parent's
  type has, or close to it (an edit distance of one for a name of four letters or more, or of two
  for eight or more, ignoring case), a validator SHOULD warn, since a typo or a missing
  `uses` entry leaves records unchecked. `validate --strict` fails on that warning, as on any.

#### References

- A referenced corpus's records stay its own. A link, an `x-ref` link, or a reference by id or
  wikilink may point at them.
- A referenced corpus's types are visible by the Namespace rule, for reading.
- References carry through: a referenced corpus's own references are reachable by path, and their
  copies sit inside its copy (see The copy).

#### In place

Corpora that sit side by side in one tree, such as one per work item, can link to each other's
files where they are, with no copy:

```yaml
corpus-schema: 0
references:
  item-101: { source: ../item-101, in-place: true }
```

- The source of a reference in place MUST start with `./` or `../`. A package name is an error, and
  so is a corpus that names itself.
- A link or a wikilink path that points into the folder of a corpus referenced in place, such as
  `[the result](../../item-101/results/R-1.md)`, is a link to that corpus's file. It MUST resolve
  there as a link within a corpus does, and an `x-ref` link MUST point at a matching record. A link
  to a path that corpus does not hold as its own, such as its `_references/`, leaves the corpus.
- A corpus referenced in place has no copy: `sync` writes none, `_references/<prefix>/` is an
  error, and so is a link into it. In everything else it is a corpus the corpus references
  directly: its types are named `<prefix>/<type>`, and references by id and by wikilink reach it.
- A cycle whose every step is a reference in place is allowed, and each corpus in it is loaded
  once. In a cycle with other steps, each step that is not in place is an error at the corpus that
  takes it.
- Errors of a corpus referenced in place are its own, not errors of the corpus that names it. A
  root file that cannot be used, such as one of another version, is an error at the reference.
- The copy of a corpus holds its files as they are. So a corpus that is copied or published SHOULD
  NOT reference another in place, since its links into it do not work from the copy.

#### Identity

Every corpus, type and record has an identity, so that copies reached through two chains, and the
results of queries, builds and exports, can be told apart or merged. Identity uses package URLs,
[purl](https://github.com/package-url/purl-spec).

- **Corpus identity.** A corpus that is a package has the identity
  `pkg:<type>/<namespace>/<name>`, derived from the package: for npm, `pkg:npm/` and the package
  name, with a scope's `@` written `%40`. The versioned form adds `@<version>`, the version of the
  installed package. For example `pkg:npm/%40osdlc/corpus-profile-sdlc` and
  `pkg:npm/%40osdlc/corpus-profile-sdlc@0.3.0`. A tool that knows a corpus by another source MAY
  use that purl type, such as `pkg:github/acme/principles@v3`.
- **Type identity** adds the type's name as the purl subpath:
  `pkg:npm/%40osdlc/corpus-profile-sdlc#tasks`, or `...@0.3.0#tasks`.
- **Record identity** adds the record id: `pkg:npm/%40osdlc/corpus-sdlc-starter@0.1.0#principles/P-0002`.
  Each subpath segment is percent-encoded alone, as purl says.
- **Which corpora are packages.** A corpus is a package when the nearest `package.json` at or
  above its folder has a `name`, and its `"corpus"` field, or its own folder when it has none, is
  the corpus folder. The identity uses that `name`, so it does not depend on how the corpus is
  reached: by a package source, an npm alias or a `./` path, it is the same package. Any other
  corpus has a local identity only: it is itself, by its folder, and it has no purl.
- **Collapse by identity.** Types with the same identity are one type, and two records with the
  same identity are one record. So two installed copies of one package at one version, such as a
  profile that a corpus extends and that a corpus it references installs again inside its own
  folder, give one type: an `x-ref` to the type matches records of types built on either copy. A
  reference by id that finds one record through two chains of references is not ambiguous. It
  resolves to the copy reached through the shortest chain, so a direct reference wins. Two records
  with different identities are two matches, even with the same id.
- **One version per corpus.** Across the whole graph of a corpus, every corpus it extends or
  references at any depth, each corpus identity appears at exactly one version. A second version
  is an error, which names both versions and the chain of prefixes that brings in each. Storage
  stays nested, with one copy per chain (see The copy), so every copy of a corpus holds the same
  files.
- **Outputs carry identity.** A tool that reports, queries, builds or exports records MUST give
  each corpus's identity and version with its results, where the corpus has one, and SHOULD
  merge results with the same identity.
- **`x-identity`.** A schema MAY state its type's identity in `x-identity` at its root. It MUST be
  the unversioned type identity, such as `pkg:npm/%40osdlc/corpus-profile-sdlc#tasks`, since the
  schema file is the same at every version. Anything else is an error. In a corpus with no purl
  there is nothing to match, and a validator SHOULD warn that it does not check it. `$id` cannot
  hold the identity: JSON Schema forbids a fragment in `$id`, and the type identity has one.
- A model layer above corpus-schema, such as a kind in a pack that a corpus type is generated from,
  MAY point at the type by its identity, so each side can name the other.
- A corpus package SHOULD list the corpora it extends or references as `peerDependencies`, with a
  range, not as `dependencies`. The project that installs it then holds one version of each, which
  the one-version rule needs. pnpm and npm 7 or later install peer dependencies.

#### The copy

- `_references/<prefix>/` at the corpus root holds a read-only copy of each corpus `references`
  names, but for those referenced in place. The `sync` verb writes it, and the corpus commits it, so relative links from local files
  to a referenced corpus's records work in Obsidian and on GitHub. `extends` gets no copy.
- The copy holds every file of the referenced corpus, byte for byte, and its own `_references/`,
  so transitive references sit nested: `_references/b/_references/c/`.
- `_references/` is not part of the corpus's own files. A validator finds no type, record or nested
  corpus in it, and does not check its links.
- A link from a checked file to `_references/<prefix>/<path>` is a link to `<path>` in that corpus.
  It resolves in the installed corpus, not in the copy. `_references/<prefix>/_references/<q>/<path>`
  is a link into that corpus's own reference `q`, and needs the middle corpus to hold its copy.
- A link into `_references/<prefix>/` where `<prefix>` is in `extends` is an error: a parent gives
  types only.
- When `_references/<prefix>/` exists, or a checked file links into it, it MUST match the installed
  corpus: the same file paths, with the same bytes. A validator reports each file that differs, is
  missing or is extra, with the field `(copy)`, and says to run `sync`. It MAY cap how many files
  it lists.
- A folder or file directly in `_references/` that names no reference is an error.
- A copy is needed only by a link into it: a link or wikilink from a checked file into
  `_references/<prefix>/`, or a `wikilink` reference to the corpus's record (see Typed
  references). A corpus that references another and has no such link needs no copy, and a
  validator MUST NOT report the copy missing.

### Verbs

v0 defines two verbs.

- `validate <folder>` checks every corpus at or below the folder against this spec, and exits
  non-zero when it finds any error. It reports each problem on one line:
  `<file>: <field>: <message>`, with the file relative to the corpus root. A problem that is not
  in one field puts a word in parentheses in the field's place, such as `(data)` for data that
  does not parse or `(folder)` for a folder that cannot be read. A file or folder that cannot be
  read is an error of the corpus that holds it.
- `validate --strict <folder>` also exits non-zero when it reports any warning. It still reports
  each warning as a warning. A corpus passes `--strict` when it has no errors and no warnings.
- `validate --no-rules <folder>` skips the profile rules (see Profile rules).
- `validate --fix <folder>` first rewrites every bare-name wikilink that finds one file as a
  relative Markdown link, in the files a validator checks, except in a field in the `id` or
  `wikilink` form (see Typed references). A wikilink that holds a path stays as it is. It changes
  nothing else in those files.
- `validate` never writes `_references/`.
- `sync <folder>` writes `_references/` for every corpus at or below the folder. For each corpus in
  `references` it writes `_references/<prefix>/`, and it removes every other file there. It copies
  nothing for `extends`. It changes nothing outside `_references/`, and a second run changes
  nothing. A corpus syncs after the corpora it extends or references that sit below the same
  folder. When a corpus's root file has an error, or a corpus it names does not resolve or has
  errors of its own, `sync` writes nothing in that corpus and exits non-zero. A cycle is such an
  error, so `sync` never copies a corpus into itself.
- When a referenced corpus has turned a folder into a file, or a file into a folder, `sync`
  replaces the stale path in the copy.
- `sync` owns `_references/`: in a corpus with no `references` it empties it. It does not follow a
  symbolic link in `_references/`, and reports one as an error.

### Profile rules

A corpus package MAY ship rules that span records, which a schema cannot express one record at a
time. This section is not part of schema conformance: a validator MAY leave rules out and still
conform, and the conformance suite holds no case for them.

- A package names its rules module in package.json, as `"corpus-schema": { "rules": "<path>" }`,
  a path inside the package starting `./`. The module exports `check`, which takes the loaded
  corpus and returns problems: each a file relative to the root of the corpus being validated, a
  field, a message and a severity of `error` (the default) or `warning`.
- A validator that runs rules runs those of every corpus the validated one `extends`, at any
  depth, once its own checks find no error. It reports their problems in the form of `validate`,
  so they count toward the exit status and `--strict`. A module that cannot be loaded or run is an
  error with the field `(rules)`.
- Rules are code. They come only from `extends` packages. A validator MUST NOT run rules of a
  corpus in `references`, of the corpus being validated, or from a copy under `_references/`. It
  MUST offer a way to turn them off.

### Writing records

A tool that writes records changes only the keys it owns. It keeps key order, unknown keys,
comments and the body. In v0 a write replaces the whole file, and the last writer wins.

## Enforcement

[`@osdlc/corpus-schema`](../../ts/corpus-schema/README.md) is the reference validator. Its
`validate` command checks a folder against every rule above that a validator checks, and its
`sync` command writes the copies of the corpora a corpus references:

```sh
corpus-schema validate [--fix] [--strict] <folder>
corpus-schema sync <folder>
```

The package's tests hold it to this spec. [`suite.json`](suite.json) and the corpora under
[`corpora/`](corpora/), beside this file, are cases that name no code, so a validator in another
language can run the same ones. [S-conformance-suites](../../../docs/planning/standards/S-conformance-suites.md)
says how they are kept.

## Exemptions

None.

## Example

```text
harness-reference/
├── harness-reference.corpus-schema.md   the root file and front page
├── README.md                       narrative
├── _schema/
│   └── harnesses/
│       └── harnesses.schema.md     type "harnesses"
└── harnesses/                      its type folder
    ├── Antigravity.md
    ├── Claude Code.md
    └── google/
        └── Gemini CLI.md           records may sit at any depth
```

A record folder keeps a record's own files beside it:

```text
methods/                            the type folder of "methods"
└── Survey/
    ├── Survey.md                   the record, id "Survey"
    ├── count.py                    belongs to the record
    ├── query.sql
    └── results/
        └── counts.csv
```

A corpus that builds on a profile's types and links to another corpus's records keeps a copy of
the referenced corpus, written by `sync`:

```text
team-rules/
├── team-rules.corpus-schema.md     level: 2
│                                   extends: { sdlc: "@osdlc/corpus-profile-sdlc" }
│                                   references: { org: ../org-principles }
│                                   uses: [sdlc/tasks]
├── _references/
│   └── org/                        a copy of ../org-principles
│       ├── org-principles.corpus-schema.md
│       ├── _schema/
│       │   └── principles/
│       │       └── principles.schema.yaml
│       └── principles/
│           └── Be Kind.md
├── _schema/
│   └── rules/
│       └── rules.schema.yaml       x-extends: sdlc/principles
├── tasks/                          no type in _schema: sdlc/tasks as it is
│   └── T-0001.md
└── rules/
    └── Review Kindly.md            links to ../_references/org/principles/Be%20Kind.md
```

`harness-reference.corpus-schema.md`:

```markdown
---
corpus-schema: 0
level: 2
---

Facts about coding-agent harnesses. Start with [the harnesses](_schema/harnesses/harnesses.schema.md).
```

`_schema/harnesses/harnesses.schema.md`:

```markdown
---
$schema: https://json-schema.org/draft/2020-12/schema
title: Harness
type: object
additionalProperties: false
required: [vendor, status]
properties:
  vendor: { type: string }
  status: { enum: [current, sunsetting, retired] }
  successor: { type: string, x-ref: harnesses }
---

One harness per record. `successor` links to the harness that replaces it.
```

`harnesses/google/Gemini CLI.md`:

```markdown
---
vendor: Google
status: current
successor: "[Antigravity](../Antigravity.md)"
---

Google's open-source terminal agent. See also [Claude Code](../Claude%20Code.md).
```

## Placement

This section is guidance, not a rule. A corpus may sit anywhere; these are the recommended places.

- **In a vault**: one top-level `Data/` folder, with one corpus per app or dataset under it, named
  after it. This serves mini-apps: an app, such as an Obsidian plugin, a CLI or a small web app,
  keeps its database inside the user's vault, and the user still reads and edits it as notes.
- **In a code repository**: `corpora/<name>/`.
- **Keep corpora that link to each other side by side**, in one folder, and reference them in
  place.
- **Don't nest** a corpus inside another corpus's type folder. The spec forbids it.

## Prior art

corpus-schema is its own spec. It borrows these rules from
[mdbase](https://github.com/mdbase-dev/mdbase-spec) v0.3.0-rc (MIT), with credit:

- a nested root file starts a separate collection, and the parent stops there;
- paths with a component starting with `.`, or named `node_modules`, are not part of a collection;
- records are found at any depth, and `.md` is the default record format;
- a link resolves relative to the file that holds it;
- a link field may require its target to be of a given type;
- a writer keeps what it does not own.

It differs from mdbase in that a type is a folder holding its own schema, not a type note under
`_types/`; a wikilink holds a path, and a bare name is looked up by unique path suffix only to
report and fix it, with no tiebreakers; whole-file YAML and JSON records are allowed; and a bare
path is not a link.

## Prior art and terms: other corpora

Other documentation systems split the same jobs. Their terms place this spec's three keys.

- **DITA.** [`scope="peer"`](https://docs.oasis-open.org/dita/dita/v1.3/os/part3-all-inclusive/langRef/attributes/thescopeattribute.html)
  marks a resource that is part of the same set of content but may not be there at build time, and
  a peer map, a root map of its own that key references reach into. That is `references`: the
  target stays its own, and only links reach it.
  [`mapref`](https://docs.oasis-open.org/dita/dita/v1.3/os/part3-all-inclusive/langRef/base/mapref.html),
  [`conref`](https://docs.oasis-open.org/dita/dita/v1.3/os/part3-all-inclusive/archSpec/base/conref.html)
  and `conkeyref` pull content in, by inclusion or transclusion. corpus-schema does neither.
  [Keys](https://docs.oasis-open.org/dita/dita/v1.3/os/part3-all-inclusive/archSpec/base/using-keys-for-addressing.html)
  ([`keydef`](https://docs.oasis-open.org/dita/dita/v1.3/os/part3-all-inclusive/langRef/base/keydef.html),
  `keyref`, `keyscope`) address a target by name rather than path. That is a reference by id.
- **Sphinx** [intersphinx](https://www.sphinx-doc.org/en/master/usage/extensions/intersphinx.html)
  maps a name to another project's documentation and resolves cross-references into it. It is
  `references`, with a prefix per project.
- **Antora** builds a site from [component versions](https://docs.antora.org/antora/latest/component-version/),
  and an [`xref`](https://docs.antora.org/antora/latest/page/xref/) names a page in another
  component, as `version@component:module:page`. Each component stays its own.
- **Hugo** [module mounts](https://gohugo.io/hugo-modules/configuration/#module-configuration-mounts)
  map another module's folders into this site's tree, so its files are read as if they were local.
  `_references/` is a mount kept as a committed copy, so that tools with no mount, such as
  Obsidian and GitHub, follow the links.
- **OWL** [`owl:imports`](https://www.w3.org/TR/owl2-syntax/#Imports) merges another ontology's
  axioms into this one: its classes and its individuals together. corpus-schema splits that merge
  in two: `extends` brings the classes, the types, and `references` reaches the individuals, the
  records, without making them local.
- **AsciiDoc** [`include`](https://docs.asciidoctor.org/asciidoc/latest/directives/include/) and
  [XInclude](https://www.w3.org/TR/xinclude-11/) insert another file's content into a document.
  That is transclusion, which v0 does not define (see Future work).
- **purl**, the [package URL](https://github.com/package-url/purl-spec), names a package by its
  ecosystem, namespace, name and version, with a subpath for a path inside it. corpus-schema uses it
  for identity (see Identity). A plain URL names where a corpus is fetched from, which changes with
  mirrors and checkouts, not what it is. A new URN scheme would need its own registry and tools.
  purl already names npm and git packages, has a written spec and libraries in many languages, and
  its subpath fits a type and a record.

**Why these words.** `extends` is the word JSON Schema users and object-oriented languages already
read as "build on its types". `references` says what a corpus does with another's records: it
points at them, as a reference in a paper does, and owns nothing of them. We considered `peers`,
from DITA's `scope="peer"`, but it names a relation, not an action, and reads as symmetric when a
reference goes one way. We considered `mounts`, from Hugo, but a mount suggests the files become
local, and they do not. `uses` is the plain verb for taking a type as it is, with no new schema.

## Future work

Version 0 does not define the items below. A later version may add any of them. Until one does, a
tool treats each one as an error or, for a key in the root file, as an unknown key. So adding an
item later keeps every valid corpus valid.

### Being considered

- **Type folders below the corpus root.** Would let a corpus group its types under topic folders,
  such as `research/studies/` and `research/claims/`. `_schema/` would mirror the corpus: the type
  at `_schema/research/claims/claims.schema.md` would have the type folder `research/claims/`.
- **A vault install tool.** `corpus-schema install` would fetch the corpora a root file names into
  a cache outside the vault, and pin their versions in a `corpus-schema.lock.yaml` beside the root
  file. Would let a vault use packaged corpora with no `package.json` or `node_modules/`.
- **Links between corpora** other than to a corpus the corpus references. Would let
  a note link to a corpus it does not reference.
- **Inclusion and transclusion** of another corpus's content. Would let a note show part of
  another corpus's note in place.
- **A local record that refines or waives a referenced record** on purpose, such as a `refines`
  key. Would let a corpus adjust a record it does not own.
- **A type that extends more than one type, and renaming an inherited type or prefix.** Would let a
  type combine the fields of two parents, and a corpus pick its own names for them.
- **Schema versions and migrations.** Would let a type change its schema and move its records to
  the new shape.
- **Concurrent edits beyond last-writer-wins.** Would let two tools write one record at once
  without losing an edit.
- **Obsidian's vault-wide property types.** Would let two corpora in one vault give one key
  different types without a clash.
- **Wikilinks into a copy's own `_references/`.** Would let a wikilink reach a corpus that a
  referenced corpus references.
- **Reserved names, such as Windows device names.** Would keep ids that some file systems refuse
  out of a corpus.
- **Stable error codes.** Would let tools match a problem without reading its message. The
  reference validator has codes of its own, which the spec does not fix yet.
- **`move` and `rename` verbs** that rewrite every link to a record. Would let a record move
  without breaking links.
- **Build targets,** such as JSON, Astro, Nuxt and Obsidian Bases views. Would turn a corpus into
  a site or a data file.
- **Dialects.** Would name the Markdown a corpus's notes are written in. The root key `dialect` is
  reserved for them. `profiles` stays reserved, unused.

### Out of scope

No item is out of scope yet.
