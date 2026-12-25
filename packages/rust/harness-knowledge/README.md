# harness-knowledge

Compiled facts about coding-agent harnesses, for Rust: the binary a harness
runs as, the flags for its permission modes, the environment variables that
mark a process as inside it, where its config and skills live, which
instruction files it reads. The crate ships one JSON file, its JSON Schema,
Rust types for both, and a `lookup` that picks the value for a harness,
subject, version, platform and model.

It is the Rust twin of
[`@osdlc/harness-knowledge`](https://www.npmjs.com/package/@osdlc/harness-knowledge):
the same values, the same lookup rules, checked against one conformance suite.

Every value carries a `basis`: a permalink to the statement that sets it, at a
fixed commit of the corpus. The file's `corpus` block names the repository,
folder and commit the links use.

## Install

```sh
cargo add harness-knowledge
```

The crate is not on crates.io yet; depend on it by path or git until it is.

## Use

```rust
use harness_knowledge::{Accept, LookupQuery, fact, load_knowledge, lookup};

let query = LookupQuery::default().with_version("0.50.0");
if let Some(found) = lookup(load_knowledge(), "codex", "skills/user-dirs", &query)? {
    found.value;    // {"dirs": ["~/.agents/skills"], ...}
    found.strength; // Strong or Moderate (Weak only with accept.weak)
    found.basis;    // https://github.com/<repo>/blob/<sha>/.../statements/...
    found.disputed; // true only with accept.disputed
}

// The object value when it is at least moderate and not disputed, else None.
let dirs = fact("codex", "skills/user-dirs", &LookupQuery::default())?;
```

`lookup(knowledge, harness, subject, &query)` returns `Ok(Some(Found))`,
`Ok(None)`, or an error:

- `since` is inclusive and `until` exclusive. With no `version`, only values
  with no `until` match.
- An empty `platform` list or no `model` matches any caller. A listed one
  never matches a caller that names another. The most specific match wins.
- A dimension the caller omits ranks a value that is broad on it above one
  that is narrow on it, so with no `platform` or `model` the unscoped value
  wins. When only scoped values exist, the specific one is returned anyway,
  but a caller who names a platform it does not list gets `None`.
- Weak and disputed values are skipped unless `accept.weak` or
  `accept.disputed` is set.
- A version the harness's versioning refuses is `LookupError::InvalidVersion`.
  For a harness whose `versioning` is `unknown`, any version is accepted and
  fits every value.
- Two equally specific matches are `LookupError::Ambiguous`: a bug in the
  source data.
- `LookupError::kind()` gives the suite's spelling,
  `invalid_version` or `ambiguous_value`.

## Ids, credentials and config folders

Other packages name harnesses with short ids (`claude`, `copilot`,
`deepseek`); the file uses slugs (`claude-code`, `copilot-cli`, `dsh`).
`HARNESS_SLUGS` is the map, and `HarnessId` the ids as an enum.

```rust
use harness_knowledge::{HarnessId, config_dir_env, credential_env, id_for, slug_for};

assert_eq!(slug_for("claude"), Some("claude-code"));
assert_eq!(id_for("dsh"), Some(HarnessId::Deepseek));
assert_eq!(credential_env("codex")?, ["CODEX_API_KEY", "OPENAI_API_KEY"]);
assert_eq!(config_dir_env("claude")?.as_deref(), Some("CLAUDE_CONFIG_DIR"));
```

`KNOWLEDGE_JSON` and `SCHEMA_JSON` are the two files as text, and
`Knowledge::from_json` reads a file compiled elsewhere.

## Modules

| Item | What it is |
| --- | --- |
| `Knowledge`, `KnowledgeValue`, `Scope`, `Strength`, `HarnessInfo`, `SubjectInfo`, `Corpus` | The file's shape, with serde and the same JSON field names. |
| `load_knowledge`, `KNOWLEDGE_JSON`, `SCHEMA_JSON` | The shipped file, parsed once; the files as text. |
| `lookup`, `LookupQuery`, `Accept`, `Found`, `LookupError`, `AmbiguousValue` | The lookup. |
| `fact` | The object value at moderate strength or better, not disputed. |
| `HARNESS_SLUGS`, `HarnessId`, `slug_for`, `id_for`, `credential_env`, `config_dir_env` | Ids and slugs, and two common facts. |
| `versions` | `Versioning`, `valid_version`, `is_calendar_date`, `compare_semver`, `compare_versions`, `in_range`. |

## Where the data comes from

`data/harness-knowledge.json` is a copy of the file the TypeScript package
compiles from the harness reference corpus
(`packages/corpora/harness-reference` in the repository). There it is built,
not committed. A published crate cannot read outside its folder, so the crate
commits its own copy, and `data/harness-knowledge.schema.json` beside it.

The copy is refreshed by the TypeScript build. `pnpm --filter
'@osdlc/harness-knowledge...' run build` compiles the corpus and, when the
compiled values differ from the crate's copy (ignoring the commit the links
name), rewrites the copy. Commit it with the corpus change. Then run
`pnpm --filter @osdlc/harness-knowledge conformance:write` if a value the
conformance suite looks up changed.

Three checks keep the copy current:

- `tests/data.rs` here fails when the copy differs from the TypeScript
  package's built file, with the command that refreshes it. Without a
  TypeScript build it has nothing to compare and says so.
- The `harness-reference` workflow builds the TypeScript package and fails
  when that rewrote the copy.
- The conformance suite's lookups over the shipped file run on this crate's
  copy.

## Feature parity

Every export of `@osdlc/harness-knowledge` has a counterpart, with these
differences:

- `DATA_DIR`, deprecated in TypeScript, has none: nothing reads a folder.
  `KNOWLEDGE_JSON` is the file itself.
- `lookup`, `fact`, `credentialEnv` and `configDirEnv` throw in TypeScript;
  here they return `Result`.
- `fact` takes a whole `LookupQuery` and ignores its `accept`, as the
  TypeScript `fact` ignores an `accept` smuggled in.
- The `versions` module is public here; the TypeScript package keeps its
  `versions.ts` internal.
- `HarnessSlug`, the type of the eleven slugs, has none: `slug_for` and
  `HarnessId::slug` return `&'static str`.
- The maps of harnesses and subjects are `BTreeMap`s, so they are written in
  key order rather than the file's. So are the objects inside a value, unless
  something in the build turns on serde_json's `preserve_order`.

## Stability

0.x: a minor release may change the API. The data changes in every release
that recompiles the corpus.

## Platforms

Pure Rust over embedded data: every platform Rust supports.

## License

MIT OR Apache-2.0, at your option. See [LICENSE-MIT](./LICENSE-MIT) and
[LICENSE-APACHE](./LICENSE-APACHE).
