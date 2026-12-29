# @osdlc/pack-schema

All notable changes to this package are recorded here. The format follows Keep a Changelog.

## [Unreleased]

## [0.4.1] - 2026-12-29

### Changed

- Updated dependencies:
  - @osdlc/cli-tool@0.29.0

## [0.4.0] - 2026-12-28

### Added

- 3b4d556: a ref may name a record of another project. A kind that sets `document.crossProject: true` accepts `<project>:` before the id, as in `[[dev:S-0001]]`, and the id is still checked against the ref's kinds. The validator, the JSON Schema and the zod schema read refs the same way; `emitZod` takes `crossProject` for a record, which has no document binding. corpus-schema has no form for a ref into another project, so a corpus that uses the profile of such a pack gets an error for each one; the profile's README says so. A kind that does not set it is as before, and no generated file changes. `refTarget` reads a stored ref as `{ id, project? }`, `refValue` writes one, `refPattern`, `refId` and `checkValue` take the option, and `PROJECT_SOURCE` is the pattern of a project's name. `pack-schema diff` counts setting it as an addition.

### Changed

- 014629d: The emitted JSON Schema and corpus-schema profile read a rule as the validator does when a property it names has a default.

  - A rule's `where` on a property with a default now holds for a value that leaves the property out, when the default is one of the values it asks for. The schema took the property to be absent, so it accepted values the validator rejects, and for `allowedWhen` rejected values it accepts.
  - A `requiredWhen` on a property with a default is not in the schema, since the default fills it. The schema rejected a value that left the property out.
  - `compile` reports a default that fails a `contains` rule on its property, the pack's own or an inherited one. The pack compiled, and the validator then rejected every value that left the property out. Give a default that the rule accepts, or none.

  Run `pack-schema build` again on a pack with such a rule, and `pack-schema corpus` on every pack with a profile, since the profile's README says how a rule reads a default. `check` reports each as out of date until then.
- Updated dependencies:
  - @osdlc/cli-tool@0.28.0

## [0.3.0] - 2026-12-25

### Added

- 7c0e57a: `pack-schema diff <old pack.json> <new pack.json>` lists what changed between two versions of a pack and the smallest version bump the changes need. It exits 1 when the new version is too small, and 2 when it cannot compare the files.

### Changed

- 1e37de9: `emitTypes`, and so `pack-schema build`, tags every type it declares `@experimental` while the pack's version is 0.x. Build each 0.x pack again: `pack-schema check` reports its `types.ts` as out of date until then.
- Updated dependencies:
  - @osdlc/cli-tool@0.27.0

### Fixed

- 3c825a2: `compile` checks an inherited rule against the property that the inheriting record or kind has. A kind could give a default to a property that an inherited `forbiddenWhen`, `allowedWhen` or `matchesWhen` names. The pack compiled, and the validator then rejected valid values that left the property out. This is now the error it already was for a kind's own rule. So is an inherited `matchesWhen` or `contains` on a property declared anew with a shape the rule cannot read. A pack with such a property compiled before and now reports an error at the property, at `extends` when another base gives it, or at `document.type` when that does: remove the default, or declare the rule on the kinds it fits.
- 7c0e57a: `pack-schema --version` prints the version of the package. It printed 0.1.2 in every later release.

## [0.2.0] - 2026-12-23

### Changed

- fd0a269: **Breaking:** `pack-schema corpus`, `buildCorpus` and `emitCorpusProfile` write each type to `_schema/<type>/<type>.schema.json`, not `<type>/<type>.schema.json`, with `x-abstract: true`, as corpus-schema 0.9 reads a profile. corpus-schema 0.9 reported every type of a profile as out of place.

  - Build each profile again with `pack-schema corpus <dir> --out <profile>`. The build writes the types to `_schema/` and removes the old ones it wrote; `--check` reports them as missing and stale until then. A file of your own in an old type folder stays, with a warning, and corpus-schema reports the folder, so move the file out.
  - Validate the profile and the corpora that extend it with corpus-schema 0.9 or later. An earlier release does not find types in `_schema/`.
  - A path that names a schema file in the profile, or a key of what `emitCorpusProfile` returns, needs `_schema/` in front.
  - Two kinds whose folders corpus-schema takes for one type, such as `Notes` and `notes`, are an error. So is a kind whose folder is `_schema`, `_references` or `node_modules`.

## [0.1.3] - 2026-12-23

### Changed

- Updated dependencies:
  - @osdlc/cli-tool@0.26.1

### Fixed

