# @osdlc/pack-schema

All notable changes to this package are recorded here. The format follows Keep a Changelog.

## [Unreleased]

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
- `corpus --out` removes only a file whose name has the shape of one the build writes
  (`<name>.corpus-schema.md`, `README.md`, `<type>/<type>.schema.json`). It leaves every other file
  in the folder. `build` removes only `generated/schema/*.schema.json` files it no longer emits.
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
