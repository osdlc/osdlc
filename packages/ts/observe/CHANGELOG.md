# @osdlc/observe

## [Unreleased]

## [0.7.0] - 2026-12-28

### Changed

- c7aa4d7: **Breaking:** the redactor finds secrets with [betterleaks](https://github.com/betterleaks/betterleaks)' rules (MIT, `v2.0.3`) in place of secretlint's preset, so the rule ids in `[REDACTED:<rule>]` and in the counts change. It now knows the keys of some 200 providers rather than 27, and everything the preset found is still found. The two secretlint packages are no longer dependencies, and an ordinary line takes about a third of the time to redact. A large text takes longer than before: about 50 ms rather than 7 ms for 100 KiB of markdown.

  What to change where you match on a marker or a count:

  | Before                                               | Now                                                                                                                              |
  | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
  | `github`                                             | `github-pat`, `github-oauth`, `github-app-token`, `github-refresh-token`, `github-fine-grained-pat` or `github-token`            |
  | `database-connection-string`, `basicauth`            | `generic-credential-uri`, `mongodb-connection-string` or `connection-password`; only the password is replaced, not the whole URL |
  | `aws`                                                | `aws-access-token`, `aws-secret-access-key`                                                                                      |
  | `auth-scheme` on a `curl` command                    | `curl-auth-header`                                                                                                               |
  | `provider-key` on an AWS key id                      | `aws-access-token`                                                                                                               |
  | `privatekey`                                         | `private-key`                                                                                                                    |
  | another provider's name, such as `slack` or `stripe` | that provider's ids in `src/secret-rules.json`, such as `slack-bot-token` or `stripe-access-token`                               |

## [0.6.3] - 2026-12-25

### Changed

- Updated dependencies:
  - @osdlc/command-seam@0.16.3

### Fixed

- 6ead187: three faults in the machine id.

  - An id derived from the hostname, because the platform's own id could not be read, is no longer cached. One `ioreg` or `reg` that failed or timed out used to change the machine's id for good, and reconcile then took its earlier sessions for another machine's. Now a failed probe changes the id for that process and its children only; a session they record is still taken for another machine's. A hostname id cached before this release stays until the hostname changes or `~/.cache/sdlc/machine-id` is deleted. A machine whose platform id can never be read keeps its id and probes in each process that is not given one.
  - `uninitialized` in `/etc/machine-id`, which systemd writes before a machine's first boot, no longer counts as an id. Every such machine got the same one. That id is no longer read from the cache either. A process that is given it in `OBSERVE_MACHINE_ID`, by a launcher started before the upgrade, keeps it.
  - `machineId()` no longer throws on macOS when the working directory has been removed.

### Security

- d01cf33: the redactor let some secrets through, and now replaces them:

  - a path-like value under a key that only ends in `PWD` (`DB_PWD=/...`, `db.pwd=/...`, `?user=u&pwd=/...`, `Uid=sa;Pwd=/...`). Unquoted paths under `PWD` and `OLDPWD` stay;
  - in `redactJson`, a number under a key that holds `min`, `count` or another count word inside a longer word (`adminPassword`, `accountToken`), and a value under `tokenString`, `tokenSource` and other keys where an `s` follows `token` without making a plural;
  - the rest of a cookie or digest header after a quoted value (`theme="dark"; sid=...`), or past 2000 or 400 characters;
  - a quoted value longer than 2000 characters, or one of 6 characters or more cut off before its closing quote, unless it starts with a space or with punctuation that follows a string (`log("token:", token)`);
  - keys and values in JSON inside a string (`\"password\":\"...\"`);
  - in `redactJson`, a `BigInt` under a secret key, a boxed string (`new String(...)`) under `session`, and the items of an array, `Set` or `Map` whose own `toJSON` hides them.

  In `redactJson`, a number under a key such as `passwordmaxlength`, `tokensperminute` or `token_expiry_minutes` is now replaced too: a count word must stand as a word of its own (`password_max_length`, `tokenLimit`).

  The comma in `{"stdout":"Password:","exit":1}` is no longer taken for a value.

  A bare value that reads as code or as a token count is now recognised in JSON inside a string too, where the backslash after it used to get it redacted.

## [0.6.2] - 2026-12-23

### Changed

- 1388ac4: Five fixes, and corrections to the README, the guide and the TSDoc.

  - `decideReconcile` answers `unknown` when `quietMs` or `graceMs` is `NaN`. It used to answer `lost`. When `lastEvidence` came from a `startedAt` that does not parse, `reconcileSessions` threw at that record and did not look at the ones after it. A grace period of `NaN` ended every session with no process and no pane. Evidence that is no valid time, such as `-Infinity`, no longer stops the run when the `startedAt` does not parse either.
  - `runInteractiveSession` finishes the record when `afterAttach` throws, then rethrows, as `runHeadlessSession` does for `afterExit`. A session whose host had already returned used to stay `starting`.
  - `redactJson` keeps the `errors` of an `AggregateError`. They were dropped, and with them the reason that a connection or a `Promise.any` failed. A `cause` that is one of the `errors` is now written there alone.
  - `appendRedactedJsonl` writes the envelope's fields when a getter on the line throws, and counts `redactor-error`. It used to reject and write nothing.
  - `newSortableId` and `newRunId` drop a fraction of a millisecond in `now`. It used to put the word `undefined` in the id.

  The docs now say that the envelope's strings in `appendRedactedJsonl` still pass the text filter, what a failed pass replaces, which events still apply after a session ended, that a `resumed` event leaves `ended`, when a record that reconcile ended is digested, and that `readJsonlFrom` reads nothing from a file it cannot open.
- Updated dependencies:
  - @osdlc/command-seam@0.16.2

## 0.6.1

### Patch Changes

- 6e5b96d: The macOS process scan no longer reads a second `ps` that never exited (a
  timeout, a failed spawn) as "every tagged process exited". command-seam
  reports such a run with a stand-in exit code 1 and no output, which the scan
  took for `ps -p`'s answer when none of the pids is left, so it returned an
  empty list and reconcile could end live sessions. It now returns `null`,
  "could not tell".

## 0.6.0

### Minor Changes

- b26ed6b: **Breaking:** the key `harnessSessionId` is now `conversationId`.
  
  It is renamed on the session record, on the `host_attached` and `harness_session_resolved` events, and `InteractiveRun.presetHarnessSessionId` is now `presetConversationId`. The value is the id a harness gives its own resumable thread, which outlives a process and can be replaced inside one; "session" already names several other things here.
  
  The old key is not read. A `record.json` or a `host_attached` line written before this version loads with `conversationId: null`, and a `harness_session_resolved` line written before it is skipped, with the transcript path it reported. A session that is still open across the upgrade loses its conversation id and transcript path at its next event, until the harness resolves again.

## 0.5.1

### Patch Changes

- Updated dependencies [9c11a22]
  - @osdlc/command-seam@0.16.0

## 0.5.0

### Minor Changes

- 12c4a29: session model: two new event kinds, `interrupted` (something stopped what the session was doing without ending it) and `closed` (the session's host pane was closed), each with a `cause` string and a `host`. Both describe the session and move no run state: the reducer applies them after `ended` too and never reports them as ignored. A reader from before this release skips the lines, since it does not know the kinds.

## 0.4.3

### Patch Changes

- afdbc40: Two new entry points.
  
  - `@osdlc/observe/redact`: an always-on secret redactor for text and JSON, and the JSONL writer with it in front. `createRedactor` returns a `Redactor` whose `redact` and `redactJson` replace each secret with `[REDACTED:<rule>]` and return per-rule counts, never the matched text. It runs secretlint's recommended preset, built-in rules for headers, assignments, JWTs, provider keys, URL passwords and PEM keys, and the values of secret-named environment variables. Options add rules (`envNames`, `extraPatterns`) and never remove them. It fails closed: a pass that throws replaces the whole value. A `secretlint-disable` comment in the text does not switch any rule off. `redactJson` calls a value's `toJSON` before the pass and redacts what it returns, so nothing runs after redaction, keeps an `Error`'s own fields and `cause`, and keeps apart two keys that redact to the same text. `redact` returns `Redacted`, a branded string, so a field typed `Redacted` refuses a plain string at compile time. `appendRedactedJsonl` redacts every field of a line but the envelope's own and appends it as `appendJsonl` does. `redactPatternProblem` says why an extra pattern would be refused.
  - `@osdlc/observe/hook` (experimental): `normalizeHook` and `normalizeHookText` read one envelope out of a coding-agent harness's hook payload (harness, event, session id, cwd, transcript path and prompt id), keep the body as sent, and list the fields it lacked. They never throw. `rawString`, `rawNumber` and `rawValue` read the body, and `isPermissionNotification` says whether a `Notification` waits on a person. The harness ids are those `@osdlc/detect-harness` uses.
  
  New runtime dependencies: `@secretlint/core` and `@secretlint/secretlint-rule-preset-recommend`. The redactor loads them on the first text that could hold a secret, not when the entry is imported. A clean install grows from about 9.3 MB to 11 MB.

## 0.4.2

### Patch Changes

- Updated dependencies [e1a5941]
  - @osdlc/command-seam@0.15.0

## 0.4.1

### Patch Changes

- Updated dependencies [da5e6a3]
  - @osdlc/command-seam@0.14.0

## 0.4.0

Never published to npm: these changes first shipped in 0.4.1.

### Minor Changes

- b835ae4: Behaviour change: the machine-id cache (`~/.cache/sdlc/machine-id`) is now keyed by a hash of the hostname, so machines that share a home directory no longer share an id. On upgrade the id is derived once more and the cache rewritten in the new form; an id set through `OBSERVE_MACHINE_ID` is unaffected. A relative `XDG_CACHE_HOME` is ignored, as the XDG spec says.
  A tag inside another variable's value in `/proc/<pid>/environ` (`CMD=run OBSERVE_SESSION=x`) is no longer read as a session tag. Reconcile no longer throws on a session whose `startedAt` does not parse.
  `record.json` is now written through `@osdlc/etag-write` (a new runtime dependency): the temp file is fsynced before the rename, removed when the write fails, and named uniquely per write rather than per process, and the directory is fsynced after the rename. The record's mode is now exactly `0o600` whatever the umask.
  Behaviour change (stricter): the machine-id probes (`ioreg` and the like), `git config user.name` for the originator, and the `ps` scan of live sessions run their binary only from an absolute `PATH` entry, so a binary in the repository the process runs in is never run.
  The machine-id cache path is now resolved by `@osdlc/tiered-dirs` (a new runtime dependency): `xdgBaseDirs` for `$XDG_CACHE_HOME` and `homeDir` for the home. Behaviour change: a relative `HOME` now falls back to the OS account's home (before, the cache was skipped); an `XDG_CACHE_HOME` with surrounding whitespace is ignored rather than trimmed; on Windows an `XDG_CACHE_HOME` with a drive letter is ignored and the cache stays under `~/.cache`.

### Patch Changes

- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
  - @osdlc/command-seam@0.13.0
  - @osdlc/etag-write@0.3.0
  - @osdlc/tiered-dirs@0.5.0

## 0.3.12

### Patch Changes

- Updated dependencies [9616994]
- Updated dependencies [d243a32]
- Updated dependencies [d243a32]
- Updated dependencies [9616994]
  - @osdlc/command-seam@0.12.0

## 0.3.11

### Patch Changes

- Updated dependencies [0cf31de]
  - @osdlc/command-seam@0.11.0

## 0.3.10

### Patch Changes

- Updated dependencies [910deca]
  - @osdlc/command-seam@0.10.0

## 0.3.9

### Patch Changes

- 3a886e7: Add an optional `task` field to the `launched` event and to the session record. It holds the basename of the task the session works on. The reducer copies it to the record. When `task` is `null` or missing, the record has no `task`, so older logs still read.

## 0.3.8

### Patch Changes

- fb712e0: Make every package follow the same conventions. The published manifests and READMEs change; the runtime code and the `dist/` files do not.
  
  - `author` is `sksizer` in every manifest (`@osdlc/typed-gh` had none).
  - `engines.node` is no wider than any dependency's. `@osdlc/typed-gh` and `@osdlc/code-host` now declare `^22.22.2 || ^24.15.0 || >=26.0.0`, the range of `@osdlc/typed-git` and its dependency `hosted-git-info`. `@osdlc/cli-tool` and `@osdlc/trust-repo` declare `>=22`, not `>=22.18`: a `dist/` install needs no TypeScript stripping.
  - `@osdlc/tsconfig` and `@osdlc/prettier-config` are ESM with `sideEffects: false`, and ship SECURITY.md and CONTRIBUTING.md. `@osdlc/prettier-config` has an `exports` map (`.` is `index.json`) in place of `main`.
  - Every README has `## Install` and `## Licence` sections, and every CHANGELOG starts `# @osdlc/<name>`.
  - `@osdlc/color` and `@osdlc/markdown-contract` no longer set a coverage threshold.
  - `@osdlc/yaml-splice` reaches its WebAssembly glue through a `#wasm` entry in `imports`. The shipped `dist/` files are the same.
- Updated dependencies [d9b0f77]
- Updated dependencies [d9b0f77]
- Updated dependencies [fb712e0]
- Updated dependencies [fb712e0]
  - @osdlc/command-seam@0.9.0

## 0.3.7

### Patch Changes

- Updated dependencies [ac5f0d1]
  - @osdlc/command-seam@0.8.0

## 0.3.6

### Patch Changes

- Updated dependencies [ce3bf64]
  - @osdlc/command-seam@0.7.0

## 0.3.5

### Patch Changes

- Updated dependencies [778129e]
  - @osdlc/command-seam@0.6.0

## 0.3.4

### Patch Changes

- 4f3fb00: README: clarify reconcile on Windows.

## 0.3.3

### Patch Changes

- 8bf138a: The first release on npm. Earlier versions were used only during development and were never published, so this entry lists everything the package does. See what a running system of tools and agents is
  doing, and what it did, from plain files: one JSONL log envelope with correlation ids that flow to child
  processes, a stable machine id, and the record of an agent session that a launcher starts (an
  append-only event log per session that reduces to a record, the session state machine, the
  environment tags a launched agent carries, a process scan that reads them back, and the decision
  that ends a record whose session is gone).
  
  - Two entry points. `@osdlc/observe` holds the log envelope, correlation ids and their environment
    tags, sortable ids, the JSONL writer and readers, the machine id and the originator.
    `@osdlc/observe/session` holds the session model and record, the state machine, the session
    environment tags, the process scan, hook status, reconcile and the lifecycle runner.
  - `SessionEventOfModel`, `NewSessionEventOfModel` and `SessionRecordOfModel` name the event, new
    event and record types of a model: `SessionEventOfModel<typeof model>`.
  - `sessionEnv` takes an optional `machine`, `reconcileSessions` an optional `machine` in its deps,
    and `isThisMachine` an optional second argument, so a caller can avoid the implicit
    `machineId()` call and its side effects, which its TSDoc now lists.
  - Stability tiers. The reconcile run (`reconcileSessions`, `ReconcileDeps`, `ReconcileRow`,
    `ReconcileReport`, `BACKFILL_STATUSES`, `BackfillStatus`) and the lifecycle runner
    (`runHeadlessSession`, `runInteractiveSession`, `endSession`, `resolveRun`, `resolveLineage`,
    `LifecycleEvent`, `LifecyclePorts`, `HostOpened`, `InteractiveRun`, `InteractiveResult`,
    `RunContext`) are tagged `@experimental` and may change in a minor release. Everything else is
    stable for 0.x. A new value in a closed union (`SessionRunState`, `SessionOutcome`,
    `SessionOrigin`, `LogSource`, `AgentStatus`) is a breaking change.
  - TSDoc on every export, with `@throws` on `appendJsonl`, `readJsonl`, `runHeadlessSession` and
    `runInteractiveSession`.
  - Runnable examples for every export, a test of the exports, and a README.
  - Node.js 22 or later is supported (`engines.node`), and the tests run under Vitest on Node. Linux
    and macOS are supported; on Windows the record works and the process scan reports that it
    cannot tell.
  
  - Breaking: the environment tags are named `OBSERVE_*`: `OBSERVE_SESSION`, `OBSERVE_RUN`,
    `OBSERVE_SUBJECT`, `OBSERVE_INVOCATION`, `OBSERVE_INVOCATION_PID`, `OBSERVE_TASK`,
    `OBSERVE_PROJECT_ROOT`, `OBSERVE_PINNED_CMD`, `OBSERVE_AUTHOR` and `OBSERVE_MACHINE_ID`. The
    `*_ENV_VAR` constants hold the new names. They were named `SDLC_*`. `sessionEnv` sets both
    names, and every reader takes the `OBSERVE_` value, or the old name when the two differ, so
    processes on either side of the change still see each other.
  - Breaking: the record and `launched` event keys `engine`, `claudeFlags` and `sdlcPin` are now
    `harness`, `launchFlags` and `pin`, matching the `SessionVocabulary` keys. The schemas read the
    old keys as the new ones, so an existing store loads unchanged; new events and records are written
    with the new keys. `ReconcilableRecord` and `ReconcileRow` use `harness`, and `sessionEnv` takes
    `pin`.
  - Breaking: `zod` is a peer dependency (`^4`), since the session model takes the consumer's zod
    schemas and returns zod schemas.
  - Breaking: the `types` carrier on a model is gone; use the helper types above.
  - Breaking: `parseJsonlLines`, `lineageFromEnv`, `parsePsEnvironment`, `resolveMachineId` and
    `reconcileCause` are no longer exported, and `LOST_HOOK_NOTE` is removed (it is a consumer's
    message).
  - The machine id's hash seeds and its cache file (`~/.cache/sdlc/machine-id`) are unchanged, so
    every machine keeps its id.
  - The docs no longer refer to a particular host project.
  
  - Process spawning goes through `@osdlc/command-seam`. No API change.

## History before the first public release

These versions were never published. They are rebuilt from the git history.

### [0.3.2] - 2026-10-16 (unpublished)

#### Changed

- `runHeadlessSession` accepts a result with `timedOut: true` and ends the record with outcome
  `timeout`. Its `onEnd` callback reports a timeout as `failed`.

### [0.3.1] - 2026-10-11 (unpublished)

#### Changed

- A `resumed` event reopens an ended session for a new run of the same harness session: the state
  goes back to `starting`, `endedAt`, `exitCode` and the outcome are cleared, and `host` and `pid`
  are refreshed. On a session that has not ended, the reducer ignores it as an illegal transition.

### [0.3.0] - 2026-10-11 (unpublished)

#### Added

- `SESSION_DONE_OUTCOMES`, `SessionDoneOutcomeSchema`, `SessionDoneSchema` and the types
  `SessionDoneOutcome` and `SessionDone`.

#### Changed

- Breaking: a new session state, `done`. A `done` event (the agent declares its work finished,
  `ok` or `failed`, with a note or `null`) moves `running`, `waiting_for_input` or `idle` to
  `done` and sets the record's `done` field. A new prompt (`running`) clears it. Code that handles
  every `SessionRunState` must now handle `done`.
- A `pid_recorded` event records the pid of the process that runs an interactive session. A later
  `host_attached` with no pid keeps it.

### [0.2.1] - 2026-10-11 (unpublished)

#### Added

- `AUTHOR_ENV_VAR` (then `SDLC_AUTHOR`) and `authorFromEnv`. `sessionEnv` takes an `author` text and
  sets the tag, or sets it empty so a parent's value does not leak.

### [0.2.0] - 2026-10-11 (unpublished)

#### Added

- The log envelope: `LogEnvelopeSchema`, `LOG_ENVELOPE_VERSION`, `LOG_SOURCES`,
  `correlationFromEnv`, `lineageFromEnv`, `newSortableId`, `newRunId`, and the correlation tags,
  then named `SDLC_RUN`, `SDLC_SUBJECT`, `SDLC_INVOCATION` and `SDLC_INVOCATION_PID`.
- The JSONL writer and reader: `appendJsonl` (one `O_APPEND` write per line, optional fsync, a torn
  last line repaired), `parseJsonl`, `parseJsonlLines`, `readJsonl`, `readJsonlFrom` (reads only
  what was appended after an offset) and `jsonlSize`.
- The session model: `defineSessionModel` builds the event and record schemas, the reducer and the
  file functions over the consumer's harness, host and launch-flag schemas. Every append re-reduces
  the whole log and rewrites `record.json`, so a stale projection never overwrites a newer one.
  `looseSessionModel` reads any vocabulary. Also the state machine (`isLegalTransition`), the
  vocabulary schemas and types, `SessionLogError`, `EVENTS_FILE`, `RECORD_FILE` and
  `sessionEventsPath`.
- Session names: a person's rename wins over the launch name, which wins over a title the harness
  generated (`SessionNameSourceSchema`).
- `sessionEnv`, the environment tags a launcher sets on an agent process, with `SESSION_ENV_VAR`,
  `TASK_ENV_VAR`, `PROJECT_ROOT_ENV_VAR`, `PINNED_CMD_ENV_VAR` and `SESSION_ID_RE`.
- A stable machine id: `machineId()` is `m-` plus 16 hex characters derived from the platform's
  machine UUID (macOS, Linux, Windows), or from the hostname when no UUID can be read. The UUID is
  never written. It is resolved once per process, handed to child processes through
  `MACHINE_ENV_VAR`, and cached in a file. Also `deriveMachineId`, `MachineProbe` and
  `isThisMachine`.
- `resolveOriginator` records who started a session (git `user.name`, else the OS login), the
  hostname and the time zone; with `identity` off it records the time zone only.
- `runStateForStatus` and `AgentStatus`: the session state a harness hook status reports.
- Reconcile: `decideReconcile` ends a record as `lost` only when no process carries the session id,
  no host pane is open (or there is no host to ask) and the grace period has passed. A failed scan
  or host probe never ends a record. `reconcileSessions` runs it over a store through injected
  probes. Also `endedAsLost`, `DEFAULT_GRACE_MS` and the report types.
- The start lifecycle behind ports: `runHeadlessSession`, `runInteractiveSession`, `endSession`,
  `resolveRun` and `resolveLineage`. A failed spawn or open still ends the record `failed`.

#### Changed

- Breaking: `scanTaggedProcesses` returns `null` when the scan could not run (unsupported platform,
  `ps` failed, `/proc` unreadable), and `parsePsEnvironment` returns `null` when a tagged process
  changed its command line between the two `ps` snapshots. Before, both returned `[]`. Treat
  `null` as "could not tell", not as "none running".
- The macOS scan reads plain command lines only for the processes that carry a tag.

### [0.1.0] - 2026-10-06 (unpublished)

#### Added

- The process scan: `scanTaggedProcesses` finds running processes tagged with a session id (then
  `SDLC_SESSION`) and task (then `SDLC_TASK`) by reading their environment, through `ps -E` on macOS
  and `/proc` on Linux. Also `parsePsEnvironment`, `processScanSupported`, `TaggedProcess`,
  `LiveIds` and `liveSessionIds`.
