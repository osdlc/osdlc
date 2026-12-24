# detect-harness

Finding coding-agent harnesses on a machine and in a project, and reading
what each one has configured: the location table, the providers' report, MCP
secret redaction, hook trust, front matter and the plugin model.

| Implementation | Language | Directory |
|---|---|---|
| `@osdlc/detect-harness` (reference) | TypeScript | `packages/ts/detect-harness` |
| `detect-harness` | Rust | `packages/rust/detect-harness` |

`suite.json` holds the cases. Each section's `description` says what a case
gives and takes. Write a new case's `input` by hand, then run

```sh
pnpm --filter '@osdlc/detect-harness...' run build
pnpm --filter @osdlc/detect-harness conformance:write
```

to write its `expect` or `error`. Never write those by hand. The generator
runs the TypeScript sources; build first so its dependencies are built.

| Section | Function (TypeScript / Rust) |
|---|---|
| `detect` | `detect` / `detect` |
| `which` | `which` / `which` |
| `current` | `current` / `current` |
| `harness_id` | `harnessId` / `harness_id` |
| `select_providers` | `selectProviders` / `select_providers` |
| `parse_version` | `parseVersion` / `parse_version` |
| `locations` | `LOCATIONS[h]` / `locations(h)` |
| `default_system_root` | `defaultSystemRoot` / `default_system_root` |
| `resolve_bases`, `resolve_locations`, `resolve_config_dir`, `resolve_base`, `resolve_template` | `resolveBases` … / `resolve_bases` … |
| `harness_of_command` | `harnessOfCommand` / `harness_of_command` |
| `process_record_path` | `processRecordPath` / `process_record_path` |
| `redact_args`, `redact_url`, `string_record` | internal / `read::redact` |
| `parse_json_mcp`, `parse_codex_mcp`, `mark_active` | internal / `read::mcp` |
| `parse_nested_hooks`, `parse_flat_hooks`, `codex_trust` | internal / `read::hooks` |
| `snake_event`, `codex_hook_hash` | `snakeEvent`, `codexHookHash` / `snake_event`, `codex_hook_hash` |
| `parse_frontmatter`, `split_frontmatter`, `argument_hint_of`, `frontmatter_string` | internal / `frontmatter` |
| `read_plugin` | `readPlugin` / `model::read_plugin` |
| `control_plane` | `readClaudeControlPlane`, `readPluginControlPlane` / `model::read_claude_control_plane`, `model::read_plugin_control_plane` |
| `model_parse` | `HarnessModelSchema.parse` / serde `Deserialize` plus `HarnessModel::validate` |

## Virtual trees

`detect`, `which`, `read_plugin` and `control_plane` cases carry a tree
instead of reading the machine. A runner writes `files` (path to content),
`dirs`, `links` (link path to target) and `executables` under a fresh
temporary root, resolved to its real path. `<root>` in a path, a file's
content or an option stands for that root, and every string and key of the
result has the root written back as `<root>`. An executable that `files` does
not write is a stub printing `tool 1.2.3`. `detect` cases name the home,
project and system folders `<root>/home`, `<root>/project` and
`<root>/system`, and `<root>/bin` is there for executables; `read_plugin` and `control_plane` read `<root>/plugin`.

`detect` runs no program: `allowExec` cases give a scripted runner whose
answer is in the case, and the result records the binary, arguments and
folder it was asked to run. `providers` in a case replaces the built-ins
(or joins them, with `builtins: true`) with providers that return the data in
the case, or fail with its message; `whichError` makes the `PATH` lookup
fail. `generatedAt` is dropped.

These cases carry `"platforms": ["unix"]`: they need symlinks and an
executable bit, and their paths are POSIX.

## Normalized text

`not valid JSON (…)` and `not valid TOML (…)` are written `not valid …`: the
parser's own words differ between the languages.

## Cases an implementation skips

A case may set `"skip": { "rust": "<reason>" }`: the Rust runner does not run
it, and the generator keeps the field. The skipped cases are the known
differences the crate README lists:

- `read_plugin`, `resource files: Han ideographs …`, `… Latin letters with no
  decomposition` and `… Georgian and Armenian`: orders that ICU's collation
  gives and the crate's ICU-free one does not.
- `parse_frontmatter`, `integers that do not fit in 64 bits`, `leading zeros,
  binary and signed octal and hex`, `a float too large for a double`,
  `collection keys` and the cases for the tags `!!null ""`, `!!float 1`,
  `!!binary`, `!!set`/`!!omap` and `!!timestamp`: YAML that `serde_yaml` reads otherwise than the `yaml` package.

## Error kinds

- `needs_harness`: a template names a base with no harness given. The
  TypeScript runner maps a message ending `needs a built-in harness`.
- `unknown_base`: a base the table does not have (`unknown location base: `).
- `base_cycle`: bases that refer to each other (`location base cycle at `).
  The built-in table has none, so no case reaches it.
- `invalid_model`: a model that fails the schema (a `ZodError`;
  `ReadPluginError::Invalid` and `ModelError` in Rust).

Only the kind is compared.

## Not in the suite

- Windows `PATHEXT` lookup and Windows paths: the suite runs on unix.
- Running a real `--version` and stopping it (`signal`, `ProcessGroups`):
  each package tests that on its own runner.
- The location table against `@osdlc/harness-knowledge`'s facts: the
  TypeScript package's knowledge test, and for the process signs and record
  the Rust crate's own test too. The `locations` section holds the two
  tables equal.
- `HarnessCatalogSchema` and the JSON shape of a whole catalog: `detect`
  cases compare the report as JSON, and the Rust crate's `tests/detect.rs`
  round-trips one.
