# config-layers

Layered config files, in Rust: a project file that is committed and a machine
file that is not, read as YAML and merged key by key.

A program that keeps its settings in a committed project file soon meets a
setting that only makes sense on one computer, such as `~/Developer`. Put it in
the project file and it is wrong for everyone else. Read it from an env var
and nobody can see where it came from. This crate gives the program a second,
uncommitted file for those settings, and the small pieces it needs to read
the two together:

- `machine::MachineConfigFile<T>` finds the machine file at
  `<config home>/<tool>/config.yaml`, or `config.yaml` in a folder you
  resolved (`at`), lets an env var move it, and loads it into your `T`.
  `load()` never fails. A missing, unreadable or malformed file gives
  `T::default()`. `read_strict()` reports the problem instead, for a
  `doctor` or `config check` command. `set` and `remove` change one setting
  of the file and keep every other byte, a person's comments included.
- `paths` reads a `paths:` map of named directories from both files (the
  machine's entry wins per name) and replaces `{name}` in any other path
  setting (`substitute_path_names`), so `~/Developer` is written once.
  `resolve_config_path` expands `~` and resolves a relative path against a
  base directory, without touching the file system.
- `value` looks a setting up by dotted key (`checkout.layout`) and says
  whether it counts as set.
- `file` reads a file into a YAML mapping, walks up the directory tree to find
  the project file, and fills the project file's gaps from the machine file.
- `needs` is the check a command runs before it starts. It lists the
  settings the command cannot run without and says whether they are set. If
  not, it gives one message that names the command, the key, what the key is
  for and the file to set it in.

It is for programs, such as command-line tools, that want a project file, a
machine file and clear messages, with your own serde types for the shape.

The machine file's location comes from [`tiered-dirs`](https://crates.io/crates/tiered-dirs),
which resolves the per-OS config home and its override variables. You build a
`tiered_dirs::TieredDirs` for your vendor and variables and pass it in. The
crate re-exports `tiered_dirs` so you can use the same version.

The settings read from a file are a generic tree of `serde_json::Value` and
`serde_json::Map`, which iterates in sorted key order unless your build turns
on `serde_json`'s `preserve_order` feature. The crate re-exports
`serde_json` too. YAML is read with
[`serde-saphyr`](https://crates.io/crates/serde-saphyr), which no public
signature names.

## Install

```sh
cargo add config-layers
```

## Quick start

```rust
use config_layers::file;
use config_layers::machine::MachineConfigFile;
use config_layers::needs::{KeySpec, Need, Needs, Scope};
use config_layers::serde_json::Value;
use config_layers::tiered_dirs::{BaseDirs, TieredDirs};
use serde::Deserialize;

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct Machine {
    repos: Vec<String>,
}

static KEYS: &[KeySpec] = &[KeySpec {
    key: "remote",
    scope: Scope::Project,
    description: "The git remote to push to.",
}];

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let scratch = tempfile::tempdir()?;

    // In a real tool: TieredDirs::from_env("com.example",
    //     &tiered_dirs::env_vars!("MYTOOL"), ResolveOptions::new()).
    let dirs = TieredDirs::with_base_dirs("com.example", BaseDirs::rooted(scratch.path()))?;
    let machine = MachineConfigFile::<Machine>::new("mytool", &dirs)?;
    assert_eq!(machine.env(), "MYTOOL_MACHINE_CONFIG");

    // No machine file yet: load() gives the defaults and never fails.
    assert!(machine.load().repos.is_empty());

    // The project file, found by walking up from the working directory.
    std::fs::write(scratch.path().join("mytool.yaml"), "remote: ''\n")?;
    let project_path = file::find_up(scratch.path(), "mytool.yaml").expect("written above");
    let project = Value::Object(file::read_mapping(&project_path)?);

    // The command needs `remote`, and an empty string does not count.
    let needs = Needs::new("mytool", "mytool.yaml", KEYS, machine.path(), None);
    let need = Need { config: "remote", unless_input: Some("remote") };
    let no_flags = |_: &str| false;
    assert!(!needs.met(&need, Some(&project), None, &no_flags));

    let message = needs.message(&need, scratch.path(), &["push"]);
    assert!(message.starts_with("`mytool push` needs `remote`, and it is not set (or pass --remote)."));
    Ok(())
}
```

The example uses the `tempfile` crate for a scratch directory and `serde` with
the `derive` feature. It runs as a doc-test. `examples/layered_files.rs` reads a
project file and a machine file together, substitutes `{name}` path names and checks a
need. Run it with `cargo run --example layered_files`.

## A file in a folder you resolved, and a write

`MachineConfigFile::at` takes the folder from the caller, such as an app's
config folder in a suite from `tiered-dirs`. `set` writes one setting by
dotted key and `remove` takes it back to its default.

```rust
use config_layers::machine::MachineConfigFile;
use config_layers::serde_json::json;
use config_layers::tiered_dirs::{BaseDirs, TieredDirs};
use serde::Deserialize;

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct Library {
    path: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct App {
    library: Library,
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let scratch = tempfile::tempdir()?;
    let dirs = TieredDirs::with_base_dirs("com.example", BaseDirs::rooted(scratch.path()))?;

    // The suite's config folder for one of its apps.
    let folder = dirs.suite("studio")?.config().app("automator")?.into_path();
    let config = MachineConfigFile::<App>::at(&folder);
    assert_eq!(config.path(), folder.join("config.yaml"));
    // No variable moves it until `with_env` names one.
    assert_eq!(config.env(), "");

    // No file yet: `set` makes it, and its folder.
    config.set("library.path", json!("~/Books"))?;
    assert_eq!(config.load().library.path.as_deref(), Some("~/Books"));

    // A person's comment stays through the next write.
    std::fs::write(config.path(), "library:\n  path: ~/Books # on the NAS\n")?;
    config.set("library.path", json!("~/Shelf"))?;
    assert_eq!(
        std::fs::read_to_string(config.path())?,
        "library:\n  path: ~/Shelf # on the NAS\n"
    );

    // `remove` takes the setting back to its default.
    config.remove("library.path")?;
    assert_eq!(config.load().library.path, None);
    Ok(())
}
```

## Behaviour to know

- **The machine file never fails to load.** `MachineConfigFile::load` gives
  `T::default()` for a missing file, an unreadable file, bad YAML, a document
  that is not a mapping, and a document that does not deserialize as `T`. Give
  every field of `T` a default. `read_strict` returns the specific problem.
- **An empty file is an empty mapping.** A file with nothing in it, only
  whitespace and comments, or a bare `null` holds no settings.
  `file::read_mapping` gives an empty map. `load` and `read_strict` give `T`
  with each field's serde default, so `read_strict` reports an empty file
  only when `T` has a field with no default, naming that field.
- **`load` remembers the file's text** per resolved path, and parses it on
  every call. A changed env var gives a new path and a fresh read. A file
  rewritten in place is not re-read until `clear_cache`, which `set` and
  `remove` call themselves. The cache uses a `RefCell`, so a
  `MachineConfigFile` is not `Sync`.
- **`set` and `remove` edit the file in force**, the one `path` gives, so an
  env var that moves the file moves the write too. Only the value at the key
  changes: comments, key order, quoting and the other settings keep their
  bytes ([`yaml-splice`](https://crates.io/crates/yaml-splice) does the edit).
  `set` adds missing keys along the path and makes a missing file and its
  folder. `remove` of a key, a parent or a file that is not there writes
  nothing, and so does a `set` to the value already there. Keys match
  exactly, as `load` reads them, and a `.` always splits the key.
- **`load` reads back what `set` wrote.** A string that `load` would read as
  something else without quotes, such as `1_000` or `0b11`, is written in
  quotes. A whole float is written without its `.0`: `1.0` as `1`.
- **A linked file is edited where it lives.** When the file is a symbolic
  link, such as one into a dotfiles repository, `set` and `remove` edit the
  file it points to, and the link stays a link. `set` makes that file when it
  is missing.
- **A file `set` cannot edit is left as it is.** A file that is not a YAML
  mapping or holds only `null` or `{}`, a new or a nested key in a file that is
  one `{…}` mapping, an alias or a merge key on the key's path, a value that an
  alias elsewhere repeats, several documents, or a scalar where the key needs
  a mapping is `FileProblem::Malformed`, and the file is not rewritten. So is
  a key that is empty or has an empty segment, and one that the file writes
  as a number or a boolean: `ports.8080` with `8080: web` in the file. Quote
  it there (`'8080': web`) and it can be edited.
- **A change on disk during a write is kept.** The write is atomic and checks
  the file's etag ([`etag-write`](https://crates.io/crates/etag-write)): when
  the file changed after it was read, `set` and `remove` read and edit it
  once more. A second change is `FileProblem::Unwritable`, as is a file or
  folder that cannot be written. The check is not a lock: a write that lands
  between the check and the rename is not seen.
- **The env var path is used as given.** When the variable (default
  `<TOOL>_MACHINE_CONFIG`, from `machine::env_stem`) holds a non-blank path,
  that path is the machine file. A blank value is ignored.
- **Project over machine, one level deep.** `file::overlay_top_level` keeps
  every value the project file sets. The machine value fills only a
  top-level key that is missing or unset in the project file. It does not
  merge nested mappings. The `paths:` map is the exception the tool handles
  with `paths::path_names`, which merges by name.
- **What counts as set.** Missing, `null`, an empty or whitespace-only string,
  an empty list and an empty mapping are unset. `false` and `0` are set.
- **Only `true` and `false` are booleans.** `yes`, `no`, `on` and `off` read as
  strings. A scalar key such as `1` reads as the string `"1"`. A list or
  mapping as a key is an error. A core YAML tag is applied (`!!str 5` reads
  as `"5"`, and `!!binary` text is decoded). A tag of an application's own,
  such as `!custom`, is dropped and the value kept.
- **Errors carry their cause.** `FileProblem` has a `source`. For
  `Unreadable` it is an `std::io::Error`. For `Malformed` it is the YAML
  error, a plain message for a top level that is not a mapping, or a
  `serde_json::Error` when `read_strict` reads an empty file into a `T` with
  a field that has no default. From `set` and `remove` it is the
  `yaml_splice::EditError`, or a plain message for a bad key, a key the file
  writes as a number or a boolean, and a value `load` would not read back. For
  `Unwritable` it is the `etag_write::WriteError`. The `Display` text names
  the file only, so a reporter that walks the chain prints the cause once.
  An error quotes no line of the file. Its source can name a key, or the text
  that an enum of yours does not know. Downcast the source to
  `std::io::Error`, `serde_saphyr::Error`, `serde_json::Error`,
  `yaml_splice::EditError` or `etag_write::WriteError` to look closer. Each
  of the last four makes your crate depend on that crate. The plain messages
  have no public type.
- **Numbers and keys.** An integer beyond `u64` reads as a lossy float, with
  no error. A null key (`~: x`) is an error.
- **Non-finite numbers and merge keys.** `.inf`, `-.inf`, `.nan` and numbers
  that overflow, such as `1e999`, read as strings, since JSON cannot hold
  them. `<<` is an ordinary key and is not merged, as in `serde_yaml`.
- **Parser limits stay at the library defaults.** `serde-saphyr` caps events,
  aliases and anchors far above any real config file. This also stops a file
  you did not write from using up memory through nested aliases.
- **What counts as a path.** `resolve_config_path` treats a value as a path
  when it contains `/` or starts with `.` or `~`. A URL (`scheme://`) and a
  bare word pass through unchanged. Write relative paths with `/`, also on
  Windows. An absolute Windows path such as `C:\repos` passes through
  unchanged. Only `~` and `~/…` expand, to `home` as given. In `~/…` the
  `.` and `..` parts are folded and a doubled `/` collapsed, as the
  TypeScript package does (`~/../x` is the folder beside the home), and a `..`
  at the root stays there. `~user/…` is not expanded, and an empty `home`
  leaves `~` as written.
- **An unknown `{name}` is an error**, not an empty string. The message names
  the setting, the fix and the names that exist.

## Which test shows what

| Claim | Test |
|---|---|
| The machine file lives under the standalone config home, and a non-blank env var overrides it | `lives_under_the_standalone_config_home_and_a_non_blank_override_wins`, `the_env_var_relocates_the_file` |
| `load` gives defaults for a missing file and for every bad document | `missing_file_returns_defaults`, `an_invalid_document_degrades_to_defaults_rather_than_throwing` |
| `load` is memoised per path until `clear_cache` | `the_text_is_remembered_per_path_until_clear_cache`, `a_valid_file_is_read_and_re_read_when_the_path_changes` |
| `read_strict` reports what `load` hides, a directory and a path it cannot reach included | `read_strict_reports_what_load_hides`, `read_strict_reports_a_path_it_cannot_read`, `read_strict_tells_an_unreachable_file_from_a_missing_one` |
| An invalid tool name is an error | `an_invalid_tool_name_is_an_error` |
| The machine's `paths:` entry wins per name, and every name is absolute | `the_machine_entry_wins_per_name_and_every_value_is_absolute` |
| `~` and relative paths resolve without touching the file system; URLs and bare words pass through | `expands_tilde_and_resolves_a_relative_path_against_the_base`, `leaves_alone_what_is_not_a_path_a_url_a_bare_word`, `normalizes_dot_dot_without_touching_the_filesystem` |
| An unknown `{name}` is an error naming the setting, the fix and what exists | `an_unknown_name_is_an_error_naming_the_setting_the_fix_and_what_exists`, `omits_the_parenthetical_when_no_names_are_known`, `the_tool_names_its_own_files_in_the_hint` |
| What counts as set | `missing_null_empty_string_empty_list_and_empty_map_are_unset` (includes a whitespace-only string), `a_non_empty_string_list_or_map_is_set`, `false_and_zero_are_set` |
| Project over machine, one level deep. The machine fills only missing or unset keys | `project_wins_on_an_overlapping_key`, `a_set_project_value_is_kept_even_when_falsy`, `every_unset_project_value_falls_back_to_machine`, `a_project_null_falls_back_to_machine`, `nested_mappings_are_not_merged`, `a_machine_only_key_is_added` |
| Only `true` and `false` are booleans, and an application's own tag is dropped | `only_true_and_false_are_booleans`, `a_tag_is_dropped_and_its_value_kept`, `scalar_keys_read_as_strings_and_a_collection_key_is_malformed` |
| Non-finite numbers read as strings, and `<<` is an ordinary key | `a_non_finite_float_reads_as_a_string_and_the_file_loads`, `a_merge_key_stays_an_ordinary_key` |
| A problem carries its source | `the_problem_carries_its_source_for_a_caller_to_downcast`, `read_strict_carries_its_source` |
| An error quotes no line of the file and does not repeat its source | `an_error_does_not_quote_the_files_lines`, `display_does_not_repeat_the_source` |
| An empty file is an empty mapping, and the machine file gives the serde field defaults | `an_empty_file_is_an_empty_mapping`, `an_empty_or_comment_only_file_gives_the_field_defaults`, `an_empty_file_gives_defaults_for_a_type_with_required_fields` |
| The need message names the command, key, purpose, flag and file | `names_the_command_the_key_its_purpose_the_stand_in_and_the_project_file`, `a_camel_case_stand_in_renders_as_a_kebab_case_flag_no_command_is_this_command`, `a_key_both_files_carry_the_file_you_stand_in_leads_the_other_follows` |
| Every case of the shared conformance suite gives what the TypeScript package gives | `every_case_in_the_suite_matches` |
| `at` puts the file in the folder given, and the env var moves what `set` and `remove` write | `at_uses_the_folder_given`, `with_env_moves_the_file_at` |
| `load` after `set` reads the change, with no `clear_cache` | `a_load_after_set_reads_the_change` |
| `set` and `remove` keep comments and the other keys, and match keys exactly | `set_keeps_a_comment_and_other_keys`, `remove_keeps_the_rest_of_the_file`, `keys_match_exactly` |
| `set` makes a missing file; an edit that changes nothing writes nothing | `set_makes_a_missing_file`, `set_with_no_change_writes_nothing`, `remove_of_a_missing_parent_writes_nothing` |
| A file `set` cannot edit, and a bad key, are `Malformed` and the file is left as it is | `set_refuses_a_list`, `set_refuses_an_alias`, `set_refuses_several_documents`, `a_key_with_an_empty_segment_is_malformed`, `a_key_written_as_a_number_is_refused_until_it_is_quoted` |
| `load` reads back what `set` wrote | `a_string_load_reads_as_something_else_is_quoted`, `a_whole_float_is_written_and_reads_as_the_same_number`, `a_value_that_would_not_read_back_is_refused` |
| A linked file is edited through the link, or made when it is missing, and the link stays | `set_writes_through_a_link`, `set_makes_the_missing_file_a_link_points_to`, `a_link_to_a_missing_file_is_followed_part_by_part` |
| `find_up` goes on above the working directory from a relative path, and any entry of that name stops it | `a_relative_start_goes_on_above_the_working_directory`, `a_directory_of_that_name_stops_the_walk`, `a_link_to_a_missing_file_stops_the_walk` |
| A change on disk between the read and the write is read again; a second is `Unwritable` | `a_change_between_read_and_write_is_read_again`, `a_file_that_appears_after_the_read_is_read_again`, `a_second_change_is_unwritable` |

Coverage is not measured.

## Platforms

The code uses only the standard library, `serde`, `serde_json`, `serde-saphyr`,
`thiserror`, `tiered-dirs`, `yaml-splice` and `etag-write`. It has no platform-specific code of its own, and is written for
Linux, macOS and Windows. CI runs the tests on all three. The `tiered-dirs` docs have a table of
where the config home is on each OS.

Minimum supported Rust version: 1.89, the version `serde-saphyr` needs. It is
the MSRV of the whole workspace.

## When not to use it

- You want config from many sources (env vars, several file formats,
  defaults in code) merged into one struct. `config` and `figment` do that.
  This crate layers two YAML files.
- You want one config file per user with load and save. `confy` does that.
- You need TOML or JSON files. This crate reads YAML only.
- You need to write whole config files, or write the project file. This
  crate writes one setting of the machine file at a time.

## Compared with other crates

| | `config-layers` | `config` | `figment` | `confy` |
|---|---|---|---|---|
| Project file plus per-machine file | yes | build it from sources | build it from providers | one file |
| Machine file location per OS | yes, through `tiered-dirs` | no | no | yes |
| Loading never fails, falls back to defaults | yes, plus a strict read | no | no | no |
| `{name}` path names | yes | no | no | no |
| "Command needs this setting" check and message | yes | no | no | no |
| Formats | YAML | many | many | TOML, YAML and more |
| Writes files | one machine-file setting at a time, comments kept | no | no | yes |

This comparison is from each crate's documentation. Pick `config` or `figment`
for general layered configuration. Pick this crate when a command-line tool
wants the project and machine split and the messages that go with it.

## The TypeScript package

[`@osdlc/config-layers`](https://www.npmjs.com/package/@osdlc/config-layers)
is the TypeScript implementation, and the larger of the two. Both run one
conformance suite, `packages/conformance/config-layers/suite.json` in the
repository, whose expected values the TypeScript package writes: what counts
as set, dotted-key lookup, how a YAML file reads, `resolve_config_path`,
`{name}` substitution and its error text, and the unmet-need message. The
package's README lists where the two differ.

Only this crate has:

- `file::find_up`, which walks up from a directory to find the project file.
  The TypeScript package takes the project root from the caller.
- `file::overlay_top_level`, which fills the project file's missing or unset
  top-level keys from the machine file. The TypeScript package loads and
  merges the project file in `assembleConfig` instead.
- `file::resolve_paths_at`, which resolves the path values at dotted keys of a
  mapping in place.
- `MachineConfigFile::at`, `MachineConfigFile::set` and
  `MachineConfigFile::remove`: the machine file in a folder the caller
  resolved, and a write of one setting that keeps the file's other bytes.

## Stability

The crate stays on 0.x for now. Every public item is marked "stable in 0.x"
in its docs: `FileProblem` (with its variants `Unreadable`, `Malformed` and
`Unwritable`), `read_mapping`, `find_up`, `overlay_top_level`,
`resolve_paths_at`, `env_stem`, `MachineConfigFile` (with
`MachineConfigFile::at`, `MachineConfigFile::set` and
`MachineConfigFile::remove`), `Scope`, `KeySpec`,
`Need`, `KeyScopes`, `Needs`, `resolve_config_path`, `PathNames`,
`path_names`, `PathNameError`, `substitute_path_names`,
`substitute_path_names_with_hint`, `value_at`, `value_is_set`, and the
re-exports `tiered_dirs` and `serde_json`. A breaking change to one of them
ships only in a new 0.x minor release, with a CHANGELOG entry.

- `FileProblem` and `Scope` are `#[non_exhaustive]`, so a later release can
  add a variant without a breaking change. A `match` on one needs a `_` arm.
- `KeySpec` and `Need` are plain structs you build with struct literals in a
  `static` table. Adding a field to one is a breaking change, so it would ship
  in a new 0.x minor release.
- The re-exports follow their crates: a new `tiered-dirs` minor release, or a
  new major `serde_json`, is a new minor release of this crate.
- The public API names no YAML crate type, and no `etag-write` type. A YAML
  error, an edit error and a write error are a boxed `std::error::Error` in
  `FileProblem`, and `set` takes a `serde_json::Value`, so changing the YAML
  crate does not change the API.

`pnpm run check:crates` checks that every item carries the marker and that this
section names it.

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or
[MIT License](LICENSE-MIT), at your option.
