# corpus-schema and mdbase: comparison and assessment

Checked 2026-11-16, against this branch as it stood then (corpus-schema 0.5.1). Corrected
2026-12-05 for one change on main since: `x-ref` now works inside nested objects. Sources: the [corpus-schema spec](../../../packages/conformance/corpus-schema/SPEC.md)
(version 0, package 0.5.1) and this repository; [mdbase-spec](https://github.com/mdbase-dev/mdbase-spec)
at 0.3.0 (commit `0f10c9e`, released 2026-11-15) and the other repositories of the mdbase-dev
organisation. This is a report, not a decision. The questions it leaves open are at the end.
Terms are explained in the [glossary](#glossary).

## Summary

- **The two specs solve different halves of the problem.** mdbase is a full database spec for
  **one** collection: matching, links, queries, writes, merges, packs, events and a runtime.
  corpus-schema is a small store spec whose strong part is **many** corpora: `extends`,
  `references`, `uses`, and identity. Each is thin where the other is deep.
- **Stay a separate spec.** mdbase has one author, broke compatibility between 0.2 and 0.3, and
  its engine is being rewritten inside the repository of its Connect product. The code is open
  (MIT), so the risk is direction, not licence. Borrow its rules, but do not become an mdbase
  profile.
- **The type-in-folder question.** Your doubt is right: the reason the spec gives for keeping the
  schema in the folder does not hold. A type folder is not portable once it uses `x-ref`,
  `x-extends` or `uses`. The portable unit is the corpus. But the fix is not to move everything to
  `_types/`. It is to separate two things the spec joins today: **what a type is** and **which
  folder holds its records**. Keep the schema in the folder as the default, add `_types/` for
  types that have no single folder, and allow type folders below the root.
- **Aspects.** Not possible today: one record, one folder, one type, one parent. The best fit is
  a **part**: a shared schema held under one key of a record, such as `event:`. It avoids key
  clashes, works for single records, and needs no type field. Letting `x-extends` take a list is
  a smaller, optional addition.
- **Worth taking from mdbase now:** its portable path rules, stable diagnostic codes, the rule
  that validity is reported and never guaranteed, and its lockfile and pack design for decision
  D18.

## Glossary

Terms marked (ours) come from corpus-schema or this repository. Terms marked (mdbase) come from
the mdbase spec. The rest are general.

### Folders and files

- **Corpus** (ours). A folder of Markdown notes and the files they link to. In the corpus-schema
  spec it means a folder that holds a root file. See [corpus](../../terms/corpus.md).
- **Collection** (mdbase). mdbase's word for the same thing: a folder that holds `mdbase.yaml`.
- **Root file** (ours). The file that marks a folder as a corpus and names it, such as
  `houses.corpus-schema.md`.
- **Record**. One file that holds data: frontmatter and a body in Markdown, or a whole YAML or
  JSON file.
- **Record folder** (ours). A folder that holds one record and that record's own files, such as
  a script and its results. Elsewhere in osdlc this shape is called a bundle.
- **Narrative** (ours). Every file in a corpus that is not the root file, a schema or a record:
  READMEs, essays, attachments. A validator ignores it.
- **Frontmatter**. The YAML block between `---` lines at the top of a Markdown file.
- **Vault**. Obsidian's word for a folder of notes that it opens as one workspace.

### Types and schemas

- **Type**. A named kind of record, with a schema that says which fields a record has.
- **Type folder** (ours). A folder that holds a schema file named after it, such as
  `tasks/tasks.schema.md`. Its files are records of that type.
- **Schema**. Here always a JSON Schema, draft 2020-12: a standard format for describing the
  shape of data.
- **`x-` keyword**. A keyword we add to JSON Schema. The standard lets tools add their own
  keywords, and the `x-` prefix marks them as ours.
- **Envelope**. A wrapper around a schema that holds other settings beside it. An mdbase type
  file is an envelope: the schema sits under `schema.value`, next to `match` and `collection`.
  Our schema file has no envelope. It is the schema.
- **Closed schema**. A schema that refuses fields it does not list, with
  `additionalProperties: false`. An open schema allows them.
- **`x-extends`** (ours). In a schema, names the one type this type builds on. A record must
  pass both schemas.
- **Chain** (ours). A type, the type it extends, the type that one extends, and so on.
- **Flattened schema** (ours). A type's schema with the fields of every type up its chain added,
  so that a closed child still accepts its parents' fields.
- **Binding**. Used in section 5 for the link between a folder and the type its records have.
  Today a folder is bound by holding a schema file, or by `uses`.
- **Match rule** (mdbase). A rule in a type file that says which records the type applies to: a
  path pattern, fields that must be present, or a condition on field values.
- **Part**. Proposed in section 6. A shared schema that a record holds under one key, such as
  `event:`. Our answer to aspects.
- **Aspect, mixin**. A set of fields and rules that cuts across types, so that a meal and a trip
  can both be events. `@osdlc/system-model` uses "aspect" for something else: a facet of a
  system node, with evidence.
- **Subtype**. A type that extends another. Every record of the subtype is also a record of the
  parent.

### Links and references

- **Relative Markdown link**. `[text](../folder/File.md)`, with a path from the file that holds
  it. The canonical link in corpus-schema.
- **Wikilink**. `[[target]]`, the link form Obsidian writes by default.
- **Bare name**. A wikilink that holds a name and no path, such as `[[oats]]`. A tool must
  search for the file. corpus-schema warns on it. mdbase resolves it by file name.
- **Tiebreaker** (mdbase). The fixed order mdbase uses to pick one file when a bare name
  matches several.
- **`x-ref`** (ours). In a schema, marks a field as a reference to records of a named type. It
  works like a foreign key in a database.
- **Reference form** (ours). How an `x-ref` value names its record: `link` (a Markdown link),
  `id` (the record's id) or `wikilink` (`[[id]]`).
- **Reach** (ours). Which corpora a reference can find records in. A wikilink reaches the
  corpus and the corpora it references directly. An id reaches any depth.
- **Id** (ours). A record's name: its file name without the extension, or the part of it that
  the type's `x-id-pattern` matches.
- **Polymorphic reference**. A reference that accepts records of several types, such as any
  type that extends `events`.

### Many corpora

- **`extends`** (ours). In the root file, names parent corpora whose types this corpus builds
  on. It brings types, not records.
- **`references`** (ours). In the root file, names corpora whose records this corpus links to.
- **`uses`** (ours). In the root file, gives a local folder a parent's type as it is, with no
  schema file in the folder.
- **Prefix, namespace** (ours). The short name a root file gives another corpus. Its types are
  then written `<prefix>/<type>`, such as `sdlc/tasks`.
- **The copy, `_references/`** (ours). A committed, byte-exact copy of each referenced corpus,
  kept inside the corpus so that Obsidian and GitHub can follow links into it. The `sync` verb
  writes it.
- **Profile** (ours). A corpus that holds only types, shared as a package for other corpora to
  extend. `@osdlc/corpus-profile-sdlc` is one.
- **Starter corpus** (ours). A packaged corpus that holds records for others to reference.
- **Pack** (ours). In the model layer, a declaration of kinds, relations and rules that says
  nothing about storage. A profile can be generated from it.
- **Type pack** (mdbase). A bundle of type and contract files that a tool copies into a
  collection and can later upgrade. Not the same thing as our pack.
- **Managed, seed** (mdbase). The two ways a type pack's file is owned after it is installed. A
  managed file stays the publisher's and is replaced on upgrade. A seed file becomes the user's,
  and an upgrade merges into it.
- **Lockfile**. A file a tool writes to record exactly which versions were installed, with a
  hash of each, so that every machine gets the same ones.
- **Three-way merge**. Combining two edited versions of a file by comparing each with the
  version they both started from.
- **Identity** (ours). A name for a corpus, type or record that stays the same however it is
  reached, so that two copies can be seen as one.
- **Package URL, purl**. A standard way to name a package, such as
  `pkg:npm/%40osdlc/corpus-profile-sdlc@0.3.0`. corpus-schema uses it for identity.
- **One-version rule** (ours). In everything a corpus extends or references, each corpus
  appears at one version only.

### Checking and tools

- **Level** (ours). How much a corpus declares: 0 is any folder of notes, 1 adds the root file
  and type folders, 2 gives every type a schema.
- **Validator**. A tool that checks a corpus against the spec and reports each problem.
- **Diagnostic code**. A short, fixed name for a kind of problem, such as `link_not_found`. A
  tool can match on the code and need not read the message.
- **Validity principle** (mdbase). A tool must read, list and query a record even when it is
  invalid, and report what is wrong. It must not refuse the file or fix it unasked, because any
  editor can write any bytes.
- **Conformance suite**. A set of test cases that name no code, so validators in different
  languages can run the same ones.
- **Conformance profile** (mdbase). A named set of features a tool says it supports, such as
  `core_read` or `links`.
- **Data contract** (mdbase). A versioned interface that describes fields an app relies on,
  apart from any type. A type says it `implements` the contract and maps its own field names to
  the contract's.
- **CEL**. Common Expression Language, a small language for conditions such as
  `status != "done" && priority <= 2`. mdbase uses it for queries. Kubernetes and others use it
  too.
- **Lifecycle** (mdbase). Rules that fill in values when a record is written, such as an id or
  a created date.
- **Verb**. A command a spec defines, such as `validate` or `sync`.

### Paths

- **Portable path rules** (mdbase). A list of file and folder names that a tool must refuse to
  create, because they are safe on one operating system and break or mean something else on
  another. A corpus is copied between Linux, macOS and Windows, by git, by sync tools and by
  people, so a name must work on all three. The list refuses:
  - names Windows reserves for devices, such as `CON`, `NUL` and `COM1`, with any extension;
  - characters Windows refuses, such as `<`, `>`, `:`, `"`, `|`, `?` and `*`, and `\`;
  - a name that ends in a dot or a space, which Windows removes without saying so;
  - invisible characters, which can make one name look like another, or make a name equal
    `.git` on macOS;
  - names shaped like `GIT~1`, which old Windows short names can treat as another file;
  - empty parts, `.` and `..` parts, and names or paths that are too long.

  corpus-schema refuses some of these characters in ids today. It has no rule for device names,
  short names, invisible characters or lengths.
- **Path key, case folding, NFC**. Two names are treated as the same when they differ only in
  upper and lower case, or in how an accented letter is stored. macOS and Windows see such
  names as one file and Linux sees two. Case folding removes the case difference, and NFC is
  the standard form for accented letters. mdbase calls the result a path key. corpus-schema
  says "match, ignoring case and Unicode composition".
- **Pinning the Unicode version**. Case folding is defined by tables that grow with each
  Unicode release. Naming one release in the spec makes every tool give the same answer for a
  newly added letter.
- **8.3 short name**. An old Windows form of a file name with at most eight characters, a dot
  and three more, such as `PROGRA~1`. It can be a second name for a file with a longer name.

## 1. What each project is

| | corpus-schema and the osdlc markdown packages | mdbase |
| --- | --- | --- |
| Started | Spec accepted 2026-11-05. Libraries are older. | Spec repo created 2026-01-30. |
| Spec status | Version 0, rewritten in place. | 0.3.0, called the first stable release. 0.2 is archived and not compatible. |
| Spec size | One file, 888 lines. | 16 chapters plus 4 companion profiles, about 290 KB. |
| People | This repository. | One contributor on the spec (153 commits). 108 stars. |
| Anchor user | The planning corpus, the sdlc and claims profiles, harness-reference. | TaskNotes, an Obsidian plugin with about 2,300 stars, by the same author. |
| Implementations | `@osdlc/corpus-schema` (TypeScript). A Rust validator is planned (task 32). | The engine in `mdbase-connect/runtime` (Rust, MIT), which its README calls a reimplementation with phase 1 in progress. The older CLI is retired and `mdbase-rs` is deprecated. Also an LSP and an Obsidian plugin. |
| Conformance | `suite.json`: 73 cases, with no code in them. | 52 fixture files for 0.3, a black-box testbed, named conformance profiles and claim documents. |
| Product around it | None. Libraries and specs. | mdbase Connect: a desktop app, a hosted service with a relay, app permissions, MCP. Reader, Writer and Journal apps. |
| Licence | MIT or Apache-2.0. | MIT. |

mdbase is one layer with a product on top. Ours is a stack of small libraries with a small spec
in the middle:

| Our layer | Our packages | mdbase's answer |
| --- | --- | --- |
| 1. Files | `markdown-vault-fs`, `vfs-walk`, `path-guard`, `etag-write`, `file-lock` | Inside the engine. The path rules are in the spec (chapter 02). |
| 2. Note parts | `markdown-link`, `markdown-tags`, `frontmatter-lossless`, `yaml-splice`, `gfm-table` | Inside the engine. Link and tag syntax are in the spec (chapter 08). |
| 3. Corpus model | `markdown-corpus` (Rust), `markdown-relink` | Inside the engine. |
| 4. Store spec | corpus-schema | The whole mdbase spec. |
| Body rules | `markdown-contract`, and `x-body` later (task 57) | None. mdbase does not check the body. |
| 5. Model | packs and model-schema (decision D13) | Data contracts, in part. |
| 6. Profiles | `corpus-profile-sdlc`, `corpus-profile-claims`, starter corpora | Type packs, `mdbase-contracts`. |
| 7. Query | `corpus-query`: API, CLI, REST, MCP | CEL queries and saved views, in the spec. |
| 8. Sites | `corpus-site`, `markdown-render` | None. Apps instead. |
| Writes | "A writer keeps what it does not own." No verbs. | Create, update, delete, rename and batch, with lifecycle and three-way merge. |
| Automation | None. | Events, actions and a durable runtime. |

## 2. Feature comparison

| Topic | corpus-schema | mdbase 0.3 |
| --- | --- | --- |
| Root marker | `<name>.corpus-schema.md`, `.yaml` or `.json`. The name is in the file name. | `mdbase.yaml`. No name. |
| Where a type is defined | A folder at the corpus root that holds `<folder>.schema.*`. | A note under `_types/`, at any depth, with `kind: mdbase.type`. |
| How a record gets its type | Its folder. Exactly one type. No type field. | A `type` or `types` key in the record, or else every type whose `match` rule fits (path glob, fields present, predicates, CEL). Zero, one or many types. |
| Schema format | The schema file **is** a JSON Schema 2020-12. Our keywords sit inside it as `x-*`. | JSON Schema 2020-12 inside an envelope, under `schema.value` or `schema.ref`. mdbase's own sections sit beside it: `match`, `collection`, `lifecycle`, `implements`. |
| Building on a type | `x-extends`, one parent, with a flattened schema. | Removed in 0.3. Use `$ref` and `allOf`. |
| Shared interfaces | None. | Data contracts: a versioned interface, and `implements` on a type with a field mapping. |
| Record identity | The id is the file name, or a prefix of it by `x-id-pattern`. Unique in a type, ignoring case. | The path. An optional `id_field` for wikilinks. |
| Record formats | `md`, `yaml`, `json`. | `md`, and `base` (a YAML document). JSON is left for later. |
| A record with its own files | Record folders, `x-record-file`. | None. Every `.md` is a record. |
| Canonical link | A relative Markdown link. A wikilink must hold a path. A bare name is a warning that `--fix` rewrites. | Wikilink, Markdown link or bare path. A bare wikilink resolves by file name, with three tiebreakers. |
| Typed references | `x-ref` in the schema, on a field or its items, at any depth through objects and lists. Three forms: `link`, `id`, `wikilink`. | `collection.links.<field>.target_type` and `validate_exists`. A field path or JSON Pointer reaches nested fields. |
| Other corpora | `references` (records), `extends` (types), `uses` (types as they are). Prefix namespace. `_references/` copy. | None. A link that leaves the collection is invalid. A nested `mdbase.yaml` is a hard boundary. |
| Identity across packages | Package URLs for corpus, type and record. One version per corpus in a graph. | Contract `(id, version)` and a digest. A pack id and version. No identity for a collection. |
| Sharing types | An npm package that is a corpus. Read in place through `extends`. | A type pack: files **copied into** the collection, each `managed` or `seed`, with a lockfile, digests and a three-way merge on upgrade. |
| Levels | 0, 1, 2. | Conformance profiles for tools, not levels for collections. Untyped records are fine. |
| Path safety | Ids refuse a list of characters. Case and Unicode folding. Reserved names are future work. | A full rule set: Windows device names, 8.3 short names, invisible characters, length limits. Unicode pinned to 17.0.0. |
| Diagnostics | `<file>: <field>: <message>`. Codes are future work. | Stable codes such as `link_not_found`. |
| Query | Not in the spec. `corpus-query` has its own filter syntax. | CEL, projections, grouping, saved views as records. |
| Writes | Last writer wins. `move` and `rename` are future work. | Full verbs, lifecycle values, path patterns, merge strategies per field. |
| Unique fields | None, other than the id. | `collection.unique`. |
| Defaults | JSON Schema `default` only, as an annotation. | `read_defaults`, lifecycle `set`, with clear rules for each. |
| Body | Links are checked. Structure through `markdown-contract`, later. | Links and tags are read. Structure is not checked. |

## 3. Where each is ahead

**mdbase is ahead on everything inside one collection.** Writing, renaming with link rewrites,
merging two edits, querying, path safety and diagnostics are all written down and tested. These
are the things an app needs when it reads and writes a vault that a person also edits. Two ideas
stand out:

- *Validity is reported, never guaranteed.* Any tool can write any bytes, so a tool must read,
  index and query invalid records and report on them. Our spec implies this but does not say it.
- *A contract is not a type.* An app asks for "anything that implements `tasknotes.task`", and
  each collection keeps its own type name and field names. That is the same split our decision
  D13 makes between the model and the store, placed one layer lower.

**corpus-schema is ahead on everything between corpora.** mdbase has no way to say that this
collection builds on those types, or links to that collection's records. We have a namespace
rule, a split between types and records (`extends` and `references`), identity that survives
being reached by two paths, and a one-version rule. We also have record folders, strict links
that GitHub follows, and a body-contract library. mdbase has none of these.

**Where they agree.** Both use JSON Schema 2020-12 as it is. Both skip dot-paths and
`node_modules`. Both stop at a nested root. Both resolve a relative link from the file that holds
it. Both keep what a writer does not own. Our spec credits mdbase for these.

## 4. Should we align, and how far

### Do not become a profile of mdbase

The design review for version 0 chose "own spec, borrow with credit". That is still right, for
four reasons:

1. **It would cost our strongest part.** In mdbase a link that leaves the collection is invalid.
   `references`, `_references/` and `x-ref: org/principles` have no place there.
2. **The base is not stable in practice.** 0.3 removed its own field types and `extends`. The
   older CLI was retired and `mdbase-rs` deprecated, and the current engine is a rewrite in
   progress. One person decides. "First stable release" is one day old.
3. **Its centre of gravity is a product.** The engine sits in the Connect repository, beside the
   desktop app, the hosted server and the relay. All of it is open source under MIT, so we could
   fork or vendor it. But events, actions, the runtime and Connect are where the work goes, and
   we want none of that in a store spec.
4. **Few people use it.** The spec has 108 stars and one contributor. Aligning with it buys
   little reach. Its value to us is as a source of worked-out rules.

### Take these rules now

| Rule | Why | Cost |
| --- | --- | --- |
| The [portable path rules](#glossary) (chapter 02): device names, 8.3 names, invisible characters, trailing dot or space, lengths | "Reserved names" is already in our future work. The list is the result of a real review. | Small. One section and some cases. |
| Pin the Unicode version for folding | We fold case and compose, with no version named. Two validators can disagree on a new character. | One sentence. |
| Stable diagnostic codes, using mdbase's names where the meaning matches (`link_not_found`, `link_target_type_mismatch`, `ambiguous_link`, `path_collision`) | Also in our future work. Shared names help tools that read both. | Medium. Every message gets a code, and the suite can then compare codes. |
| State the validity principle | It fixes what `loadCorpus`, `corpus-query` and `corpus-site` do with a broken record. | One paragraph. |

### Take these designs when the work comes up

- **Decision D18, installing outside the vault.** The type packs profile is a finished design
  for the same need: a lockfile with digests, and a split between `managed` resources that the
  publisher owns and `seed` resources that become the user's. `seed` is a mode we lack. Today a
  corpus either reads a parent's type in place or writes its own. "Copy the starter schema in,
  then it is mine, and upgrades merge" would suit a personal vault.
- **Rename and move.** `markdown-relink` already plans and applies link rewrites. mdbase's
  chapter 12 says what a rename verb must promise. Write our verb against that list.
- **Queries.** `corpus-query` has its own filter grammar. Before it grows, decide whether to
  adopt CEL, which mdbase, Kubernetes and others share. Not urgent.

### An mdbase export is possible, and not a goal

mdbase is not widely used, so an export to it is not worth planning for. The mapping is noted
here only because it shows how far apart the two models are. A corpus of Markdown records with
path links maps cleanly: a type folder `tasks/` becomes `_types/tasks.md` with
`match.path_glob: "tasks/**/*.md"`, the flattened schema becomes `schema.value`, and `x-ref` in
the `link` form becomes `collection.links` with `target_type`. Record folders, `.json` records,
references in the `id` form and `_references/` have no match.

## 5. Where a type is defined

> Since this report, decision [D20](decisions/D20%20Type%20definitions%20live%20in%20a%20_schema%20folder.md)
> chose a third course: every type is defined in `_schema/`, one folder per type, and a folder
> of records gets its type by name. The analysis below led to it. Its recommendation, option D,
> is replaced.

### What the spec says today

> The schema sits inside its folder so that the folder carries its own rules when it moves.

### Why that reason does not hold

A type folder carries its rules only when its schema names nothing else. In practice it does:

- `x-ref: decisions` names another type **by its name in this corpus**. Move the `tasks/` folder
  alone and the name points at nothing.
- `x-extends: plan/tasks` needs the root file's `extends` to say what `plan` is.
- A folder that `uses` a parent type holds **no schema file at all**. So the rule "the schema is
  in the folder" already has an exception, and it is the common case in a corpus built on a
  profile.

You named the only way out: every schema would have to name its related types by a full
location or identity. We have that identity (`pkg:npm/...#tasks`), but only for a corpus that is
a package. And a schema full of package URLs is worse to read and write than one that says
`x-ref: decisions`.

So the folder is not the portable unit. **The corpus is.** It has the root file, the prefixes,
the identity and the version. mdbase reaches the same place from the other side: types travel as
a pack, never as a folder.

### What the folder rule really gives, and what it costs

It gives:

- You open a folder and its rules are there. Search finds the schema by the type's name.
- No match language. "Which type is this file?" is answered by its path alone.
- No registry to keep in step with the folders.

It costs, because the type's **name**, its **definition** and its **records' location** are one
thing:

- **No nesting.** A type must sit at the root. `research/claims/` is an error.
- **A type with no records still needs a folder.** A profile is a set of folders that each hold
  one file: `tasks/tasks.schema.json`, `decisions/decisions.schema.json`, and so on. A local base
  type that exists only to be extended is the same.
- **One folder per type, one type per folder.** Two folders cannot share a local type without a
  schema file in each.
- **Folder names leak into the model.** Types are called `harnesses` and `tasks`, in the plural,
  because folders are. A comment in the design review asks about exactly this.

### Options

| | Option | For | Against |
| --- | --- | --- | --- |
| A | Keep it as it is. | Nothing to do. | All four costs stay. |
| B | Move every type to `_types/`, and bind folders by a match rule, as mdbase does. | One place for types. Nesting, sharing and many types per record all follow. Close to mdbase. | Needs a match language. A record's type is no longer plain from its path. Types leave the data they describe. Every corpus and the whole suite change. |
| C | Keep the schema in the folder, and allow type folders below the root. | Solves nesting. Small. | Does not solve types with no folder. Needs a naming rule (below). |
| D | Say that a type is a named schema and a folder is **bound** to a type. A schema inside a folder both defines the type and binds the folder: today's rule, unchanged. `_types/<name>.schema.*` defines a type and binds nothing. Type folders may sit below the root. | Every corpus valid today stays valid. Solves nesting and folderless types. Gives aspects a home. No match language. | Two places a type can be defined. More to explain than A or B. |

**What `_types/` is for.** Any schema that has no folder of records of its own:

- a base type that exists only to be extended;
- a part, such as `event` in section 6;
- the types of a profile, which today are folders that each hold one schema file.

A type with records keeps its schema in its folder.

**Recommendation: D.** It is what the spec already does, said plainly. `uses` is already a
binding with no schema in the folder, and type identity is already the name, not the path
(`...#tasks`). D adds one folder and lifts one restriction.

Three rules D needs:

1. **A type's name stays one segment, unique in the corpus.** `research/claims/claims.schema.md`
   defines the type `claims`, not `research/claims`. This matters: `<prefix>/<type>` and
   `b/c/principles` already use `/` for the namespace, so a path as a type name would be
   ambiguous. Two folders named `claims` are an error, as two types of one name are today.
2. **Binding stays by folder, and a folder has one binding.** No globs, no predicates. A record's
   type is still a function of its path.
3. **Rewrite the reason.** Something like: "The schema sits in the folder so that a reader finds
   a folder's rules where its records are. A corpus, not a type folder, is the unit that moves."

Do not add match rules. They are the price of mdbase's flexibility: every tool must evaluate
every type against every record, and a typo in a predicate silently changes what a record is.

Version 0 may still break corpora, so option B stays open for later. It is not the place to
start: with every type in `_types/`, binding a folder to a type needs either a match language or
a list in the root file.

## 6. Aspects: one entity, several types

### Today

A record has one type, from its folder. A type has one parent. "A type that extends more than
one type" is in the spec's future work. Task 55, augment, lets a pack add namespaced keys to
another pack's kind. That is the nearest thing we have, and it is in the model layer.

### What mdbase does

Two separate things:

- **A record can match several types.** It must pass every one. Conflicts between their settings
  are a defined error, `type_conflict`.
- **A type can implement several contracts**, each with a field mapping, so the type keeps its
  own field names.

### Two cases that look alike

Take a life journal whose records share properties around events, where the events are of very
different kinds. That can mean two things, and they want different tools.

**Kinds of one thing.** Every record is an event: a workout, a meal, a trip. This is not an
aspect, and two ways work today:

- *Subtypes.* A base `events` type, and `workouts`, `meals` and `trips` that each say
  `x-extends: events`. `x-ref: events` already matches all of them. The cost is a folder per
  kind.
- *One type with a `kind` field.* One `events/` folder, and plain JSON Schema `oneOf` or
  `if`/`then` on `kind`. The timeline stays in one folder. A reference field that one kind needs sits
  under `properties`, since `x-ref` is not read inside `oneOf` or `if`/`then`.

**Things that are also events.** A meal is first a `meals` record and a trip a `trips` record,
and each also has a when, a where and people. This is the aspect case.

### Parts: an aspect as a nested field

A **part** is a shared schema that a record holds under one key:

```yaml
# meals/2026-11-10-breakfast.md
food: "[Oats](../foods/oats.md)"
event:
  date: 2026-11-10
  place: home
  with: ["[Sam](../people/Sam.md)"]
```

The part is defined once, in `_types/event.schema.md`, and each type that wants it declares the
property and points at it.

Why this fits better than mixing fields in at the top level:

- **No key clashes.** Two parts cannot both claim `status`, since each sits under its own key.
  This is the same idea as task 55's prefixed keys, with nesting in place of a prefix.
- **No closed-parent problem.** A type with `additionalProperties: false` declares one more
  property, as it does for any field.
- **Aspects on single records, with no type field.** Where `event` is optional, a record has the
  aspect when it holds the key. "A record carries no type field" stays true.
- **Plain to query.** "Every record with an `event`" is a filter on one key.
- **Plain to read.** The record shows which fields belong to which aspect.

What the spec needs for it:

1. **Shared schemas.** Today each type's schema stands alone, and a `$ref` in one type's schema
   does not resolve to another's. A type must be able to point at a part: by `$ref` to a schema
   in `_types/`, or by a keyword of ours that names it as `x-ref` names a type. The second keeps
   the prefix namespace, so a profile can ship parts: `plan/event`.
2. **`x-ref` below the top level**, so `event.with` can refer to people. The spec has this now.
3. **Later, a way to refer to "any record with this part"**, if a reference should accept a
   meal or a trip because both hold an `event`. Not needed at first.

What it does not give is a field mapping. A type that already calls the date `when` at its top
level must move it under `event`. mdbase's `implements` solves that by mapping names. It belongs
in the model layer with packs and kinds, if we ever need it.

### Several parents, as a smaller addition

`x-extends` could also take a list: `x-extends: [plan/tasks, auditable]`. Most rules already
cover it. A record must pass every schema up its chain "as if joined by `allOf`", and `x-ref`
matches "a type whose chain holds it", so `x-ref: auditable` would match every type that extends
it. It needs rules for a closed parent that rejects a sibling's fields, for two parents with
different `x-record-file` values, and for two parents that declare one key with different
meanings.

It applies to every record of a type, never to single records, and it puts all fields at the top
level, where they can clash. So parts cover more cases with fewer new rules. Add several parents
only if a real case needs flat fields.

### Recommendation

1. Use subtypes or a `kind` field for kinds of one thing. Nothing new is needed.
2. Add parts for aspects: shared schemas in `_types/`. `x-ref` in nested objects is already
   there.
3. Leave several parents, and a reserved key that lists a record's extra types, until a case
   needs them.

A naming note: `@osdlc/system-model` already uses "aspect" for a facet of a system node with
evidence. If corpus-schema takes the word, [docs/terms](../../terms) should say which is which.
"Part" avoids the clash.

## 7. Overall assessment of corpus-schema

### Strengths

- **Small and plain.** One file a person can read in a sitting. The schema file is a JSON Schema
  and nothing else, so any JSON Schema tool reads it.
- **The multi-corpus design is the real contribution.** Types and records are brought in by
  separate keys, names are scoped by prefix, identity is a package URL, and a graph holds one
  version of each corpus. The prior-art section shows the choices were compared. Nothing in
  mdbase matches it.
- **Strict links.** One canonical form that GitHub, Obsidian and docs generators all follow, and
  no fallback by name. This is a clearer position than mdbase's tiebreakers.
- **A conformance suite with no code in it**, so a second validator can be held to the first.
- **Levels.** A plain folder is already level 0, so adopting the spec is a slope, not a step.
- **It is used.** The plan in this folder is a level 2 corpus built on a profile.

### Weaknesses and risks

1. **Name, definition and location of a type are one thing.** Section 5. This is the main
   structural limit, and nesting, parts and folderless types all run into it.
2. **`_references/` is the costliest idea in the spec.** A byte-exact, committed, nested copy of
   every referenced corpus, so that Obsidian and GitHub can follow a link. It brings the copy
   check, the `sync` verb, nested copies of copies, and two reach rules: a wikilink reaches direct
   references only, and an id reaches any depth. Nothing is wrong in it, but most of the spec's
   hard cases live here. It is worth asking which corpora need a copy at all. A corpus that
   refers by id needs none, and the spec already says so.
3. **Three reference forms.** `link`, `id` and `wikilink` have different reach, different fix
   behaviour and different needs for a copy. Each has a reason. Together they are the part a new
   reader will get wrong.
4. **Identity needs npm.** A corpus has a package URL only if a `package.json` names it. A corpus
   in a vault, which is the mini-app use case, has "a local identity only". The root file's `id`
   key exists but identity does not use it. See "Identity without a package" below.
5. **The type-level keywords are becoming an envelope.** `x-extends`, `x-identity`,
   `x-id-pattern` and `x-record-file` sit at the root of the schema and describe the type, not the
   data. `x-body` is next. This is fine while there are five. mdbase put such things outside the
   schema from the start. If display names, unique fields or defaults arrive, decide then whether
   they stay as `x-*` keywords or move beside the schema.
6. **There is no uniqueness rule** other than the id.
7. **The id prefix rule is subtle.** "The longest part that ends just before a `-` and that every
   pattern up the chain matches" is correct and hard to predict.
8. **No write verbs, no query in the spec, no codes.** All three are named as future work.
   `markdown-relink` and `corpus-query` already hold most of the code.
9. **One implementation.** `validate.ts` is 1,869 lines in one file. The suite exists so a Rust
   validator can follow, and until one does, the spec and the TypeScript code are hard to tell
   apart.
10. **Churn.** The spec is eleven days old and the package is at 0.5.1. That is right for version
    0, but each of the items above gets more expensive to change with every corpus that exists.

### Identity without a package

With no package, a corpus is only its folder. That has four effects:

- **Two copies are two corpora.** Nothing says that one journal reached by two paths, or copied
  to two places, is the same corpus. The same record can appear twice in results.
- **The one-version rule cannot apply.** There is no name or version to compare.
- **Outputs carry no identity.** Results from two tools or two machines cannot be merged or told
  apart.
- **Another corpus can reference it only by a relative path.**

Recommended: a corpus with an `id` in its root file and no package takes its identity from that
`id`, and two corpora with one `id` are one corpus. The limit is that an `id` has no registry
and no version. So it gives collapse and labelled outputs, and it does not give the one-version
rule. A corpus that needs versions is published as a package. The form of the identity, such as
`pkg:generic/<id>`, is settled with decision D18, which is about the same vault case.

### Verdict

corpus-schema is sound, and it is not a smaller mdbase. It answers a question mdbase does not
ask: how do several bodies of typed notes build on and point at each other. Keep it separate,
keep it small, and spend the next changes on the one place where the model is tighter than it
needs to be: the join of a type's name, definition and folder. Take path rules, codes and the
pack and lockfile design from mdbase. It is a source of good rules, not a target to align with.

## Suggested order

1. Rewrite the reason for the schema's place, and allow type folders below the root.
2. Add `_types/` for schemas with no folder, and let a type point at a shared schema there.
3. Use `x-ref` in nested objects, which the spec now has. With step 2 this gives parts.
4. Adopt the portable path rules, pin the Unicode version, state the validity principle.
5. Add diagnostic codes, and let the suite compare them.
6. Give a corpus with no package an identity from its `id`, with decision D18. Use the type
   packs profile as the starting point for D18's lockfile.

## Answered

- **Aspects on single records are wanted.** Parts give them (section 6).
- **Breaking changes are still acceptable** at version 0. Option D is recommended anyway, and
  option B stays open.
- **An mdbase export is not a goal.** mdbase is a source of ideas.
- **A corpus with no package should take its identity from its `id`.**

## Open questions

1. **How does a type point at a part?** By `$ref` to a file, or by a keyword that names it in the
   prefix namespace.
2. **Should a nested type's name be its folder name alone?** The report says yes, to keep `/` for
   the namespace. The other choice is a new separator for prefixes.
3. **What form does an identity from `id` take**, and should two corpora with one `id` and
   different files be an error or a warning?
