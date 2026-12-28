# @osdlc/pack-schema

Data models drift when each tool keeps its own copy of them. A task has one set of fields in the
types, another in the validator and a third in the JSON Schema. This package keeps the model in
one place. You write it once as a **pack**, a versioned bundle of YAML files. The package reads
the pack and emits TypeScript types, JSON Schema, zod schemas and a
[corpus-schema](https://github.com/osdlc/osdlc/tree/main/packages/ts/corpus-schema#readme) profile from it. It also validates values against the
pack.

It is for authors of a typed model, such as tasks, decisions or packages, who keep the values as
Markdown notes or JSON and want one source for every check. A model is a graph: nodes of some
**kinds**, each a record of properties, joined by **relations**. One pack can require another and
add properties to its kinds. The package holds no kinds of its own.

Do not use it for a single schema that you can write by hand in JSON Schema or zod. It does not
read or write the notes, and it does not query the graph. [When to use it](#when-to-use-it) names
the tools for other jobs.

## Install

```sh
npm install @osdlc/pack-schema
```

`pnpm add @osdlc/pack-schema` and `yarn add @osdlc/pack-schema` work too. For the command line
alone, `npx @osdlc/pack-schema build <dir>`.

ESM only. Node.js 22 or later. The package has a library and a `pack-schema` command.

A small pack:

```yaml
pack: notes
version: 0.1.0
requires: { base: ^0.1.0 } # Document, a record, comes from base
enums:
  NoteState: [open, closed]
kinds:
  note:
    version: '1'
    extends: Document # its title, created and tags come first
    strict: true # no keys beyond those declared
    props:
      id: { type: string, pattern: '^N-[0-9]{4}$', required: true }
      state: { enum: NoteState, default: open }
      about: { list: { ref: [note, package] }, default: [] } # an edge: notes.note.about
      closed_on: { type: string, format: date }
    rules: [{ requiredWhen: { prop: closed_on, where: { state: closed } } }]
    document: { type: note, links: wikilink } # kept as markdown: type: note, refs as [[N-0001]]
```

| Term             | Means                                                                                                                                                                   |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| pack             | A versioned bundle of declarations: `pack.yaml` and the files it includes. Its id prefixes every name it declares: `base.Document`.                                     |
| kind             | A node type of the graph: a record whose values the graph holds.                                                                                                        |
| record           | A named set of properties, with rules, that kinds and other records extend or use as a property's type.                                                                 |
| alias            | A named property spec (`IsoDate: { type: string, pattern: … }`), used as a type.                                                                                        |
| enum             | A named list of string values.                                                                                                                                          |
| ref              | A property whose value is the id of a node of given kinds (`ref: note`), or of any kind with an id (`ref: '*'`).                                                        |
| relation         | An edge between kinds. A ref implies one; the `relations` block declares one not stored as a property.                                                                  |
| augment          | Properties one pack adds to another pack's kind or record, keyed `<pack>.<prop>`.                                                                                       |
| rule             | A check across properties: `requiredWhen`, `allowedWhen`, `forbiddenWhen`, `matchesWhen`, `contains`.                                                                   |
| document binding | A kind's `document` key: how a value is kept as a markdown file, frontmatter and body. It names the document type, its folder, the file of a record kept in a folder, how refs are written, and the body's sections. |

## Use

```ts
import {
  compile,
  createValidator,
  emitCorpusProfile,
  emitJsonSchema,
  emitTypes,
  loadPack,
} from '@osdlc/pack-schema'
import { emitZod } from '@osdlc/pack-schema/zod'

const { packs, errors } = loadPack('packs/acme') // acme and every pack it requires
const { ir } = compile(packs) // errors are values: { file, path, message }
const validate = createValidator(ir)
validate('team', { id: 'team-core', title: 'Core', created: '2026-11-07' })
// { ok: true, value: { ...with defaults }, issues: [] }
emitTypes(ir, 'acme') // types.ts source
emitJsonSchema(ir, 'acme.team') // JSON Schema 2020-12
emitZod(ir, 'acme.team') // a z.ZodObject
emitCorpusProfile(ir, 'acme') // { 'acme.corpus-schema.md': …, '_schema/teams/teams.schema.json': …, … }
```

```sh
pack-schema build packs/acme             # write packs/acme/generated/
pack-schema check packs/acme             # report drift, write nothing; exit 1 when out of date
pack-schema build packs/acme --pack base=packs/base   # where a required pack is
pack-schema corpus packs/acme --out profile            # write its corpus-schema profile
pack-schema corpus packs/acme --out profile --check    # report drift; exit 1 when out of date
pack-schema diff published/pack.json packs/acme/generated/pack.json   # exit 1 when the version bump is too small
```

## Pack format

`pack.yaml` at the root of the pack directory. `tests/fixtures/base/pack.yaml` uses every key;
`tests/fixtures/intent/pack.yaml` is a larger pack: a principle and a standard that share a base.

| Key           | Holds                                                                                |
| ------------- | ------------------------------------------------------------------------------------ |
| `pack`        | the id: lowercase letters, digits, `-`                                               |
| `version`     | semver                                                                               |
| `description` | one line                                                                             |
| `requires`    | other packs by id, each a semver range: `{ base: ^0.1.0 }`                           |
| `include`     | globs of more files, relative to the pack; each holds the six keys below, merged in |
| `records`     | named records: `props`, `extends`, `strict`, `rules`, `description`                  |
| `aliases`     | named property specs                                                                 |
| `enums`       | named value lists: `[a, b]` or `[{ value, description, meta }]`                      |
| `kinds`       | the node types: records, plus the keys in [Kinds](#kinds)                            |
| `relations`   | edges between kinds not stored as a property                                         |
| `augment`     | properties added to another pack's kind or record                                    |

Records and aliases share one namespace: a spec's `type` names either.

### Property spec

One shape for every property, list item and map value: exactly one form, then constraints.

| Form    | Value                                                                                                 |
| ------- | ----------------------------------------------------------------------------------------------------- |
| `type`  | a built-in (`string`, `integer`, `number`, `boolean`), a record or an alias                           |
| `enum`  | an enum's name, or an inline list                                                                     |
| `const` | one scalar                                                                                            |
| `list`  | the item spec                                                                                         |
| `map`   | the value spec; keys are strings                                                                      |
| `ref`   | a kind, a list of kinds, or `'*'` for any kind; the value is an id (see [Refs](#refs-and-relations)) |

| Key                      | Applies to      | Means                                                             |
| ------------------------ | --------------- | ----------------------------------------------------------------- |
| `pattern`                | string          | an ECMAScript regex the value must match                          |
| `minLength`, `maxLength` | string          | length in code points                                             |
| `format`                 | string          | `date` or `date-time` (RFC 3339), `uri` (RFC 3986, with a scheme) |
| `minimum`, `maximum`     | integer, number | inclusive bounds                                                  |
| `minItems`, `maxItems`   | list            | length                                                            |
| `unique`                 | list            | no two items equal                                                |
| `relation`, `inverse`    | ref             | the relation the ref stores, and its name read backwards          |
| `nullable`               | any             | `null` is a value too                                             |
| `description`            | any             | carried into JSON Schema; a property's or an alias's into JSDoc in its own pack's `types.ts` too; a property's into zod too |
| `required`               | a property      | must be present, unless it has a default                          |
| `default`                | a property      | filled in when absent; checked at compile                         |

Dates are not built-ins: declare `IsoDate: { type: string, pattern: ... }` or use `format`.

### Records

| Key           | Means                                                             |
| ------------- | ----------------------------------------------------------------- |
| `props`       | named properties, in order                                        |
| `extends`     | records mixed in first, in order                                  |
| `strict`      | no properties beyond those declared (but see [Augment](#augment)) |
| `rules`       | cross-field rules, below                                          |
| `description` | one line                                                          |

A record inherits everything from the records it extends: their props, in order, then its own; their
rules, then its own; and `strict`, true when any base is strict. What it declares wins: a prop of
the same name replaces the inherited one in place, keeping key order, and `strict` set on the record
overrides what it inherits.

### Kinds

A kind takes every key of a record, and:

| Key        | Means                                                                 |
| ---------- | --------------------------------------------------------------------- |
| `version`  | the version of the kind's shape, any string; a document may record it |
| `meta`     | free-form; carried into the IR untouched                              |
| `document` | the document binding, below                                           |

The key is `document` because it binds the kind to one store, markdown files; another store would
get a key of its own.

| `document.` | Means                                                                                                                                                                                                                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `type`      | the value of the document's `type` key. Compile adds `type: { const: <type>, required: true }` as the first prop, with the description of a `type` the kind inherits. A kind may declare `type` itself, to make it optional, only as that const. A reader maps document type to kind by it |
| `folder`    | the folder a corpus keeps these documents in: the type folder of the [corpus-schema profile](#corpus-schema-profile). Lowercase letters, digits, `-` and `_`. Default `type` |
| `recordFile` | the file that holds a record kept in a folder of its own, such as `README.md` for `D-0001-a-slug/README.md`: corpus-schema's `x-record-file`. A file name ending `.md`, `.yaml` or `.json`. Unset, a record folder's file is named after the folder |
| `links`     | how a ref is written: `id` (the default), the bare id, or `wikilink`, `[[<id>]]` or `[[<id>-<slug>]]`                                                                                                                                                                                      |
| `crossProject` | whether a ref may name a record of another project, as `<project>:<id>`: `[[dev:S-0001]]` under `wikilink`. Default false |
| `body`      | `order` (`strict`: sections in declared order, or `none`), `allowUnknown` (whether other sections may appear) and `sections` (a name, or `{ name, optional, aliases }`). Carried, not checked                                                                                              |

### Refs and relations

A ref names its target kinds. In the model its value is an id; the document binding says how a
markdown file writes it, and `src/wikilink.ts` holds everything about the `wikilink` form. The id
alternates the target kinds' `id` patterns, or admits any id for `'*'` or a target that declares
none. A kind a ref targets must give its `id` pattern as `^…$` with no other top-level `^`, `$` or
`|` (`^(?:A|B)-\d+$`, not `^A-\d+$|^B-\d+$`). A ref takes no string constraints: its pattern is
built.

A model may span several projects, each with its own records. A kind that sets
`document.crossProject` may point into another one: the id follows the project's name and a `:`,
`[[dev:S-0001]]` or `[[dev:S-0001-use-the-seam]]`, and bare `dev:S-0001` under `links: id`. The id
is checked against the ref's kinds as any other. A project's name is any text without `:`, a line
break, a tab or wikilink syntax (`[`, `]`, `|`, `#`), and with no space at either end, since a project may be named after a folder.
The harness checks only the form: whether the project and the record exist is for the store that
holds them. `refTarget` reads a stored value as `{ id, project? }` and `refValue` writes one.

A ref to `*`, or to a kind with no `id` pattern, says nothing about an id's form. So in a kind that
sets `crossProject`, what stands before the first `:` of such a ref is read as the project, even
where some kind's own ids hold a `:`.

Every ref a kind holds, itself or as list items or map values, through aliases, implies a relation
in `ir.relations`. It is named `<kind>.<prop>` (`base.note.about`), or `<pack>.<relation>` when the
ref gives `relation:`; every kind that inherits that ref then shares the one relation. `inverse:`
names it read from the target. Such a relation has `via`, the prop that stores it. Refs inside a
record a prop holds (a list of `Source` records, say) imply none.

One field per meaning. A field may point at several kinds when the meaning is the same for all of
them: `depends_on` is "this can't start until that is finished", whether that is a task, a decision
or a milestone. A different meaning gets its own field, because each field is one edge type with
one inverse. `related` is the untyped "see also". What "finished" means for each target kind (a
task closed done, a decision accepted, a milestone closed done) is for a checker over the graph,
not the pack.

Store an edge as a ref when the holder owns it and a document writes it, as `parent:` or
`depends_on:` are. Declare it under `relations` when no document holds it, or when it carries its
own properties:

| Key                   | Means                             |
| --------------------- | --------------------------------- |
| `from`, `to`          | a kind, a list of kinds, or `'*'` |
| `inverse`             | the name read from `to` to `from` |
| `props`               | edge properties                   |
| `description`, `meta` | as on a kind                      |

Two refs naming one relation the `relations` block does not declare must store it in a prop of
one name with the same targets and inverse. A ref may also name a declared relation, to store it
and give it a description and `meta`: the holder must be in its `from` and the targets in its
`to` (`'*'` admits any), the relation may have no `props`, and the ref gives no `inverse`. Each
holder's ref may name its own targets, but all must use one prop name, which the relation's `via`
records; each kind a specific `from` lists must hold it. A containment tree is one:
`parent: { ref: [package, repo], relation: contained_by }` on each kind that can be contained,
against `contained_by: { from: '*', to: '*', inverse: contains }`. A pack that requires that one
joins its tree the same way, naming the relation qualified: `relation: system.contained_by`. A bare
`contained_by` there is an error, not a second tree.

### Augment

`augment` adds properties to another pack's kind or record, one entry per target. Each is keyed
`<pack>.<prop>` in the IR and in documents: acme's `owner` on `base.Document` is `acme.owner`. A
declared prop's name has no `.`, so an augment never meets one, and adding to a record reaches every
kind that extends it, in the record's place.

A strict record admits a key `<pack>.<prop>` when `<pack>` is not loaded, and passes it through
unchecked: it belongs to an augment this reader does not have. Every other undeclared key is an
error, including one prefixed with a loaded pack, whose augments are known. So a file another pack
has augmented still loads in a reader without that pack, and a strict kind stays strict for every
pack the reader has.

### Rules

Each rule names one property. `where` maps properties to a value or a list of values (any of them);
all must hold. `allowedWhen`, `forbiddenWhen` and `matchesWhen` test whether a property is present,
so they may not name one with a default; a `matchesWhen` spec must be the same shape of value as the
property it narrows, and `contains` needs a list. This holds for an inherited rule too. When a record
or kind declares the property again, or takes it from another base, the rule must still fit it.

| Rule            | Keys                                           | Fails when                                                                    |
| --------------- | ---------------------------------------------- | ----------------------------------------------------------------------------- |
| `requiredWhen`  | `prop`, `where`, `message`                     | `where` holds and `prop` is absent                                            |
| `allowedWhen`   | `prop`, `where`, `message`                     | `prop` is present and `where` does not hold                                   |
| `forbiddenWhen` | `prop`, `where`, `message`                     | `prop` is present and `where` holds                                           |
| `matchesWhen`   | `prop`, `where`, `spec`, `message`             | `prop` is present, `where` holds and the value fails `spec` (a property spec) |
| `contains`      | `prop`, `pattern`, `min` (1), `max`, `message` | the list has fewer than `min` or more than `max` items matching `pattern`     |

### Names

Kinds and relations are `lower_snake`; records, aliases and enums are `PascalCase`. Within a pack,
no two declarations may share a name in `types.ts`: a record, an alias, an enum, a kind's
PascalCase, a relation's `<Name>Props`, or the `Kind`, `Kinds`, `Relation` and `Relations` it always
declares. An unqualified name resolves in the declaring pack, then in the packs it requires
directly; found in two of those, it is ambiguous. `base.Document` qualifies. Every name is qualified
at load, so a later version of a required pack cannot change what a name means.

## Outputs

`pack-schema build <dir>` writes `<dir>/generated/`, which is committed:

| File                        | Holds                                                                                                                                                                         |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pack.json`                 | the pack's own declarations, includes merged, shorthand expanded, names qualified (a `Pack`)                                                                                  |
| `types.ts`                  | a type per kind, record, alias and enum; `Kind` and `Relation` unions; `Kinds` and `Relations` maps (of the declared relations no ref stores). Imports nothing: other packs' types are inline |
| `schema/<kind>.schema.json` | JSON Schema 2020-12 for each kind, named types under `$defs`                                                                                                                  |
| `packs.ts`                  | data only: `pack`, and `packs` (it and every pack it requires, imported from `@osdlc/pack-<id>/packs`)                                                                        |
| `index.ts`                  | binds the pack: re-exports `pack` and `packs`, compiles `ir`, and makes a typed `validate` that resolves this pack's kind names first                                         |

While the pack's version is 0.x, `types.ts` tags each type it declares `@experimental`, because a
minor release may change it. From 1.0.0 the tag is gone.

A type marks a property optional only when it is neither required nor defaulted: the types describe
a value after `validate`.

`pack.json` holds declarations, not the flattened IR, because the IR depends on which packs are
loaded together: a kind's flattened props include what other packs augment, and its strict check
admits keys of packs that are absent. A reader loads the `pack.json` of every pack a project names
and calls `compile`, which is cheap.

## corpus-schema profile

`emitCorpusProfile(ir, pack, options)` writes a pack as a profile for
[corpus-schema](https://github.com/osdlc/osdlc/blob/main/packages/conformance/corpus-schema/SPEC.md),
the spec for a folder of Markdown records: a corpus that holds types and no records. The pack is the
model; the document binding maps each kind to markdown; corpus-schema checks that store. So the
profile carries only what corpus-schema can check, and the pack keeps the rest.

| Pack                                    | Profile                                                                                           |
| --------------------------------------- | ------------------------------------------------------------------------------------------------- |
| a kind with a `document.folder` or `document.type` | a type, `_schema/<folder>/<folder>.schema.json`; `<folder>` is `document.folder`, else `document.type`. It says `x-abstract: true`, because a profile holds no records |
| the kind's JSON Schema                  | the type's schema, without `default` or `description`                                             |
| the kind's `id` pattern                 | `x-id-pattern`, as it is. corpus-schema takes as the id the longest part of a file name it matches: the whole name, or a part ending before a `-`, so `<id>-<slug>.md` has the id `<id>` |
| `document.recordFile`                   | `x-record-file`                                                                                   |
| a ref, or a list of refs, through aliases | `x-ref` on the property or its `items`: the target's type, or a list of types for several; `x-ref-form` is `document.links` (`id` or `wikilink`). The pattern stays beside it |
| `document.crossProject`                 | the ref's pattern admits `<project>:` before the id; `x-ref` and `x-ref-form` are as for any ref. corpus-schema has no form for a ref into another project, so it reports one as naming nothing, and the profile's README says so |
| a ref to a kind of a required pack      | `x-ref: <pack>/<folder>`                                                                          |
| `requires`                              | `extends` in the root file: `<pack>: '@osdlc/corpus-profile-<pack>'` (`parent` names another package) |
| `strict`                                | `additionalProperties: false`, with another pack's `<pack>.<prop>` keys still allowed            |
| rules                                   | as the pack's JSON Schema holds them: `if`/`then`, and `contains` for a `contains` rule          |

Not carried: defaults, relations and inverses, augments as such (their props are in the flattened
kind), rules past what JSON Schema holds, and body sections. The profile puts `x-ref` only on a
top-level property and its `items`, and corpus-schema names types, so a ref in a map value, in a
record a prop holds, in a rule's spec, to `'*'`, or to a kind with no folder keeps its pattern and
has no `x-ref`.

The profile is for version 0 of the corpus-schema spec, in the layout of corpus-schema 0.9 or later,
which keeps types in `_schema/`. Before 0.2 this package wrote each type to
`<folder>/<folder>.schema.json`. Build an older profile again to move its types.

| Option  | Means                                                                                       |
| ------- | ------------------------------------------------------------------------------------------- |
| `inline` | hold the types of every pack the pack requires, at any depth, in place of `extends`        |
| `links` | how refs are written, in place of each kind's `document.links`                              |
| `parent` | the package name of a required pack's profile                                              |

`pack-schema corpus <dir> --out <dir>` writes the profile. It removes a file it no longer emits only
when the file name has the shape of one it writes (`<name>.corpus-schema.md`, `README.md`,
`_schema/<type>/<type>.schema.json`, or `<type>/<type>.schema.json` as it wrote before 0.2) and the
file carries the line `Generated by @osdlc/pack-schema; do not edit.` (in JSON, as `$comment`). It
leaves every other file, and prints a warning for one whose name has that shape. It does not follow
symbolic links. It refuses a folder that is a symbolic link, or that holds one at a path it would
write; a folder that holds the pack; and a folder that holds files and no `<name>.corpus-schema.*`
root file. `--check` writes nothing and exits 1 when the folder is out of date. `--inline` and
`--links` are the options above.

## Comparing two versions

A pack's version is the version of its schema, so a bump that is too small breaks the packs that
require it. `pack-schema diff <old> <new>` compares the `pack.json` of the published version with the
one to release. It lists each change, and the smallest version the changes need:

```console
$ npm pack @osdlc/pack-acme && tar -xzf osdlc-pack-acme-*.tgz   # the published version, in package/
$ pack-schema diff package/dist/generated/pack.json src/generated/pack.json
breaking kinds.team.props.lead: removed
addition enums.TeamState: 'paused' added
patch kinds.team.description: changed
acme 0.1.0 -> 0.1.1: needs a minor bump, 0.2.0 or later; 0.1.1 is too small
```

| Level      | Needs                              | Such as                                                                                                                                                                                                 |
| ---------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `breaking` | a major release; minor while 0.x   | a declaration, prop, enum value or ref target removed or renamed; a prop made required; a pattern changed; a bound tightened; a rule added; a relation given its first props; a default set, changed or removed; `extends` or a document binding changed, except `crossProject` set; a required pack added or its range narrowed |
| `addition` | a minor release                    | a declaration, optional prop, enum value or ref target added; a pattern, bound or rule removed or loosened; `document.crossProject` set; a kind's `version` changed                                                                 |
| `patch`    | a patch release                    | a description, `meta` or a rule's message changed; declarations put in another order                                                                                                                    |

A change the command cannot show to be harmless is breaking. It does not compare two patterns, for
example, so a looser pattern counts as breaking too. Two kinds of addition can still reach a consumer:

- A reader may meet a value it did not expect: a new enum value, or no value in a prop that is now
  optional or nullable.
- A new optional prop checks a key that a record which is not `strict` let through unchecked.

It exits 0 when the new version is `needs` or later, 1 when it is too small, and 2 when it cannot
compare the files: one does not read as a `pack.json`, or they are of two packs. A prerelease such as
`0.2.0-rc.1` counts as `0.2.0`. `--json` prints `{ pack, from, to, changes, bump, needs, ok }`.

It reads only the two files, so it does not see a change in a pack that this one requires. A new
prop on a record that extends one of a required pack may replace a prop it inherits. The command lists
it as an addition and says to check that.

## A pack package

A pack ships as `@osdlc/pack-<id>`, its `generated/` exported by subpath, so a consumer that wants
only the types loads no code. `tests/fixtures/acme/package.json` is the example.

| Export        | File                             | Holds                                                                         |
| ------------- | -------------------------------- | ----------------------------------------------------------------------------- |
| `./types`     | `generated/types.ts`             | types; no runtime code                                                        |
| `./schema/*`  | `generated/schema/*.schema.json` | JSON Schema                                                                   |
| `./pack.json` | `generated/pack.json`            | the declarations, for a reader in any language                                |
| `./packs`     | `generated/packs.ts`             | the declarations of it and every pack it requires, as data; compiles nothing |
| `./validate`  | `generated/index.ts`             | `ir`, those packs compiled, and `validate`, bound to this pack's kind names   |

Import `./packs` to compile a pack with others (`compile([...a.packs, ...b.packs])`), and
`./validate` to check values of one pack with what it requires.

`loadPack` finds a required pack through `paths` (an id-to-directory map; the CLI's `--pack`), then
by Node resolution of `@osdlc/pack-<id>/pack.json` from the requiring pack. How it was found does
not change the output: a generated `packs.ts` always imports a required pack as
`@osdlc/pack-<id>/packs`, which the package manager, or tsconfig `paths` in development, resolves.

## Validation

`createValidator(ir, { pack })` makes `validate`; a kind is named qualified or by its local name,
which resolves in `pack` first, else in the one pack that declares it. `validate(kind, value)`
returns `{ ok, value, issues }`. `value` is a copy with defaults filled in, declared properties
first in declared order. Each issue is `{ path, message, rule }`: `path` is a JSON pointer, `rule`
the constraint that failed (`required`, `pattern`, `contains`, … or `kind` for an unknown kind).

The emitted JSON Schema accepts the same values (`tests/cases.ts` runs every case through both, the
schema through ajv), with one difference: rules there see the value as written, while the
validator's rules see it after defaults. A property with a default is never in the schema's
`required`.

`evaluateRule(rule, value, test)` is the one evaluation of a rule; the validator and the zod emitter
call it and differ only in their wording (`ruleMessage` is the validator's) and in how `test` checks
a `matchesWhen` spec.

## zod

`emitZod(ir, name, options)` from `@osdlc/pack-schema/zod` builds a `z.ZodObject` for a kind, or a
record by qualified name. By default it reads values as the validator does (`tests/zod.test.ts` runs
every case through both): patterns with the `u` flag, a non-strict record that keeps undeclared keys
(`z.looseObject`), rules checked even when a prop fails, and a constraint zod has no method for (on
a nullable alias, an enum, a `types` overlay, an alias where it recurs in itself) kept as a refinement. A strict record is a `z.object`
with a check for undeclared keys that passes another pack's (see [Augment](#augment)), or with
`foreign: 'reject'` a `z.strictObject`. zod reads `integer` as `int()`, which admits only safe
integers, `date-time` as `datetime({ offset: true })` beside the prop's pattern, and `uri` as
`url()` (WHATWG).

A default is given as the pack writes it, with the defaults of any record in it filled in, unless
`props` replaces the prop or `types` a type in it: then it is given as written. zod and ajv take a
prop named as something every object inherits, such as `constructor`, to be present when it is
absent; the validator does not.

`zodNative: true` gives zod's own semantics instead, as a consumer that predates this package reads:
patterns without `u` (zod quotes them in its messages), `datetime` in place of a `date-time`
pattern, `z.object` stripping undeclared keys, rules skipped once a prop fails to parse, and
constraints zod has no method for dropped.

| Option     | Means                                                                                                                                                                                            |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `links`    | how refs are written; default the kind's `document.links`, `id` for a record                                                                                                                     |
| `crossProject` | whether a ref may have a project before its id; default the kind's `document.crossProject`, false for a record |
| `capture`  | spell ref patterns with capture groups, `(A\|B)` and `(-slug)?`, for messages that quote them                                                                                                    |
| `types`    | schemas in place of named types, by qualified name                                                                                                                                               |
| `props`    | per prop: a function given the built base schema, whose result still takes the pack's `default`, `optional` and `description`; or `{ schema }`, given the whole built schema, to replace it as is |
| `rules`    | checks in place of the built ones, keyed `<rule>:<prop>`; each must name exactly one rule                                                                                                        |
| `messages` | per rule, a failure in the consumer's words, given the failure, the value and a `pattern(spec)` helper; and `unique(prop)`. A rule's own `message` wins                                          |
| `foreign`  | `ignore` (the default) or `reject` another pack's keys in a strict record                                                                                                                        |
| `zodNative` | zod's own semantics, above                                                                                                                                                                      |

## Reserved pack id

A pack ships as `@osdlc/pack-<id>`. The id `schema` is reserved, because `@osdlc/pack-schema` is this
package. A pack with `pack: schema`, or a `requires` entry named `schema`, is an error.
[decisions/name-and-licence.md](https://github.com/osdlc/osdlc/blob/main/packages/ts/pack-schema/decisions/name-and-licence.md) gives the reason.

## When to use it

| Need                                                     | Use                                                                                                                                            |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| One model, many outputs, in TypeScript                   | This package. No other tool read a pack of kinds and relations into one model and emit types, JSON Schema, zod and a corpus profile from it.    |
| Schemas in YAML, with generators for many languages      | [LinkML](https://linkml.io). Its tooling is Python first.                                                                                      |
| TypeScript types from a JSON Schema you already have     | [json-schema-to-typescript](https://github.com/bcherny/json-schema-to-typescript) or [quicktype](https://quicktype.io), which also reads JSON samples. |
| An API contract with many protocol emitters              | [TypeSpec](https://typespec.io).                                                                                                               |
| Check a folder of notes against schemas and links        | [`@osdlc/corpus-schema`](https://github.com/osdlc/osdlc/tree/main/packages/ts/corpus-schema#readme). This package writes the profile that it reads, and does not check notes.                 |

## API

Every export is listed here. The sections above explain what each does.

Pack format types: `Pack`, `Spec`, `Prop`, `Constraints`, `Scalar`, `Where`, `Rule`, `RecordDecl`,
`KindDecl`, `RelationDecl`, `EnumValue`, `DocumentSpec`, `Section`, `SchemaError`, `Links`.
Constants: `ANY_KIND`, `BUILTIN_TYPES`.

| Entry point | Export                                                                                         | Does                                                      |
| ----------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `.`         | `loadPack(dir, options)`, `LoadOptions`, `LoadResult`                                          | read a pack and the packs it requires                     |
| `.`         | `nodeResolver`, `Resolver`                                                                     | find a required pack by Node resolution                   |
| `.`         | `compile(packs)`, `mustCompile(packs)`, `CompileResult`                                        | resolve packs into one `Ir`; the second throws on error   |
| `.`         | `Ir`, `KindDef`, `RecordDef`, `AliasDef`, `EnumDef`, `RelationDef`                             | the resolved model                                        |
| `.`         | `createValidator(ir, options)`, `ValidatorOptions`, `Validate`, `Result`, `Issue`              | validate a value against a kind                           |
| `.`         | `checkValue(ir, spec, value)`                                                                  | check one value against one spec                          |
| `.`         | `evaluateRule`, `ruleOf`, `ruleMessage`, `describeWhere`, `RuleBody`, `RuleFailure`, `RuleName` | evaluate and word one rule                                |
| `.`         | `refPattern`, `refTarget`, `refValue`, `refId`, `idPattern`, `idInner`, `wikilink`, `parseWikilink`, `PROJECT_SOURCE`, `RefTarget`, `RefPatternOptions` | build and read the stored form of a ref                   |
| `.`         | `emitTypes(ir, pack)`                                                                          | TypeScript source                                         |
| `.`         | `emitJsonSchema(ir, kind, options)`, `JsonSchema`, `JsonSchemaOptions`                         | JSON Schema 2020-12 for one kind                          |
| `.`         | `emitCorpusProfile(ir, pack, options)`, `CorpusProfile`, `CorpusProfileOptions`, `CORPUS_SCHEMA_VERSION`, `folderOf` | the files of a corpus-schema profile            |
| `.`         | `build(dir, options)`, `buildCorpus(dir, out, options)`, `BuildOptions`, `CorpusBuildOptions`, `BuildResult`, `BuildFile` | write or check the generated files        |
| `.`         | `enumValues`, `findKind`, `fits`, `localName`, `refSpec`                                       | look things up in an `Ir`                                 |
| `./ir`      | the same lookups and the model types                                                           | read names and refs with no compiler and no Node code     |
| `./zod`     | `emitZod(ir, name, options)`, `ZodOptions`, `ZodMessages`, `PropOverlay`, `RuleCheck`, `MessageHelpers`, `ZodSpecIssue` | a zod object for a kind                  |

The `./zod` types name zod's own types (`z.RefinementCtx` and `z.core.$ZodIssue`), so a consumer
needs zod 4. The package lists zod as a dependency.

## Stability

The package is 0.x, so a minor release may break the API. Every export is experimental for 0.1:
a release may change or remove it. The CHANGELOG lists each break.

The experimental exports of `@osdlc/pack-schema`:

`ANY_KIND`, `BUILTIN_TYPES`, `Constraints`, `DocumentSpec`, `EnumValue`, `KindDecl`, `Links`,
`Pack`, `Prop`, `RecordDecl`, `RelationDecl`, `Rule`, `Scalar`, `SchemaError`, `Section`, `Spec`,
`Where`, `AliasDef`, `EnumDef`, `Ir`, `KindDef`, `RecordDef`, `RelationDef`, `enumValues`,
`findKind`, `fits`, `localName`, `refSpec`, `idInner`, `idPattern`, `parseWikilink`, `refId`,
`refPattern`, `refTarget`, `refValue`, `PROJECT_SOURCE`, `RefTarget`, `wikilink`, `RefPatternOptions`, `describeWhere`, `evaluateRule`, `ruleMessage`,
`ruleOf`, `RuleBody`, `RuleFailure`, `RuleName`, `loadPack`, `nodeResolver`, `LoadOptions`,
`LoadResult`, `Resolver`, `compile`, `mustCompile`, `CompileResult`, `createValidator`,
`checkValue`, `Issue`, `Result`, `Validate`, `ValidatorOptions`, `emitTypes`, `emitJsonSchema`,
`JsonSchema`, `JsonSchemaOptions`, `CORPUS_SCHEMA_VERSION`, `emitCorpusProfile`, `folderOf`,
`CorpusProfile`, `CorpusProfileOptions`, `build`, `buildCorpus`, `BuildFile`, `BuildOptions`,
`BuildResult`, `CorpusBuildOptions`

The experimental exports of `@osdlc/pack-schema/ir`:

`refSpec`, `findKind`, `Links`, `Ir`, `AliasDef`, `RecordDef`, `KindDef`, `EnumDef`,
`RelationDef`, `fits`, `localName`, `enumValues`

The experimental exports of `@osdlc/pack-schema/zod`:

`emitZod`, `PropOverlay`, `RuleCheck`, `ZodSpecIssue`, `MessageHelpers`, `ZodMessages`,
`ZodOptions`

A test compares these lists with the `@experimental` tags in the source.

## Runtimes and platforms

Node.js 22 or later, ESM only. The `./ir` entry has no Node code. Linux and macOS are tested, and
block a release. Windows is tested too, on Node 22 and 24, in the repository's Windows tier-2
workflow, which reports but does not block.

## Not yet

| Gap                                                                                   | Why it waits                                                  |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `where` rules over defaulted props: the validator sees defaults, JSON Schema does not | a known trap, described above; revisited with model checking  |
| `types.ts` writes required packs' types inline                                        | revisited when values pass across packs                       |

Also not here: pack packages themselves, Markdown body checks, migrations and a query engine.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and
[LICENSE-APACHE](./LICENSE-APACHE).
