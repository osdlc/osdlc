# @osdlc/config-layers

## [Unreleased]

## [0.13.3] - 2026-12-25

### Changed

- Updated dependencies:
  - @osdlc/gfm-table@0.5.3
  - @osdlc/yaml-splice@0.5.2

### Fixed

- 45d97c2: the unmet-need message says "a new app.yaml at the project root (none above …)". It said "an" before any file name, such as "an mytool.yaml".

## [0.13.2] - 2026-12-23

### Changed

- e4c1c78: Fixed:

  - `setPath`, `unsetPath` and `reconcileYaml` keep a line of spaces inside the edited section as it was. In a block scalar, losing its indent changed the value.
  - A nested `setPath` or `unsetPath` that would change another value now throws, as a top-level one does. One that removed an anchor (`&a`) an alias elsewhere uses returned a document that does not parse or pointed the alias at another anchor of that name, and a line of spaces after a removed key could join the block scalar above it.
  - `migrate` renders the document again, as documented, when a section uses an anchor name both before and after defining it again. It threw a `ReferenceError`.
  - `setPath` with `__proto__` as a key under a scalar or a flow mapping sets that key. It could remove the section.
  - The machine file's `write` follows a relative symlink that sits in a symlinked directory to the right file. It wrote a new file elsewhere, or threw `WriteConflictError` when given an etag.
  - `ConfigHandle.migrate` rewrites the file a symlinked project file or overlay points to. It replaced the link with a regular file.
  - The machine file's loader reports a file it cannot reach, such as one in a directory without search permission, as `unreadable`. It read as missing, with no issue. A migration step that throws gives the defaults and one `invalid` issue; `load()` used to throw, and `write()` could not replace the file.
  - `keyExists`, `leafSchema` and `resolveKeyPath` no longer take an inherited name such as `constructor` for a key.
  - `jsonSchemaOf` also strips `title`, `examples`, `deprecated`, `enforcement`, `label`, `help`, `control`, `hidden`, `secret`, `stability` and `deprecation`, and keeps a definition (`$defs`) that has the name of a meta key.
  - The scaffold and starter files quote a string that holds a line break or starts with `?`, and a key that is not a plain word or that YAML reads as `null`, `true` or `false`. They write a transformed field under a `.prefault()` object as the file would hold it, and keep the notes and detected entries of a record that has no default.
  - `omitPath` returns the same object when a nested path does not resolve, as its documentation says.
- Updated dependencies:
  - @osdlc/etag-write@0.3.2
  - @osdlc/gfm-table@0.5.2
  - @osdlc/tiered-dirs@0.5.1
  - @osdlc/yaml-splice@0.5.1

## 0.13.1

### Patch Changes

- Updated dependencies [b5bc2cd]
  - @osdlc/yaml-splice@0.5.0

## 0.13.0

### Minor Changes

- 34cba08: `machineConfigFile` takes an optional `app`. With it, the machine file lives in
  an app's directory under the tool's: `tool: 'osdlc', app: 'pr-update'` gives
  `<config>/osdlc/pr-update/config.yaml`. `app` must be a single path segment,
  and `path()` throws `TieredDirsError` (`INVALID_KEY`) when it is not, as it does
  for a bad `tool`. `app` changes only the directory: the default relocation
  variable is still built from `tool`, so a tool under a family root should pass
  its own `env`, such as `PR_UPDATE_MACHINE_CONFIG`. Without `app`, nothing
  changes.

### Patch Changes

- 7c6766a: `resolveConfigPath` joins `~/x` onto the home by the platform's path rules.
  On Windows it gave `C:\Users\me/x` before; it now gives `C:\Users\me\x`. On
  macOS and Linux the joined path is now folded as `path.join` folds it. With a
  home of `/home/me`, `~/./x` and `~//x` give `/home/me/x` and `~/../x` gives
  `/home/x`; with a home of `/home/me/`, `~/x` gives `/home/me/x`. Before, the
  parts were kept as written.

## 0.12.0

### Minor Changes

