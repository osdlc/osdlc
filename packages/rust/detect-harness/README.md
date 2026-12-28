# detect-harness

Find the coding-agent harnesses on a machine and in a project, and read what
each one has configured, from Rust. It knows seven harnesses: Claude Code,
Codex, Cursor, opencode, pi, Antigravity and Grok Build.

It is the Rust twin of
[`@osdlc/detect-harness`](https://www.npmjs.com/package/@osdlc/detect-harness):
the same location table, the same readers and the same report, which
serializes to the same JSON. A shared conformance suite holds the two to it.

The crate only reads. It never writes a harness's files, and it runs a
program only with `allow_exec: true`. Secret values in MCP settings are
redacted by default; see [Secrets](#secrets) for the exact rule.

## Install

```sh
cargo add detect-harness
```

The crate is not on crates.io yet; depend on it by path or git until it is.

## Use

```rust,no_run
use detect_harness::{DetectOptions, detect};

let catalog = detect(&DetectOptions {
    project_root: Some("/path/to/project".into()),
    ..DetectOptions::default()
});
for report in &catalog.reports {
    // harness: "claude", "codex", ...; status: Ok when anything was found,
    // else Absent (or Error); install: found, path, how, version.
    println!("{} {:?} {:?}", report.harness, report.status, report.install);
    for server in &report.mcp_servers {
        println!("  {} {:?}", server.name, server.env); // values read "<redacted>"
    }
}
println!("{}", serde_json::to_string(&catalog)?); // the TypeScript package's JSON
# Ok::<(), serde_json::Error>(())
```

`detect(&options)` returns a `HarnessCatalog` with one `HarnessReport` per
harness, in a fixed order. `DetectOptions` implements `Default`; set the
fields you need with struct update:

| Field            | Default              | Meaning                                                                   |
| ---------------- | -------------------- | ------------------------------------------------------------------------- |
| `project_root`   | the current folder   | The project to read.                                                      |
| `home`           | the host's home      | The home folder to read (`tiered_dirs::home_dir`).                        |
| `env`            | the process's        | The environment: overrides such as `CLAUDE_CONFIG_DIR`, `PATH`, API keys. |
| `mode`           | `Full`               | `Project` reads project files only; see below.                            |
| `allow_exec`     | `false`              | Run `<binary> --version` to fill `install.version`.                       |
| `include_values` | `false`              | Keep MCP `env` and header values, URL credentials and secret-looking args. |
| `read_contents`  | `false`              | Return the markdown body of each skill, command and agent.                |
| `only`           | all                  | Harness ids to read.                                                      |
| `exclude`        | none                 | Harness ids to skip.                                                      |
| `providers`      | `builtin_providers()`| Replace or add providers.                                                 |
| `binaries`       | the table's          | Binary name per harness id, for a setup that renames one.                 |
| `which`          | walks `env`'s `PATH` | `PATH` lookup, absolute entries only. Tests inject this.                  |
| `make_runner`    | `SpawnRunner`        | Builds the `command-seam` runner for `--version`. Tests inject this.      |
| `platform`       | `Platform::current()`| Chooses the managed-settings folder.                                      |
| `process_groups` | never stopped        | `ProcessGroups::stop_all` stops the `--version` run.                      |
| `system_root`    | `/` (win32: drive)   | Root for system paths (`/etc/claude-code`, `/Applications`).              |

`DetectMode::Project` is for project introspection. It reads files inside
the project root only: no home folder, no system folder, no install probe and
no sign-in evidence. Inside is judged by real path (through `path-guard`): a
read whose real path is outside the root answers "absent" without reading it.

`examples/detect.rs` prints the catalog for the current folder:
`cargo run -p detect-harness --example detect [-- --project]`.

## The report

Every field is always present. A harness that has no such thing, or one this
release does not read yet, reports it empty. The field names and values are
the TypeScript package's: `HarnessCatalog`, `HarnessReport`, `Install`,
`ConfigDir`, `Source`, `Plugin`, `Marketplace`, `Artifact`, `Hook`,
`McpServer`, `Permissions`, `Instruction`, `Auth` and `Diagnostic` derive
`Serialize` and `Deserialize` with camelCase names, so a catalog round-trips
between the languages. `Auth::signed_in` is `true`, `false` or `"unknown"` on
the wire. MCP `env` and `headers` are `IndexMap`s that keep the file's order.

## Secrets

The rule is the TypeScript package's, and the suite checks it case by case:

- MCP `env` and header values, and the user part and query values of a URL,
  read `"<redacted>"` (`REDACTED`). Marketplace URLs are redacted the same way.
- MCP args are redacted when they look like secrets: the value of a `--flag`
  whose name contains `token`, `secret`, `key`, `password` or `auth` (any
  case), as the next arg or in `--flag=value` form, unless the next arg starts
  with `--`; a `KEY=value` arg whose `KEY` (all the text before the first `=`,
  with no space or `://` in it) contains `token`, `secret`, `key` or
  `password`; the value of an `Authorization:` header arg and the token of a
  `Bearer <token>` arg; the user part and query values of every URL in an arg
  with `://`. A user part ends at the last `@` before the first `/`, `?`, `#`
  or space.
- `include_values: true` keeps every value above as written.
- Credential files are tested for existence, never read for values. From
  `~/.claude.json`, only the `mcpServers` maps, this project's approval lists
  and whether an `oauthAccount` key exists are read. pi's auth file is read
  for its top-level key names.
- Hook commands, and MCP args that match none of the rules, are returned as
  written.

`read::redact` exposes `redact_args`, `redact_url` and `string_record`.

## Which harness am I in?

```rust
use detect_harness::{current, process_env};

if let Some(inside) = current(&process_env()) {
    // harness: BuiltinHarness::Claude, ...; evidence: "CLAUDECODE"
    println!("{:?} ({})", inside.harness, inside.evidence);
}
```

## Which harness is that process? (experimental)

`harness_of_command(argv)` says which harness a running process is, from its
command line, by the location table's `process` signs: the names it runs
under, a marker a common name also needs (Cursor's `agent` needs an argument
under `/cursor-agent/versions/`), and the first arguments of helper processes
that run no session (`codex app-server`, `claude mcp`, `opencode serve`).
`process_record_path(harness, pid, ctx)` is the JSON file a harness keeps per
running process (Claude Code's `{config}/sessions/{pid}.json`); the table's
`process_record` names its keys. Neither reads a file.

```rust
use detect_harness::{BuiltinHarness, LocationContext, harness_of_command, process_record_path};

assert_eq!(harness_of_command(&["codex", "exec", "fix the build"]), Some(BuiltinHarness::Codex));
assert_eq!(harness_of_command(&["codex", "app-server"]), None);

let ctx = LocationContext { home: Some("/home/me".into()), ..Default::default() };
assert_eq!(
    process_record_path(BuiltinHarness::Claude, 501, &ctx).as_deref(),
    Some("/home/me/.claude/sessions/501.json"),
);
```

The signs and the file were seen on macOS only.

## Adding a harness

A provider implements `HarnessProvider`: `id`, `label`, and `collect(ctx)`,
with optional `kind`, `binary` and `app_bundles`. `detect` probes the binary
itself, so a provider never reports its own install. Every read goes through
the `ProviderContext` (`read_text`, `read_json`, `list_dir`, `realpath`,
`exists`, `is_directory`, `which`, `runner`), which enforces project mode and
memoizes reads for one call. The readers the built-ins use are public in
`read` (`artifacts`, `auth`, `hooks`, `manifest`, `mcp`, `redact`, `sources`).

```rust
use std::sync::Arc;
use detect_harness::{DetectOptions, HarnessProvider, ProviderContext, ProviderError,
    ProviderResult, builtin_providers, detect};

struct Mine;
impl HarnessProvider for Mine {
    fn id(&self) -> &str { "mytool" }
    fn label(&self) -> &str { "My Tool" }
    fn binary(&self) -> Option<&str> { Some("mytool") }
    fn collect(&self, _ctx: &ProviderContext) -> Result<ProviderResult, ProviderError> {
        Ok(ProviderResult { instructions: Some(Vec::new()), ..ProviderResult::default() })
    }
}

let mut providers = builtin_providers();
providers.push(Arc::new(Mine));
let _catalog = detect(&DetectOptions { providers: Some(providers), ..DetectOptions::default() });
```

A provider of `ProviderKind::Exec` is skipped unless `allow_exec` is set. A
provider that returns `Err` becomes an `error` report; the others are kept.

## Reading one plugin folder (experimental)

`model::read_plugin(root, &ReadPluginOptions)` reads one Claude Code plugin
folder into a `HarnessModel`: metadata, skills and commands with their files,
hooks, MCP servers, permissions and shared documents. It returns
`ReadPluginError::Io` for a file that exists but cannot be read and
`ReadPluginError::Invalid` when the model fails `HarnessModel::validate`.
`read_claude_control_plane` and `read_plugin_control_plane` read the settings
and plugin sources alone.

## Modules

| Item | What it is |
| --- | --- |
| `detect`, `select_providers`, `parse_version` | The entry point. |
| `report` (re-exported) | The catalog's types. |
| `contract` | `HarnessProvider`, `ProviderContext`, `ProviderResult`, `DetectOptions`, `TextRead`, `JsonRead`, `DirEntry`. |
| `locations` (re-exported) | The location table (`locations(harness)`, with `ProcessSigns` and `ProcessRecord`), `Scope`, `LocationRole`, and the resolvers `resolve_base`, `resolve_bases`, `resolve_config_dir`, `resolve_template`, `resolve_locations`, `default_system_root`. |
| `current`, `process_env` | Which harness this process runs inside. |
| `harness_of_command`, `process_record_path` | Which harness a running process is, and the file a harness keeps about one (experimental). |
| `which` | `PATH` lookup over the environment passed in, absolute entries only. |
| `BuiltinHarness`, `BUILTIN_HARNESSES`, `HARNESS_ALIASES`, `harness_id` | The ids. |
| `read` | The readers the providers share, `redact` included. |
| `frontmatter` | `parse_frontmatter`, `split_frontmatter`, `argument_hint_of`, `frontmatter_string`. |
| `model` | The plugin model and its reader (experimental). |
| `Platform` | Node's platform names: `darwin`, `linux`, `win32`, or another. |

## Feature parity

Every export of `@osdlc/detect-harness`, `./locations` and `./model` has a
counterpart. The differences:

- `harnessOfProgram`, `harnessOfProgramAsync` and `isSharedCommand`, which
  tell Cursor's CLI from Grok Build when both are installed as `agent`, are
  not here yet.
- `detect` is synchronous: providers run one after the other, and the
  `--version` probe blocks for at most 3 seconds per harness. The
  TypeScript `AbortSignal` is `command_seam::ProcessGroups` here.
- The Zod schemas are serde types. `HarnessCatalogSchema.parse` is
  `serde_json::from_*`; `HarnessModelSchema.parse` is the same plus
  `HarnessModel::validate` for the non-empty strings. There are no JSON
  Schemas: the TypeScript package publishes Zod schemas, not JSON Schemas,
  so `schemars` would describe a contract neither side states.
- `collect`, `readPlugin` and the location resolvers throw in TypeScript;
  here they return `Result`. `LocationError::kind()` and
  `ReadPluginError::kind()` give the suite's spellings.
- The provider's `which` returns `Result<Option<String>, String>`: an `Err`
  is the TypeScript `which` that throws, reported as `install probe failed`.
- One-sided: `read` and `frontmatter` are public modules here (internal in
  TypeScript), as are `ProviderContext::new`, `process_env` and `Platform`.
- Report text that comes from a parser differs: `not valid JSON (...)` and
  `not valid TOML (...)` carry `serde_json`'s and `toml`'s words, not
  JavaScript's. Reading a folder as a file gives Node's words
  (`EISDIR: illegal operation on a directory, read`), as does a denied read
  (`EACCES: permission denied, open '<path>'`); rarer I/O errors use the
  OS's words.
- Folder listings, capabilities and hooks sort as JavaScript's
  `localeCompare` does under ICU's root collation, without ICU: accents,
  case, `ß`/`æ`/`œ`, kana, other scripts, emoji, punctuation and currency
  signs order as in Node. Three differences remain, each a suite case the
  crate skips (`read_plugin`, `resource files: …`): Han ideographs that ICU
  orders by radical and stroke go by code point here; Latin letters with no
  decomposition (most of Latin Extended-B: `ƀ`, `ɨ`, `ƶ`, `ǥ`, `ə`) sort
  after `z` here, next to their base letter in ICU; and scripts ICU orders
  against code point order (Georgian before Armenian) follow code point.
- A `config.toml` with an integer that does not fit in 64 bits is an error
  here, as TOML asks; the TypeScript package reads it. A JSON file with a
  number past the range of a double, or nested more than 127 deep, is an error
  here too. Half of a surrogate pair in JSON (`"\ud83d"`) reads as U+FFFD
  here, and JavaScript keeps it.
- YAML front matter is read with `serde-saphyr` rather than `yaml`. The suite
  holds them equal on the forms skills and commands use, and on YAML 1.1
  scalars (`yes`, `on`, `0o12`, `1_000`, timestamps, `~`), anchors, merge
  keys, multi-document and tab cases. Where they differ, the case is
  skipped for Rust (`parse_frontmatter`): plain `0b101`, `-0o7` and
  `+0x10`, which are numbers here and strings by YAML 1.2's core schema; a
  collection used as a key (named by its YAML text in TypeScript) or a
  `!!timestamp` tag, which make the block invalid here; and the tags
  `!!float 1`, `!!binary`, `!!set` and `!!omap`. A block nested more than 64
  levels deep is invalid here too. The docs of `yaml_splice::read::to_json`
  list the rest.

## Platforms

- Linux and macOS, as the TypeScript package. The suite runs on unix.
- Windows compiles. `which` on Windows tries the `PATHEXT` suffixes of this
  process's environment, through `command-seam`, not of the `env` passed in,
  and paths are joined by `std::path` without folding `..`. Do not rely on
  Windows until CI covers it.
- `platform: win32` on a unix host picks the Windows folders of the location
  table and splits `PATH` by the Windows rules, as in TypeScript, but whether
  a file is there and can be run follows the host's rules, without `PATHEXT`.
  A `PATH` entry or path with a drive (`C:\bin`) or backslashes finds nothing
  there; the TypeScript package looks for such an entry in the current folder.

## Conformance

`tests/conformance.rs` runs `packages/conformance/detect-harness/suite.json`,
which the TypeScript package writes. The suite's file-system cases are
virtual trees written to a temporary folder; see the family README.

## Stability

0.x: a minor release may change the API. The location table, the readers in
`read` and `model` are experimental, as in TypeScript.

## License

MIT OR Apache-2.0, at your option.