- e547286: bugs in the loader, compiler, readers, emitters and builds, and wrong statements in the README and TSDoc.

  - `corpus` and `buildCorpus` no longer write outside the profile folder when a kind's folder (`document.type`, when it gives no `document.folder`) or, in a `pack.json`, the pack's id is a path. A folder that cannot be a corpus-schema type folder is now an error, as are two kinds that share a folder, which `buildCorpus` threw. So is a `pack.json` whose `pack` is not a pack id.
  - `build`, `check` and `corpus` refuse a symbolic link at any path a build writes, and an output folder that is a link to nothing. They wrote through the first and threw on the second.
  - An error about a declaration of an included file, of a pack read from `pack.json`, or of the default of an augmented prop names the file it is in. It named another file, or none.
  - `compile` returns an error where it threw: a default or a `where` value of a prop whose pattern is not valid, a record default that contains itself without end, and a ref that stores a relation of a pack that was not given.
  - An alias that contains itself, such as `Tree: { map: { type: Tree } }`, no longer overflows the stack in `emitZod` or in the types of another pack, and its own type compiles.
  - `types.ts` compiles when a pack declares a type named `Record` or `Array`, or a value with a line break. `packs.ts` imports packs such as `a-1` and `a1` under names of their own. A pack that requires one with `-` before a digit in its id, such as `iso-27001`, shows drift until it is built again.
  - A rule that two bases inherit from one record is checked once. `contains` accepts a list named by an alias, and the JSON Schema accepts `null` for a nullable list under `contains`, as the validator does. A record's rule may compare a ref in the wikilink form.
  - The validator takes neither a `__proto__` key in a value nor what every object inherits, such as `constructor`, for a prop.
  - `emitZod` fills the defaults of a record inside a default, unless `props` or `types` replaces a schema there, and gives each parse its own copy.
  - A file that two `include` globs match is read once.

## [0.1.2] - 2026-12-22

First public release, as `@osdlc/pack-schema`. The package reads packs. A pack is a versioned
bundle of YAML files that declare kinds, records, enums and relations. The package resolves packs
into one model, validates values against it, and emits TypeScript types, JSON Schema, zod schemas,
the pack as JSON and corpus-schema profiles. It holds no kinds of its own.

### Added

- `loadPack`, `compile` and `mustCompile`: read a pack and the packs it requires, and resolve them
  into one model.
- `createValidator`: validate a value against a kind, with defaults filled in.
- `emitTypes`, `emitJsonSchema`, `emitZod` (the `./zod` entry) and `emitCorpusProfile`.
- The `pack-schema` command, with `build`, `check` and `corpus`.
- Relation ends may be any kind (`'*'`). A reference may store a declared relation. Enum values may
  carry `meta`.
- `fits` and `refSpec`, and the `./ir` entry. It reads a pack's names and references without the
  compiler.
- A pack may not use the id `schema`. The package name `@osdlc/pack-schema` would collide with it.
- Every export is marked `@experimental`.

### Changed

- Renamed from `@osdlc/model-schema`. The command is now `pack-schema`.
- Generated files carry the new package name in their header and imports.
- The package ships a built `dist/` and a Node command shim, in place of TypeScript source and a
  Bun command.
- Every generated schema and profile file carries the marker `Generated by @osdlc/pack-schema; do
  not edit.` (`$comment` in JSON). `corpus --out` removes a file it no longer emits only when its
  name has the shape of one the build writes and it carries the marker. `build` does the same for
  `generated/schema/*.schema.json`. Any other file is left, with a warning. A build refuses a
  symbolic-link output folder and does not follow links.
- Node 22 or later is required.

### Removed

- These helpers are no longer exported: `generate`, `outOfDate`, `REF_FORM`, `CONSTRAINT_BASE`, and
  from `./ir` `packOf`, `foreignKey`, `foreignKeySource`, `pascal` and `isAlias`. `checkValue` and
  `folderOf` stay public.

## History before the first public release

These versions were never published. They are rebuilt from the git history.

### [0.1.1] - 2026-12-12 (unpublished)

#### Added

- Relation ends may be any kind (`'*'`). A reference may store a declared relation. Enum values may
  carry `meta`.
- `fits` and `refSpec`, and the `./ir` entry.

#### Changed

- The `Relation` and `Relations` types of generated files list only the declared relations that no
  reference stores.

### [0.1.0] - 2026-12-12 (unpublished)

#### Added

- The pack format, the loader, the compiler, the validator, and emitters for TypeScript types, JSON
  Schema and zod, with the `build` and `check` commands.
