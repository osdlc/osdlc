# pr-common

Not an action. The scripts shared by [`claude-pr`](../claude-pr/),
[`codex-pr`](../codex-pr/) and [`cursor-pr`](../cursor-pr/), each of which keeps
only its install step and a `harness.sh` that runs its CLI once with one key.

| Script             | Does                                                                                                                         |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `mention.sh`       | Finds a real `@$AGENT` mention (not in code or quotes) and the mode: run, review or answer.                                  |
| `ask.sh`           | Builds the prompt and tries each key in order, moving on only when `harness_auth_failed` or `harness_key_exhausted` says so. |
| `post.sh`          | Posts the result with the done or failed marker.                                                                             |
| `run-request.sh`   | Parses `@$AGENT /plugin:skill args --apply` or `@$AGENT free text --apply` (sourced); validates the skill name.              |
| `auto-pick.sh`     | Picks the skills to run on a pull request without a comment; see [Automatic runs](#automatic-runs).                          |
| `apply.sh`         | `--apply`: `check` refuses a fork or default/base head; `patch` makes the artifact; `push` validates, commits, pushes.       |
| `install-agent.sh` | Installs a CLI and plugins through [`agent-setup`](../agent-setup/).                                                         |
| `test.sh`          | Tests all of the above for the three agents against fake CLIs: `./test.sh`.                                                  |

A `harness.sh` defines `harness_run`, `harness_auth_failed`,
`harness_key_exhausted` and `harness_review_intro`, and may set `HARNESS_OFFLINE=1` and define
`harness_prompt_suffix`; see the head of `ask.sh`.

## Automatic runs

[`.github/workflows/claude-auto.yml`](../../../.github/workflows/claude-auto.yml)
runs skills on a pull request that opens ready for review or leaves draft. It is
off until the repository variable `PR_AGENT_AUTO` is `true`, because every run
spends the API key's credit. The label `no-auto-skills` skips a pull request.
Drafts, forks, and pull requests or events by anyone outside
`PR_AGENT_TRIGGER_USERS` (bots too) never run.

[`.github/auto-skills.json`](../../../.github/auto-skills.json), read from the
default branch, lists the skills:

| Field      | Meaning                                                                                            |
| ---------- | -------------------------------------------------------------------------------------------------- |
| `maxRuns`  | The most runs of one skill on one pull request.                                                    |
| `name`     | Names the job and the comment.                                                                     |
| `run`      | What follows `@claude` in a comment: `review [focus]` or `/<plugin>:<skill> [args]`. No `--apply`. |
| `model`    | The Claude model id.                                                                               |
| `maxUsd`   | The most one run may spend, in US dollars.                                                         |
| `maxLines` | A change with more added and removed lines than this, in the matching files, is skipped.           |
| `paths`    | git pathspecs. The skill runs when a changed file matches; `:!x` leaves `x` out.                   |

An automatic run never sees the pull request's comments. Anyone can write one on
a public repository, and nobody has read them when the run starts, so one could
tell the agent to leak the API key. The run gets the diff, the commits and the
title, and `gh`, `node` and web access are denied. A skill that needs one of
those has to be asked for in a comment.

Each skill keeps one comment, which later runs update. Its marker,
`<!-- claude-auto: <name> done|failed head=<sha> runs=<n> -->`, is how a skill
is not run twice for one head commit. A `review` is also skipped when the head
already has a `claude-review: done` comment. A failed run is not repeated until
the next event; ask for it with a comment.

## Run mode

`@AGENT /<plugin>:<skill> [args] [--apply]` runs any skill, and `@AGENT <free text> --apply` runs a free-form instruction. The first line decides:

| First line after the mention          | Mode                                                                                               |
| ------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `review ...`                          | review                                                                                             |
| `/<plugin>:<skill> [args]`            | run, kind skill, read-only                                                                         |
| `/<plugin>:<skill> [args] --apply`    | run, kind skill, edits pushed                                                                      |
| free text with a standalone `--apply` | run, kind instruction, edits pushed; `--apply` removed, the rest of the comment is the instruction |
| other free text                       | answer, read-only                                                                                  |

`ask.sh` handles both kinds. `ask.sh` builds a
"How you were called" block (one function, `how_called`, the same words for every
harness except the Limits line from `harness_limits`) and each harness places it
where its CLI can use it without changing how the skill is called:

| Harness | Prompt                                            | Block                                                                             |
| ------- | ------------------------------------------------- | --------------------------------------------------------------------------------- |
| claude  | only `/<plugin>:<skill> <args>`                   | `--append-system-prompt` (lines after a slash command would become its arguments) |
| codex   | only `$<plugin>:<skill> <args>`                   | `-c developer_instructions=<json string>`                                         |
| cursor  | block, then the skill's `SKILL.md`, then the call | in the prompt (no system prompt flag)                                             |

A harness opts into the system-prompt placement by defining
`harness_uses_system_prompt` and reading `$SYSTEM_PROMPT` in `harness_run`. It
may also define `harness_skill_ref`, `harness_skill_invocation`, `harness_limits`,
`harness_skill_resolve` and `harness_skill_suffix`; see the head of `ask.sh`.
For an instruction the prompt is only "carry out the instruction in the block" (cursor: the block, then that line; no `SKILL.md`), and the block shows the instruction as fenced data with edits allowed. Answer and review prompts are unchanged and carry no such block.
`harness_run` also gets `$APPLY` (1 with `--apply`) to widen its permissions.
