# @osdlc/review-state

The review state of a pull request, shared by the agent that reviews it and the
agent that answers the review. The state is one JSON file in a commit on
`refs/pr-review/<pr>` at a git remote, so every clone of the repository sees
it and no service holds it. Every write is a compare-and-swap push, so two
sessions never overwrite each other's work. The ref is a lease of
[`@osdlc/ref-lease`](https://www.npmjs.com/package/@osdlc/ref-lease), which
does the fetches, commits and pushes.

The package is a library and a command, `review-state`. The command also posts
a review, a thread reply or a comment to GitHub through `gh`, and checks an
agent's findings or answers before they are recorded.

## Why

A review that an agent writes over several rounds needs to remember which
findings it raised, which ones the author fixed or declined, and who is working
on the pull request now. Keeping that in the pull request's comments alone
means parsing them again each round. Keeping it in a local file loses it to the
next machine. A git ref is shared, is versioned (its history is the audit log)
and needs no new service. The pull request stays the record: `from-pr` and
`rebuild` make the state again from its comments when the ref is missing.

When not to use it:

- Your code host is not GitHub. The state works with any git remote, but the
  posting subcommands and `from-pr` read GitHub's REST shapes.
- You want a review bot. This is the state and the posting, not the review.

## Guide

The [guide](https://github.com/osdlc/osdlc/blob/main/packages/ts/review-state/docs/guide/getting-started.md)
covers the state's shape, each subcommand, the exit codes and the markers a
review leaves on the pull request.

## Install

```sh
npm install @osdlc/review-state
```

`npx @osdlc/review-state --help` runs the command without installing it.

ESM only. Node.js 22 or later. Bun also works. The command needs `git`, and
`gh` for the subcommands that post.

## Quick start

From a clone of the repository:

```sh
review-state claim 42 --owner session-a
review-state record 42 --owner session-a --head <sha> --base <sha> --findings findings.json
review-state answer 42 --id r1-1 --status fixed --fixed-in <sha>
review-state release 42 --owner session-a
review-state read 42
```

Every subcommand prints one JSON value. The exit code is 0 for success, 1 for
a failure, 2 for a usage error, 3 when the session lost a race with another
writer, and 4 when another owner holds the claim.

In code, check an agent's reply before you record it:

```ts
import { diffFiles, validateFindings } from '@osdlc/review-state'

const files = diffFiles('--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1,2 @@\n keep\n+added\n')
const reply = validateFindings(
  { findings: [{ severity: 'violation', file: 'src/a.ts', line: 2, claim: 'Off by one', why: 'The loop ends early' }] },
  files,
)
if (!reply.ok) throw new Error(reply.errors.join('\n'))
```

`record` takes another shape: a JSON array of `{ path, line, title, comment }`.
Map each finding's `file` to `path` and its `claim` to `title`.

## API

- `main(argv, deps)` runs one invocation of the command line and returns its
  exit code. `deps` (`CliDeps`) gives it `stdout`, `stderr` and `cwd`, and
  optionally the git and gh runners, a `SelfPostSink` that records the posts
  it makes, the subcommands to allow (`only`) and the program name (`name`).
  `usageFor(deps)` is the usage text for those subcommands under that name.
- `parseReviewState({ reviews, comments, me, author })` makes the `rebuild`
  input (`RebuildInput`, with `RebuiltFinding` items) from a pull request's
  REST reviews (`RestReview`) and inline comments (`RestReviewComment`).
  `parseJsonArrays(text)` reads what `gh api --paginate` prints into one array.
- `validateFindings(reply, files)` checks a findings reply against the files
  that `diffFiles(diff)` reads from a unified diff. `validateAnswers(reply,
  ids)` checks an answers reply against the open item ids that
  `parseItemIds(value)` checks. Each returns a `Validated` value with every
  error, not only the first. `TypedFinding` and `TypedAnswer` are the shapes;
  `SEVERITIES` (`FindingSeverity`) and `ANSWER_ACTIONS` (`AnswerAction`) are
  the allowed values.
- `postReview(gh, pr, payload, sink)` posts one `COMMENT` review built from a
  payload that `checkReviewPayload(input)` checks (`ReviewPayload`), and refuses
  with `PostError` kind `head-moved` when the payload's commit is not the PR's
  head. `reply(gh, pr, thread, body, sink)` replies in a review thread,
  `comment(gh, pr, body, sink)` posts a conversation comment and
  `resolveThread(gh, thread)` resolves a thread and returns `{ resolved }`.
  `gh` is a `Gh` of `@osdlc/typed-gh`. `postReview`, `reply` and `comment` each
  return `Posted` and call the optional `SelfPostSink` with the timestamp
  GitHub gave it. A refusal throws `PostError`, whose `kind` is `head-moved`,
  `invalid` or `failed`; a failed `gh` call throws typed-gh's error instead.
  If only the timestamp cannot be read after a post, nothing throws:
  `stampedAt` is `null` and the sink is not called.
- `ReviewState`, `Finding`, `FindingStatus` and `Claim` are the shape of the
  stored state.

## Stability

The package is 0.x, so any minor release may break the API. Within that, each
export is stable or experimental. A breaking change to a stable export is
listed in the CHANGELOG under "Breaking". Any release may change or remove an
experimental export.

The experimental exports:

`PostError`, `Posted`, `ReviewPayload`, `checkReviewPayload`, `comment`, `postReview`, `reply`, `resolveThread`.

## Runtimes and platforms

Node.js 22 or later, ESM only. Bun works too, through the compiled `dist/`.
The tests run on Linux and macOS against temporary bare git repositories.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
