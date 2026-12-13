---
title: Getting started
sidebar:
  order: 1
description: Where the review state lives, its shape, each subcommand of the review-state command, its exit codes, and the markers that let the state be made again from the pull request.
---

## Where the state lives

The state of pull request `<n>` is a file, `state.json`, in the commit at
`refs/pr-review/<n>` on a git remote (`origin` unless you pass
`--remote <name-or-url>`). Each write makes a new commit whose parent is the
previous state, so `git log refs/pr-review/<n>` is the audit log, and each
commit message names the event.

Every write fetches the ref, computes the new state and pushes with a lease on
the old value (`git push --force-with-lease`), through
[`@osdlc/ref-lease`](https://www.npmjs.com/package/@osdlc/ref-lease). When
another writer got there first, the command fetches and tries once more, then
exits 3. `state.json` is canonical JSON, so equal states give equal files.

With `--remote <url>` the command also works outside a clone: it keeps a bare
cache repository under the temporary folder.

## The state

```json
{
  "schema": 1,
  "pr": 42,
  "head": "<sha the last round reviewed>",
  "base": "<base sha of that round>",
  "round": 1,
  "claim": { "owner": "session-a", "at": "2026-10-01T10:00:00.000Z" },
  "findings": [
    {
      "id": "r1-1",
      "round": 1,
      "path": "src/a.ts",
      "line": 2,
      "title": "Off by one",
      "comment": "https://github.com/o/r/pull/42#discussion_r1",
      "status": "open",
      "reason": null,
      "fixedIn": null
    }
  ]
}
```

A finding's id is `r<round>-<n>`. Its status is `open`, `fixed` (with
`fixedIn`, a commit sha) or `declined` (with `reason`).

## Subcommands

| Subcommand | What it does |
| --- | --- |
| `read <pr>` | Prints `{ exists, commit, state }`, or `{ exists: false }`. |
| `claim <pr> --owner <id>` | Takes the pull request for a session. Another owner's claim older than `--stale-min` (default 60) is taken over; a newer one exits 4. |
| `record <pr> --owner <id> --head <sha> --base <sha> --findings <file>` | Starts the next round: assigns ids to the findings in the file and prints them. |
| `answer <pr> --id <id> --status fixed\|declined` | Marks a finding, with `--fixed-in <sha>` or `--reason <text>`. |
| `release <pr> --owner <id>` | Drops the claim if this owner holds it. |
| `archive <pr>` | Moves the state to `refs/pr-review/archive/<pr>` and deletes the live ref. |
| `from-pr <pr> --reviews <file> --comments <file> --me <login> --author <login>` | Reads the pull request's REST reviews and inline comments (as `gh api --paginate` prints them) into `rebuild` input. |
| `rebuild <pr> --from <file>` | Writes that input as the state, keeping titles and full shas the state already had. |
| `post <pr> --payload <file>` | Posts a review: `{ commit_id, body, comments }`. |
| `reply <pr> --thread <id> --body-file <file>` | Replies on a review thread. |
| `comment <pr> --body-file <file>` | Adds a conversation comment. |
| `resolve-thread <pr> --thread <id>` | Resolves a review thread. |
| `validate-findings --file <file> --diff <file>` | Checks a findings reply against a diff. |
| `validate-answers --file <file> --items <file>` | Checks an answers reply against the open item ids. |

The posting subcommands take `--repo <owner/name>` when the clone's remote is
not the repository. Every flag takes a value, as `--flag value` or
`--flag=value`.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Done. |
| 1 | Failed. stdout holds `{ "error": ... }`, and stderr the message. |
| 2 | Usage error. stderr also holds the usage text. |
| 3 | Lost a race with another writer twice. |
| 4 | Another owner holds a claim that is not stale. |

## Markers

`from-pr` finds the state in the pull request by HTML comments that the
reviewer leaves there:

- A review body ends with `<!-- pr-review: head=<sha> base=<sha> -->`. The
  newest such review gives `head` and `base`, and the number of them gives the
  round.
- Each finding carries `<!-- pr-review: finding=r<round>-<n> -->`, in an
  inline comment or after its paragraph in a review body.
- A reply on a finding's thread from the reviewer or the author that starts
  `fixed in <sha>` or `declined: <reason>` sets its status. The latest one wins.

## Checking an agent's reply

`validate-findings` and `validate-answers` (and `validateFindings` and
`validateAnswers` in code) return every problem at once, so a caller can send
them all back to the agent in one round. A finding is
`{ severity, file, line?, claim, why }`, where `severity` is `violation`,
`tension` or `drift` and `file` must be in the diff. An answer is
`{ id, action, reply }`, where `action` is `fixed`, `declined` or `answered`,
and each open item needs exactly one.
