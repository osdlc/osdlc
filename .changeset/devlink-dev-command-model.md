---
"@osdlc/cli-tool": minor
---

**Breaking:** the `dev` verbs of `@osdlc/cli-tool/devlink` run on the command model, so `<tool> dev` has generated help, `help` and `schema` commands, `--output text|json|jsonl`, `--version` and error documents, like every other command.

A tool that mounts `dev` with `devlinkHook` changes nothing in its code. What changes:

- `runDevCli` returns a promise of the exit code. Write `await runDevCli(…)`.
- `usage(spec)` is removed. The help is `<tool> dev --help`; `--help --all` adds the resolution order.
- A `DevlinkHook` may return a promise, and the one from `devlinkHook` does for `dev`. `runMain` waits for it. Code that calls a hook itself must `await` it.
- The `--json` documents have `schemaVersion` and `kind` (`dev-install`, `dev-link`, `dev-use`, `dev-off`, `dev-status`, `dev-history`). `dev history --json` is an object with the rows in `checkouts`, no longer a bare array. `dev use --json` says `checkout` or `canonical` in `selected`, where `kind` said it.
- `dev` with no verb prints the help on stderr, not stdout. It still exits 2.
- An extra argument, such as `dev off now`, is a usage error. It was ignored. A `--label` or `--bin-dir` value that starts with `-` is refused in the `=` form too; write `--bin-dir=./-x`.
- `--label` and `--bin-dir` go after the verb: `dev link --label x`, not `dev --label x link`.
- `dev` needs `zod`, a peer dependency of this package. The other commands of the tool still do not load it. A tool that mounts `dev` lists `zod` in its own dependencies.