- 0b3fbfa: Re-export `TieredDirsError` and `homeDir` from `@osdlc/tiered-dirs` on the package root and the `@osdlc/config-layers/dirs` subpath, so a caller of `systemDirs` can match its errors with `instanceof` and expand `~` against the home its directories are built on.

## 0.11.1

### Patch Changes

- Updated dependencies [0e47e68]
  - @osdlc/yaml-splice@0.4.0

## 0.11.0

### Minor Changes

- 0297b95: Per-leaf field metadata and a field walker. `configFields(shape)` lists every leaf of a config schema as a `ConfigField` (path, label, description, help, control, hidden, secret, optional, default, choices), so a tool can render its example file, `config list` or a settings screen from one schema. Any field, nested ones included, may now carry `label`, `help`, `control` and `hidden` in `.meta()` (`FieldMeta`); a top-level key's meta accepts them too. New exports: `configFields`, `defaultControl`, `ConfigField`, `FieldMeta`.
- 2ee6d62: The machine file reads through any Standard Schema validator (zod 4, valibot, arktype or a hand-written one), not only zod. `machineConfigFile`'s `schema` is now a `StandardSchemaV1`, and its issues come out as `path: message`. New exports: `validateStandard`, `StandardSchemaV1`, `StandardIssue`, `StandardValidation`. With a non-zod schema an unknown key is reported as `invalid` rather than `unknown_key`. Everything that reads a schema's shape (sections, the project loader, `configNeeds`, scaffold, reference) stays zod-only.

### Patch Changes

- Updated dependencies [03e5690]
  - @osdlc/gfm-table@0.5.1

## 0.10.0

### Minor Changes

- 65605cb: Fixed: `machineConfigFile(...).write` writes through a symlinked config file. The link stays, and the new text and the `.bak` go to the file it points to (through a chain of links; a link to a missing file creates it). Before, the write replaced the link with a regular file and left the target as it was.
  
  Fixed: `unsetPath` on a key that was never set returns the text unchanged when its parent is a flow mapping. Before, `unsetPath('hosts: {}\n', ['hosts', 'wezterm'])` removed `hosts`.
  
  New: a `defineMigrations` step takes `before(raw, warn)`, which runs ahead of its `moves`, so a clean-up the moves depend on no longer forces a hand-written step.

## 0.9.0

### Minor Changes

