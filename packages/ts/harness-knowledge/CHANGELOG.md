# @osdlc/harness-knowledge

## [Unreleased]

## [0.5.0] - 2026-12-28

### Changed

- b9b41db: Grok Build is a known harness, with the id `grok`. `detect()` returns a report for it, so a catalogue has seven, `harnessId` takes `grok-build`, and `listHarnessProcesses` lists its sessions. An exhaustive `switch` over `BuiltinHarnessId` needs a case for it.

  Cursor's CLI and Grok Build can both be installed as `agent`. `harnessOfProgram` and `harnessOfProgramAsync` say which one the program at a path is, and `isSharedCommand` says that a name is shared like that. They run the program, as `<path> --help`. The process listings do that only with the new `allowExec` option, and otherwise leave out a process called `agent` that does not name Cursor's folder.
- 92f490c: `skills/plugin-root-variable` now says whether the variable is replaced in SKILL.md text. Codex CLI does not replace it there, and the Agent Plugins standard does not provide for it. For Antigravity the docs name no replacement, and no run has confirmed it.

## [0.4.2] - 2026-12-23

### Changed

- 56e9534: Corrections to the README, CONTRIBUTING and TSDoc; the data and the behaviour are unchanged.

  - The README says that `lookup` throws on a `version` the harness's versioning refuses, and accepts any version for a harness whose versioning is `unknown`. The README and the TSDoc of `lookup` no longer say that a value for one platform or model fits only a query that names it: a query that leaves it out can get that value too.
  - The TSDoc of `slugFor` and `idFor` says that a slug with no short id, such as `gemini-cli`, gives `undefined`, that of `fact` says that it returns only objects and when it throws, and that of `configDirEnv` that `supported: false` gives `undefined` too.
  - CONTRIBUTING's build command works in a fresh checkout.

## 0.4.1

### Patch Changes

- 0e9386e: The build asks whether HEAD is on `origin/main` through `@osdlc/typed-git` (a dev dependency), for the warning about basis links that may not last. The published package and its data are unchanged.

## 0.4.0

### Minor Changes

- c4be6e1: Two new subjects: `cli/process`, how a running harness shows in the process table (Claude Code, Codex CLI, Cursor, OpenCode, Pi), and `cli/process-record`, the file a harness keeps per running process that names its session (Claude Code).

## 0.3.0

### Minor Changes

- 202203c: `loadKnowledge` imports the compiled data as a JSON module, so a program that bundles the package
  no longer fails at startup looking for `../data/harness-knowledge.json` beside the bundle. The data
  is compiled from the corpus when the package is built instead of being committed; the published
  package is unchanged. `DATA_DIR` is deprecated and nothing reads it.
- 202203c: Add `HARNESS_SLUGS`, `slugFor` and `idFor` to map the short harness ids other packages use
  (`claude`, `copilot`, `deepseek`) to the file's slugs and back. Add `credentialEnv` and
  `configDirEnv`, which return the environment variables the file states for a harness's
  credentials and config folder.

## 0.2.0

### Minor Changes

- ee8458a: The data is compiled again from the harness reference. It holds 1,150 values, up from 721: 427 new
  answers across the fourteen harnesses, and the answers and versions that were brought up to date.
  `fact` and `lookup` now return a value for many harness and subject pairs that returned
  `undefined` before.
  
  Some values changed. OpenCode `instructions/claude-md` is now two values, one for versions before
  2.0.0 and one from 2.0.0. Gemini CLI `cli/session-id` no longer says the id is a UUID. DeepSeek
  Harness `plugins/marketplace` is now supported. Thirty DeepSeek Harness values dropped from strong
  to moderate.

## 0.1.2

### Patch Changes

- d2d2486: The data is recompiled from the harness reference corpus in osdlc/osdlc
  (`packages/corpora/harness-reference`). The values are unchanged. Each `basis` link, and the
  `corpus` block, now name osdlc/osdlc and the commit the corpus was compiled at, in place of
  osdlc/skillwright.

## 0.1.1

### Patch Changes

- e54b989: The README says where the data now comes from: the harness reference corpus in osdlc/osdlc
  (`packages/corpora/harness-reference`), which came from osdlc/skillwright. The data is unchanged,
  and its `basis` links still name the osdlc/skillwright commit it was compiled at. `sync` compiles
  the corpus in this repository in place of downloading an osdlc/skillwright release.

## 0.1.0

### Minor Changes

- 20dfeb4: First release. The compiled harness facts from osdlc/skillwright (`data/harness-knowledge.json` and its JSON Schema), TypeScript types for the file, `loadKnowledge`, `lookup` (by harness, subject, version, platform and model, with `AmbiguousValue`), `fact`, and a `sync` script that copies the compiled files from a directory or a skillwright release. Every value carries a `basis` link.