- a148598: Fixed: `machineConfigFile(...).migrate()` no longer drops the file's comments. It edits only the values the migration changed, through the new `reconcileYaml(text, target)`, and says how it wrote in `rewrite` (`'edited'`, or `'reserialized'` when the change cannot be made as edits, as under a `<<: *anchor` defined elsewhere; the `.bak` then keeps the comments). Fixed: `migrate()` writes with a compare-and-swap against the text it read, so an edit saved while it ran is not overwritten (`WriteConflictError` from `@osdlc/etag-write`). New: `read()` gives `{ text, etag }`, and `write(text, { etag })` is a compare-and-swap that leaves the file and its `.bak` alone on a conflict; `write` returns the new etag. New: `defineMigrations([{ to, moves, pruneEmpty?, run? }])` builds migration steps from declarative moves: a value already at the destination wins, a destination under a scalar leaves the source in place, and the mappings a move empties are pruned. A step's `run(raw, warn)` can report what it changed. New: the project file is versioned when `assembleConfig` gets `migrations`. The file and its overlay each carry their own integer `version`, migrate in memory on load (`loadLayers(root).migrated` lists them), a newer file is read as-is with one stderr line, and `handle.migrate(root, { dryRun })` rewrites them, keeping comments, with a compare-and-swap. New: `migrateConfigRaw`, `currentConfigVersion`, `BASE_CONFIG_VERSION`, and the types `ConfigMigration`, `MigrationStep`, `MigrationPath`, `MigrationWarning`, `MigratedRaw`, `LayerMigration`, `ConfigFileMigrateResult` and `MachineWriteOptions`. `MachineMigration`, `migrateMachineRaw` and `currentMachineVersion` are now deprecated names for `ConfigMigration`, `migrateConfigRaw` and `currentConfigVersion`. Changed shapes: `migrateMachineRaw` also returns `warnings`; `MachineMigrateResult` gains `warnings`, `rewrite` and `text`; `ConfigLayers` gains `migrated` and `ConfigHandle` gains `migrate` and `currentVersion` (the last step's `to`, or `null` without `migrations`), so code that builds either object itself must add them. New: `scaffoldYaml`, `scaffoldLocalYaml` and `starterYaml` take `version` and write a live `version: <n>` line under the header, so a new file is created at the current version; a file without `version` reads as version 1 and would go through every step.

## 0.8.1

### Patch Changes

- Updated dependencies [f3a4945]
  - @osdlc/gfm-table@0.5.0

## 0.8.0

### Minor Changes

- b835ae4: Behaviour change: a secret key set to a scalar in the project file is now refused, as an object value already was; before, only an object value was checked. Behaviour change: scaffold output changed. Array defaults render each element as its own value (a number or boolean is no longer quoted), a string starting with `+` or `.` is quoted, and a nested object under a `.default({...})` renders the values in that default, with keys it lacks commented out, instead of the children's own schema defaults.
  A load that salvages a partly invalid machine config file no longer deletes keys from the caller's object. `substitutePathNames` resolves only own names, so `{constructor}` no longer picks up `Object.prototype`'s. `consumerProblems` finds a symbol whose name holds a `$`.
  Behaviour change: the machine file is parsed by the same YAML rules as the project file (as the Rust crate does), not plain `yaml.parse`: `.inf`, `.nan` and `1e999` read as their text, and a null or collection key is a `yaml` issue. Behaviour change: `valueAt` and `getIn` share one walk over own keys of plain mappings: `valueAt` no longer finds a list index (`list.0`), matching the crate's `value_at`, and neither finds an inherited name such as `constructor`; `omitPath` likewise ignores inherited names. Behaviour change: the schema walk (`leafSchema`, `keyExists`, `keyDescription`, `configNeeds` key scopes, `resolveKeyPath`, `explain`, `scaffold`) peels the same wrappers the secret walk does (`catch`, `readonly`, `nonoptional`, `promise`, `success`, and a pipe or `.transform()` down to its input side), so a key behind one resolves. `leafSchema` and `resolveKeyPath` share one walker: a key past a record's value type (`paths.dev.deeper` on a record of strings) no longer resolves to the record. The scaffold's `fieldInfo` treats a field under an outer `.nonoptional()` as required.
  Behaviour change: `resolveConfigPath`'s default home is now `@osdlc/tiered-dirs`'s `homeDir`, so on Windows `~` expands to `%USERPROFILE%` rather than `$HOME`. Elsewhere the home is unchanged.
  `envStem` is also exported from the light `@osdlc/config-layers/dirs` subpath (it moved there from the machine-file module; the root export is unchanged).

### Patch Changes

- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
  - @osdlc/etag-write@0.3.0
  - @osdlc/gfm-table@0.4.0
  - @osdlc/tiered-dirs@0.5.0
  - @osdlc/yaml-splice@0.3.0

## 0.7.3

### Patch Changes

- Updated dependencies [9616994]
  - @osdlc/tiered-dirs@0.4.0

## 0.7.2

### Patch Changes

- 3ac5757: The README's differences table with the Rust crate drops the rows for `~user/x` and an empty home. The crate `config-layers` 0.7.0 now matches this package on both. The shared parity fixture covers them, and a relative `home`. No runtime change.

## 0.7.1

### Patch Changes

- 910deca: `resolveConfigPath` no longer expands `~` from a relative `HOME`. A value such as `HOME=.` used to resolve `~/x` against the working directory, which can be the repository being read. A relative `HOME` now counts as unset, and the OS account's home is used. An explicit `home` option is used as given.
- Updated dependencies [910deca]
  - @osdlc/tiered-dirs@0.3.2

## 0.7.0

### Minor Changes

- 007d8ee: Importing `@osdlc/cli-tool` no longer loads yaml and zod. The root now takes its directory helpers from a new `@osdlc/config-layers/dirs` subpath, and `closestMatches` and `didYouMean` from a new `@osdlc/config-layers/did-you-mean` subpath. The root's exports are unchanged.
  
  `@osdlc/cli-tool` also adds the subpaths `./define-cli`, `./io`, `./prompt` and `./exit`, so a tool can import only the parts it uses.

## 0.6.1

### Patch Changes

- fb712e0: Make every package follow the same conventions. The published manifests and READMEs change; the runtime code and the `dist/` files do not.
  
  - `author` is `sksizer` in every manifest (`@osdlc/typed-gh` had none).
  - `engines.node` is no wider than any dependency's. `@osdlc/typed-gh` and `@osdlc/code-host` now declare `^22.22.2 || ^24.15.0 || >=26.0.0`, the range of `@osdlc/typed-git` and its dependency `hosted-git-info`. `@osdlc/cli-tool` and `@osdlc/trust-repo` declare `>=22`, not `>=22.18`: a `dist/` install needs no TypeScript stripping.
  - `@osdlc/tsconfig` and `@osdlc/prettier-config` are ESM with `sideEffects: false`, and ship SECURITY.md and CONTRIBUTING.md. `@osdlc/prettier-config` has an `exports` map (`.` is `index.json`) in place of `main`.
  - Every README has `## Install` and `## Licence` sections, and every CHANGELOG starts `# @osdlc/<name>`.
  - `@osdlc/color` and `@osdlc/markdown-contract` no longer set a coverage threshold.
  - `@osdlc/yaml-splice` reaches its WebAssembly glue through a `#wasm` entry in `imports`. The shipped `dist/` files are the same.
- Updated dependencies [fb712e0]
- Updated dependencies [fb712e0]
  - @osdlc/etag-write@0.2.1
  - @osdlc/gfm-table@0.3.1
  - @osdlc/tiered-dirs@0.3.1
  - @osdlc/yaml-splice@0.2.1

## 0.6.0

### Minor Changes

- 857dc1d: The first release of `@osdlc/config-layers` on npm. A CLI tool's project and machine config files, and the check a command runs before it starts. It is the TypeScript twin of the Rust crate `config-layers`.
  
  - The package depends on `@osdlc/etag-write`, `@osdlc/gfm-table`, `@osdlc/tiered-dirs` and `@osdlc/yaml-splice`. `zod` `^4` is a peer dependency. ESM only, compiled JavaScript with `.d.ts`, Node 22 or newer. Licence `MIT OR Apache-2.0`.
  - Read like the Rust twin: YAML files read with only `true` and `false` as booleans, `.inf`, `-.inf` and `.nan` as strings, and a collection or null key as an error. `substitutePathNames` gives the same error text. The unmet-need message says "this command" when no command is named. `resolveConfigPath` and `pathNames` take an optional `home`; without it, `~` follows `$HOME`, else `os.homedir()`; an empty home leaves `~` unexpanded.
  - **Project config built from sections.** `defineConfigSection` (with `fileSchema` and `layerCheck`
    hooks) and `assembleConfig`, which turns a section list into a memoized loader. The overlay file
    is deep-merged over the committed file before validation (`deepMergeConfig`).
    `unknownTopLevel: 'reject' | 'ignore' | 'warn'` says what an unowned top-level key means. A bad
    file is a `ConfigInvalidError` with exit code 14 (`CONFIG_INVALID_EXIT`). `readParsedFile` and
    `readMappingFile` read a file's bytes.
  - **Where the file is.** `resolveConfigFile`: the tool names its file and the variable that
    relocates it; the overlay is `<stem>.local.<ext>`.
  - **Per-key metadata.** `meta.ts`, `defineConfigVocabulary` (the tool's own categories,
    appliers, layers, run contexts and enforcement levels) and a completeness kit
    (`consumerProblems`, `enforcementProblems`, `machineLayerKeys`, `applierAndReservedProblems`)
    for a tool's own tests. Secrets and deprecations are declared in the meta.
  - **Layered resolution.** `resolveLayeredSteps` and `resolveLayeredValue`: the env, local,
    project, default cascade, with the layer and mode each result came from.
  - **Tooling for a `config` command**, all derived from the schema: `resolveKeyPath`,
    `describeShape`, `defaultOf`, `jsonSchemaOf` and the other explain helpers; `setPath` and
    `unsetPath`, which edit a dotted key and keep comments; `scaffoldYaml`, `scaffoldLocalYaml`
    and `starterYaml`; `renderReference`, a markdown reference page.
  - **The machine file.** `machineConfigFile({ tool, schema, vendorDirs })` reads
    `<config>/<tool>/config.yaml` through the tool's schema. A missing, unreadable or invalid file
    degrades to the defaults, keeping valid sections and reporting every drop as a
    `MachineConfigIssue`. Migrations upgrade an older file in memory, `migrate()` writes the
    upgrade, and writes are atomic, checked against the schema and keep a `.bak`.
  - **Needs.** `configNeeds` answers whether a setting a command depends on is set in the project
    file, the machine file or a stand-in input, and renders one message saying where to set it.
  - **Named directories.** `pathsSchema`, `pathNames`, `substitutePathNames` (`{name}`),
    `PathNameError` and `resolveConfigPath`.
  - **Directory helpers and close matches.** `systemDirs`, `VendorDirs`, `TieredDirs`, `envVars`,
    and `closestMatches` and `didYouMean`.
  - TSDoc on every export, `@experimental` on every export this package defines, an `examples/`
    suite that uses every export through the package name, and tests that every export has an
    example and the README's experimental list matches the tags.
  - The README says what the package is for, when not to use it, how it compares, which exports
    are experimental, and which platforms it supports.
  - Aligned with the Rust crate `config-layers` 0.6.0. `tests/parity.test.ts` and the crate's `tests/parity.rs` read one shared fixture.

## History before the first public release

These versions were never published. They are rebuilt from the git history.

### [0.2.2] - 2026-10-17 (unpublished)

#### Added

- The package is published under its own name. It was the `config` entry of a larger CLI
  package. `systemDirs`, `VendorDirs`, `TieredDirs`, `envVars`, `closestMatches` and `didYouMean`
  are exported from it.

### [0.2.1] - 2026-10-16 (unpublished)

#### Added

- Project config built from sections, `assembleConfig`, `resolveConfigFile`, `ConfigInvalidError`,
  `readParsedFile` and `readMappingFile`.
- `deepMergeConfig`, per-key metadata and its completeness kit, layered resolution with
  provenance, the explain helpers, `setPath` and `unsetPath`, the scaffold and reference renderers,
  and key deprecations.

### [0.2.0] - 2026-10-06 (unpublished)

#### Changed

- Breaking: `machineConfigFile` requires `vendorDirs`, the vendor and the override variables of
  the tool's config home. The option that resolved a shared config home is removed; pass `dirs`
  to inject the directories in tests.

### [0.1.2] - 2026-10-06 (unpublished)

#### Added

- Machine file writes and migrations: `write`, `check`, `migrate`, `loadWithIssues`,
  `currentVersion`, the `migrations` option, `MachineConfigIssue`, `MACHINE_CONFIG_ISSUE_CODES`,
  `migrateMachineRaw` and `currentMachineVersion`. Writes are atomic, checked against the schema,
  and keep a `.bak`.

#### Changed

- An invalid machine file keeps its valid sections and reports what it dropped, instead of
  falling back to the defaults whole. An unreadable file is reported apart from a YAML error.

### [0.1.1] - 2026-09-12 (unpublished)

#### Added

- Named directories: `pathsSchema`, `pathTokens`, `expandTokens`, `TokenError` and
  `resolveConfigPath`.

### [0.1.0] - 2026-09-12 (unpublished)

#### Added

- `machineConfigFile`, the machine file read through a schema, where a missing or invalid file
  gives the defaults and `<STEM>_MACHINE_CONFIG` moves it.
- `configNeeds`, the check a command runs before it starts.
- `valueAt`, `valueIsSet`, `leafSchema`, `keyExists`, `keyDescription`, `shapeOf`,
  `unwrapSchema` and `envStem`.
